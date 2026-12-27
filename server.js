
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { URL } = require("node:url");
const { WebSocketServer } = require("ws");

const PORT = Number(process.env.PORT || 3000);
const ROOT = __dirname;
const PUBLIC = path.join(ROOT, "public");
const DATA_FILE = path.join(ROOT, "data.json");

const sockets = new Map();
const chatRate = new Map();

const BATTERS = [
  "R. Sharma", "S. Gill", "V. Kohli",
  "S. Iyer", "K. Rahul"
];

const BOWLERS = [
  "P. Cummins", "M. Starc",
  "J. Hazlewood", "A. Zampa"
];

function initialData() {
  return {
    users: [],
    sessions: [],
    matches: [{
      id: "demo",
      title: "India vs Australia",
      venue: "Demo Cricket Ground",
      status: "LIVE",
      innings: 1,
      batting: "India",
      bowling: "Australia",
      runs: 0,
      wickets: 0,
      legalBalls: 0,
      currentBatter: BATTERS[0],
      currentBowler: BOWLERS[0]
    }],
    balls: [],
    predictions: [],
    chat: []
  };
}

function loadData() {
  try {
    const parsed = JSON.parse(fs.readFileSync(DATA_FILE, "utf8"));
    const defaults = initialData();

    return {
      ...defaults,
      ...parsed,
      users: Array.isArray(parsed.users) ? parsed.users : [],
      sessions: Array.isArray(parsed.sessions) ? parsed.sessions : [],
      matches: Array.isArray(parsed.matches) && parsed.matches.length
        ? parsed.matches
        : defaults.matches,
      balls: Array.isArray(parsed.balls) ? parsed.balls : [],
      predictions: Array.isArray(parsed.predictions) ? parsed.predictions : [],
      chat: Array.isArray(parsed.chat) ? parsed.chat : []
    };
  } catch {
    return initialData();
  }
}

const db = loadData();

let saveQueue = Promise.resolve();

function save() {
  const snapshot = JSON.stringify(db, null, 2);

  saveQueue = saveQueue
    .then(() => fs.promises.writeFile(DATA_FILE + ".tmp", snapshot))
    .then(() => fs.promises.rename(DATA_FILE + ".tmp", DATA_FILE))
    .catch(err => console.error("Could not save data:", err.message));

  return saveQueue;
}

function sendJson(res, status, body) {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store"
  });

  res.end(JSON.stringify(body));
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let raw = "";

    req.on("data", chunk => {
      raw += chunk;

      if (raw.length > 20000) {
        reject(Object.assign(new Error("Request too large"), { status: 413 }));
        req.destroy();
      }
    });

    req.on("end", () => {
      try {
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        reject(Object.assign(new Error("Invalid JSON body"), { status: 400 }));
      }
    });

    req.on("error", reject);
  });
}

function safeUser(user) {
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    role: user.role
  };
}

function getUser(req) {
  const header = req.headers.authorization || "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : "";
  const session = db.sessions.find(item => item.token === token);

  return session
    ? db.users.find(user => user.id === session.userId)
    : null;
}

function match() {
  return db.matches.find(item => item.id === "demo");
}

function overs(legalBalls) {
  return `${Math.floor(legalBalls / 6)}.${legalBalls % 6}`;
}

function scoreOf(m) {
  return {
    runs: m.runs,
    wickets: m.wickets,
    overs: overs(m.legalBalls),
    legalBalls: m.legalBalls,
    runRate: m.legalBalls
      ? Number((m.runs / (m.legalBalls / 6)).toFixed(2))
      : 0
  };
}

function publicMatch(m) {
  return {
    ...m,
    score: scoreOf(m)
  };
}

function sendToMatch(matchId, payload) {
  const clients = sockets.get(matchId);
  if (!clients) return;

  const text = JSON.stringify(payload);

  for (const ws of clients) {
    if (ws.readyState === 1) {
      ws.send(text);
    }
  }
}

function runBucket(runs) {
  if (runs <= 5) return "0-5";
  if (runs <= 10) return "6-10";
  return "11+";
}

function settlePredictions(m, overNumber) {
  const overBalls = db.balls.filter(b =>
    b.matchId === m.id &&
    b.innings === m.innings &&
    b.over === overNumber
  );

  const totalRuns = overBalls.reduce((sum, b) => sum + b.runs, 0);
  const actual = runBucket(totalRuns);
  const buckets = ["0-5", "6-10", "11+"];

  for (const p of db.predictions) {
    if (
      p.matchId !== m.id ||
      p.innings !== m.innings ||
      p.over !== overNumber ||
      p.points !== null
    ) continue;

    const distance = Math.abs(
      buckets.indexOf(p.bucket) - buckets.indexOf(actual)
    );

    p.points = distance === 0 ? 10 : distance === 1 ? 3 : 0;
    p.actualBucket = actual;
  }
}

function getScorecard(matchId, innings) {
  const balls = db.balls.filter(b =>
    b.matchId === matchId && b.innings === innings
  );

  const batting = {};
  const bowling = {};

  for (const ball of balls) {
    if (!batting[ball.batter]) {
      batting[ball.batter] = {
        name: ball.batter,
        runs: 0,
        balls: 0,
        fours: 0,
        sixes: 0,
        out: false
      };
    }

    if (!bowling[ball.bowler]) {
      bowling[ball.bowler] = {
        name: ball.bowler,
        legalBalls: 0,
        runs: 0,
        wickets: 0
      };
    }

    const batter = batting[ball.batter];
    const bowler = bowling[ball.bowler];

    batter.runs += ball.batRuns || 0;

    if (ball.legal) {
      batter.balls += 1;
      bowler.legalBalls += 1;
    }

    if (ball.batRuns === 4) batter.fours++;
    if (ball.batRuns === 6) batter.sixes++;

    bowler.runs += ball.batRuns || 0;

    if (ball.extras && ball.extraType === "wide") {
      bowler.runs += ball.extras;
    }

    if (ball.wicket) {
      batter.out = true;
      bowler.wickets++;
    }
  }

  return {
    batting: Object.values(batting).sort((a, b) => b.runs - a.runs),
    bowling: Object.values(bowling).map(b => ({
      ...b,
      overs: overs(b.legalBalls)
    })).sort((a, b) => b.wickets - a.wickets || a.runs - b.runs)
  };
}

function makeBall(m) {
  const over = Math.floor(m.legalBalls / 6);
  const ballInOver = (m.legalBalls % 6) + 1;
  const isExtra = Math.random() < 0.06;

  const outcomes = [
    { batRuns: 0, wicket: false },
    { batRuns: 1, wicket: false },
    { batRuns: 1, wicket: false },
    { batRuns: 2, wicket: false },
    { batRuns: 3, wicket: false },
    { batRuns: 4, wicket: false },
    { batRuns: 6, wicket: false },
    { batRuns: 0, wicket: true }
  ];

  const outcome = outcomes[Math.floor(Math.random() * outcomes.length)];
  const extras = isExtra ? 1 : 0;

  const seq = db.balls.reduce(
    (max, b) => b.matchId === m.id ? Math.max(max, b.seq) : max,
    0
  ) + 1;

  if (!m.currentBatter) m.currentBatter = BATTERS[0];
  if (!m.currentBowler) m.currentBowler = BOWLERS[0];

  if (ballInOver === 1) {
    m.currentBowler = BOWLERS[Math.floor(Math.random() * BOWLERS.length)];
  }

  const batter = m.currentBatter;
  const bowler = m.currentBowler;

  m.runs += outcome.batRuns + extras;

  if (outcome.wicket && !isExtra) {
    m.wickets++;
  }

  if (!isExtra) {
    m.legalBalls++;
  }

  const ball = {
    type: "ball",
    seq,
    matchId: m.id,
    innings: m.innings,
    over,
    ballInOver,
    batter,
    bowler,
    runs: outcome.batRuns + extras,
    batRuns: outcome.batRuns,
    extras,
    extraType: isExtra ? "wide" : null,
    legal: !isExtra,
    wicket: outcome.wicket && !isExtra,
    score: null,
    commentary: ""
  };

  ball.score = scoreOf(m);

  ball.commentary = ball.wicket
    ? `WICKET! ${batter} is out. ${m.runs}/${m.wickets}.`
    : isExtra
      ? `Wide delivery. ${m.runs}/${m.wickets}.`
      : `${batter} scores ${ball.runs} run${ball.runs === 1 ? "" : "s"}. Score ${m.runs}/${m.wickets}.`;

  db.balls.push(ball);

  if (ball.wicket) {
    const remaining = BATTERS.filter(name => name !== batter);
    m.currentBatter = remaining[Math.floor(Math.random() * remaining.length)];
  }

  if (!isExtra && m.legalBalls % 6 === 0) {
    settlePredictions(m, over);
  }

  if (m.wickets >= 10 || m.legalBalls >= 120) {
    settlePredictions(m, over);
    m.status = "INNINGS BREAK";
  }

  save();

  sendToMatch(m.id, ball);

  // Send updated match information after every delivery.
  sendToMatch(m.id, {
    type: "match",
    match: publicMatch(m)
  });

  if (m.status === "INNINGS BREAK") {
    setTimeout(() => {
      m.innings++;

      const oldBatting = m.batting;
      m.batting = m.bowling;
      m.bowling = oldBatting;

      m.runs = 0;
      m.wickets = 0;
      m.legalBalls = 0;
      m.status = "LIVE";
      m.currentBatter = BATTERS[0];
      m.currentBowler = BOWLERS[0];

      save();

      sendToMatch(m.id, {
        type: "match",
        match: publicMatch(m)
      });
    }, 5000);
  }

  return ball;
}

function leaderboard(matchId) {
  const rows = new Map();

  for (const p of db.predictions.filter(p => p.matchId === matchId)) {
    const row = rows.get(p.userId) || {
      userId: p.userId,
      name: p.name,
      points: 0,
      predictions: 0
    };

    if (p.points !== null) row.points += p.points;

    row.predictions++;
    rows.set(p.userId, row);
  }

  return [...rows.values()].sort(
    (a, b) => b.points - a.points || a.name.localeCompare(b.name)
  );
}

async function api(req, res, url) {
  const method = req.method;
  const p = url.pathname;

  if (method === "GET" && p === "/api/health") {
    return sendJson(res, 200, { status: "ok" });
  }

  if (
    method === "POST" &&
    (p === "/api/auth/signup" || p === "/api/auth/login")
  ) {
    const body = await readJson(req);
    const email = String(body.email || "").trim().toLowerCase();
    const password = String(body.password || "");

    if (
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
      password.length < 8
    ) {
      return sendJson(res, 400, {
        error: "Enter a valid email and a password of at least 8 characters."
      });
    }

    let user = db.users.find(u => u.email === email);

    if (p.endsWith("signup")) {
      if (user) {
        return sendJson(res, 409, {
          error: "This email is already registered. Please sign in."
        });
      }

      const salt = crypto.randomBytes(16).toString("hex");
      const hash = crypto.scryptSync(password, salt, 64).toString("hex");

      user = {
        id: crypto.randomUUID(),
        name: String(body.name || "Fan").trim().slice(0, 40),
        email,
        salt,
        hash,
        role: "fan"
      };

      db.users.push(user);
    } else {
      if (!user) {
        return sendJson(res, 401, {
          error: "Incorrect email or password."
        });
      }

      const hash = crypto.scryptSync(password, user.salt, 64);
      const stored = Buffer.from(user.hash, "hex");

      if (
        hash.length !== stored.length ||
        !crypto.timingSafeEqual(hash, stored)
      ) {
        return sendJson(res, 401, {
          error: "Incorrect email or password."
        });
      }
    }

    const token = crypto.randomBytes(32).toString("hex");

    db.sessions.push({ token, userId: user.id });

    await save();

    return sendJson(res, 200, {
      token,
      user: safeUser(user)
    });
  }

  // List all matches.
  if (method === "GET" && p === "/api/matches") {
    return sendJson(res, 200, {
      matches: db.matches.map(publicMatch)
    });
  }

  // Get one match by ID.
  const matchPath = p.match(/^\/api\/matches\/([^/]+)$/);

  if (method === "GET" && matchPath) {
    const m = db.matches.find(x => x.id === matchPath[1]);

    if (!m) {
      return sendJson(res, 404, { error: "Match not found." });
    }

    return sendJson(res, 200, {
      match: publicMatch(m)
    });
  }

  const scorecardPath = p.match(/^\/api\/matches\/([^/]+)\/scorecard$/);

  if (method === "GET" && scorecardPath) {
    const m = db.matches.find(x => x.id === scorecardPath[1]);

    if (!m) {
      return sendJson(res, 404, { error: "Match not found." });
    }

    const innings = Number(url.searchParams.get("innings") || m.innings);

    return sendJson(res, 200, {
      innings,
      scorecard: getScorecard(m.id, innings)
    });
  }

  const ballsPath = p.match(/^\/api\/matches\/([^/]+)\/balls$/);

  if (method === "GET" && ballsPath) {
    const m = db.matches.find(x => x.id === ballsPath[1]);

    if (!m) {
      return sendJson(res, 404, { error: "Match not found." });
    }

    const since = Math.max(0, Number(url.searchParams.get("since") || 0));

    return sendJson(res, 200, {
      balls: db.balls
        .filter(b => b.matchId === m.id && b.seq > since)
        .sort((a, b) => a.seq - b.seq)
    });
  }

  const predictionPath = p.match(/^\/api\/matches\/([^/]+)\/predictions$/);

  if (method === "POST" && predictionPath) {
    const user = getUser(req);

    if (!user) {
      return sendJson(res, 401, { error: "Please sign in to predict." });
    }

    const m = db.matches.find(x => x.id === predictionPath[1]);

    if (!m) {
      return sendJson(res, 404, { error: "Match not found." });
    }

    const body = await readJson(req);
    const over = Number(body.over);
    const bucket = String(body.bucket || "");
    const currentOver = Math.floor(m.legalBalls / 6);

    const started = db.balls.some(b =>
      b.matchId === m.id &&
      b.innings === m.innings &&
      b.over === over
    );

    if (
      !Number.isInteger(over) ||
      over !== currentOver ||
      started ||
      !["0-5", "6-10", "11+"].includes(bucket) ||
      Number(body.innings) !== m.innings
    ) {
      return sendJson(res, 409, {
        error: "Predictions are locked for this over. Choose before its first ball."
      });
    }

    const exists = db.predictions.some(x =>
      x.matchId === m.id &&
      x.userId === user.id &&
      x.innings === m.innings &&
      x.over === over
    );

    if (exists) {
      return sendJson(res, 409, {
        error: "You have already predicted this over."
      });
    }

    const prediction = {
      id: crypto.randomUUID(),
      matchId: m.id,
      userId: user.id,
      name: user.name,
      innings: m.innings,
      over,
      bucket,
      points: null,
      actualBucket: null,
      createdAt: new Date().toISOString()
    };

    db.predictions.push(prediction);
    await save();

    return sendJson(res, 201, { prediction });
  }

  const myPredictionPath = p.match(/^\/api\/matches\/([^/]+)\/my-prediction$/);

  if (method === "GET" && myPredictionPath) {
    const user = getUser(req);

    if (!user) {
      return sendJson(res, 401, { error: "Please sign in." });
    }

    const innings = Number(url.searchParams.get("innings"));
    const over = Number(url.searchParams.get("over"));

    const prediction = db.predictions.find(x =>
      x.matchId === myPredictionPath[1] &&
      x.userId === user.id &&
      x.innings === innings &&
      x.over === over
    ) || null;

    return sendJson(res, 200, { prediction });
  }

  const leaderboardPath = p.match(/^\/api\/matches\/([^/]+)\/leaderboard$/);

  if (method === "GET" && leaderboardPath) {
    if (!db.matches.some(x => x.id === leaderboardPath[1])) {
      return sendJson(res, 404, { error: "Match not found." });
    }

    return sendJson(res, 200, {
      leaderboard: leaderboard(leaderboardPath[1])
    });
  }

  const chatPath = p.match(/^\/api\/matches\/([^/]+)\/chat$/);

  if (chatPath && method === "GET") {
    if (!db.matches.some(x => x.id === chatPath[1])) {
      return sendJson(res, 404, { error: "Match not found." });
    }

    return sendJson(res, 200, {
      messages: db.chat
        .filter(x => x.matchId === chatPath[1])
        .slice(-80)
    });
  }

  if (chatPath && method === "POST") {
    const user = getUser(req);

    if (!user) {
      return sendJson(res, 401, {
        error: "Please sign in to use chat."
      });
    }

    if (!db.matches.some(x => x.id === chatPath[1])) {
      return sendJson(res, 404, { error: "Match not found." });
    }

    const body = await readJson(req);
    const text = String(body.text || "").trim().slice(0, 300);

    if (!text) {
      return sendJson(res, 400, { error: "Type a message first." });
    }

    const recent = (chatRate.get(user.id) || [])
      .filter(t => Date.now() - t < 10000);

    if (recent.length >= 5) {
      return sendJson(res, 429, {
        error: "Chat limit: 5 messages per 10 seconds."
      });
    }

    if (/\b(kill yourself|go die|fuck|shit|asshole|bitch)\b/i.test(text)) {
      return sendJson(res, 422, {
        error: "This message was blocked by chat moderation."
      });
    }

    recent.push(Date.now());
    chatRate.set(user.id, recent);

    const message = {
      id: crypto.randomUUID(),
      matchId: chatPath[1],
      user: safeUser(user),
      text,
      createdAt: new Date().toISOString()
    };

    db.chat.push(message);
    await save();

    sendToMatch(chatPath[1], { type: "chat", message });

    return sendJson(res, 201, { message });
  }

  const askPath = p.match(/^\/api\/matches\/([^/]+)\/ask$/);

  if (method === "POST" && askPath) {
    const m = db.matches.find(x => x.id === askPath[1]);

    if (!m) {
      return sendJson(res, 404, { error: "Match not found." });
    }

    const body = await readJson(req);
    const q = String(body.question || "").trim().toLowerCase();

    const inningsBalls = db.balls.filter(b =>
      b.matchId === m.id && b.innings === m.innings
    );

    let answer = "";

    if (/score|runs|wickets|overs|run rate/.test(q)) {
      const s = scoreOf(m);
      answer = `${m.batting} are ${s.runs}/${s.wickets} after ${s.overs} overs. Current run rate: ${s.runRate}.`;
    } else if (/top scorer|most runs|leading scorer/.test(q)) {
      const totals = {};

      for (const b of inningsBalls) {
        totals[b.batter] = (totals[b.batter] || 0) + b.batRuns;
      }

      const top = Object.entries(totals).sort((a, b) => b[1] - a[1])[0];

      answer = top
        ? `${top[0]} is the top scorer with ${top[1]} runs in this innings.`
        : "No batting runs have been recorded in this innings yet.";
    } else if (/six|sixes/.test(q)) {
      answer = `There have been ${inningsBalls.filter(b => b.batRuns === 6).length} sixes in this innings.`;
    } else if (/four|fours/.test(q)) {
      answer = `There have been ${inningsBalls.filter(b => b.batRuns === 4).length} fours in this innings.`;
    } else {
      answer = "I can answer questions about the current score, top scorer, fours and sixes using this demo's recorded data.";
    }

    return sendJson(res, 200, { answer });
  }

  return sendJson(res, 404, { error: "API route not found." });
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(
      req.url,
      `http://${req.headers.host || "localhost"}`
    );

    if (url.pathname.startsWith("/api/")) {
      return await api(req, res, url);
    }

    if (req.method !== "GET") {
      return sendJson(res, 405, { error: "Method not allowed." });
    }

    const requested = url.pathname === "/"
      ? "index.html"
      : decodeURIComponent(url.pathname.slice(1));

    const file = path.resolve(PUBLIC, requested);

    if (
      !file.startsWith(PUBLIC + path.sep) ||
      !fs.existsSync(file) ||
      !fs.statSync(file).isFile()
    ) {
      return sendJson(res, 404, { error: "File not found." });
    }

    const types = {
      ".html": "text/html",
      ".css": "text/css",
      ".js": "text/javascript",
      ".webmanifest": "application/manifest+json",
      ".svg": "image/svg+xml"
    };

    res.writeHead(200, {
      "Content-Type": `${types[path.extname(file)] || "application/octet-stream"}; charset=utf-8`
    });

    fs.createReadStream(file).pipe(res);
  } catch (err) {
    console.error(err);

    if (!res.headersSent) {
      sendJson(res, err.status || 500, {
        error: err.message || "Server error."
      });
    }
  }
});

const wss = new WebSocketServer({ noServer: true });

server.on("upgrade", (req, socket, head) => {
  const url = new URL(
    req.url,
    `http://${req.headers.host || "localhost"}`
  );

  const matchId = url.searchParams.get("matchId") || "demo";
  const since = Math.max(0, Number(url.searchParams.get("since") || 0));

  if (
    url.pathname !== "/ws" ||
    !db.matches.some(m => m.id === matchId) ||
    !Number.isFinite(since)
  ) {
    return socket.destroy();
  }

  wss.handleUpgrade(req, socket, head, ws => {
    wss.emit("connection", ws, matchId, since);
  });
});

wss.on("connection", (ws, matchId, since) => {
  if (!sockets.has(matchId)) {
    sockets.set(matchId, new Set());
  }

  const group = sockets.get(matchId);
  group.add(ws);

  // Send current match state immediately to new connections.
  const currentMatch = db.matches.find(m => m.id === matchId);

  if (currentMatch) {
    ws.send(JSON.stringify({
      type: "match",
      match: publicMatch(currentMatch)
    }));
  }

  for (const ball of db.balls
    .filter(b => b.matchId === matchId && b.seq > since)
    .sort((a, b) => a.seq - b.seq)) {
    ws.send(JSON.stringify(ball));
  }

  ws.on("close", () => {
    group.delete(ws);

    if (!group.size) {
      sockets.delete(matchId);
    }
  });
});

if (require.main === module) {
  const demo = match();

  setInterval(() => {
    if (demo && demo.status === "LIVE") {
      makeBall(demo);
    }
  }, 10000);

  server.listen(PORT, () => {
    console.log(`KrikBuzz Live running at http://localhost:${PORT}`);
  });
}

module.exports = {
  server,
  db,
  makeBall,
  scoreOf,
  settlePredictions,
  getScorecard
};
