
const MATCH_ID = "demo";
const $ = id => document.getElementById(id);

let token = localStorage.getItem("krikbuzz_token") || "";
let currentUser = JSON.parse(localStorage.getItem("krikbuzz_user") || "null");
let matchData = null;
let selectedBucket = "";
let lastSeq = 0;
let recentBalls = [];
let socket = null;
let reconnectTimer = null;
let authMode = "login";
let lastInnings = null;
let scorecardTimer = null;

function authHeaders() {
  return token ? { Authorization: `Bearer ${token}` } : {};
}

async function request(url, options = {}) {
  const response = await fetch(url, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      ...authHeaders(),
      ...(options.headers || {})
    }
  });

  const data = await response.json().catch(() => ({}));

  if (!response.ok) {
    throw new Error(data.error || `Request failed (${response.status})`);
  }

  return data;
}

function setConnection(online) {
  $("connectionDot").classList.toggle("online", online);
  $("connectionText").textContent =
    online ? "Live connected" : "Reconnecting…";
}

function updateAccount() {
  $("userLabel").textContent = currentUser ? currentUser.name : "Guest";
  $("authOpen").classList.toggle("hidden", !!currentUser);
  $("logoutBtn").classList.toggle("hidden", !currentUser);

  $("chatHint").textContent = currentUser
    ? "Keep it friendly. Maximum 5 messages per 10 seconds."
    : "Sign in to send a message.";

  refreshPredictionState();
}

// GET LATEST SCORE VALUES
function getMatchValues(m) {
  const score = m.score || {};

  const runs = Number(m.runs ?? score.runs ?? 0);
  const wickets = Number(m.wickets ?? score.wickets ?? 0);
  const legalBalls = Number(m.legalBalls ?? score.legalBalls ?? 0);

  const overs = `${Math.floor(legalBalls / 6)}.${legalBalls % 6}`;

  const runRate = legalBalls > 0
    ? runs / (legalBalls / 6)
    : 0;

  return {
    runs,
    wickets,
    legalBalls,
    overs,
    runRate
  };
}

// MATCH STATISTICS
function updateMatchStats(m) {
  const values = getMatchValues(m);

  $("statRuns").textContent = values.runs;
  $("statWickets").textContent = values.wickets;
  $("statOvers").textContent = values.overs;
  $("statRunRate").textContent = values.runRate.toFixed(2);

  renderLastSix();
}

// MAIN SCORE
function updateScore(m) {
  if (!m) return;

  if (lastInnings !== null && lastInnings !== m.innings) {
    recentBalls = [];
    renderLastSix();
  }

  lastInnings = m.innings;
  matchData = m;

  const values = getMatchValues(m);

  $("score").textContent = `${values.runs}/${values.wickets}`;
  $("overs").textContent = `${values.overs} overs`;
  $("runRate").textContent = values.runRate.toFixed(2);
  $("innings").textContent = m.innings;

  $("battingTeam").textContent =
    String(m.batting || "India").toUpperCase();

  $("venue").textContent =
    `${m.venue || "Demo Cricket Ground"} · ${m.innings}${m.innings === 1 ? "st" : "th"} innings`;

  $("scoreProgress").style.width =
    `${Math.min(100, (values.legalBalls / 120) * 100)}%`;

  updateMatchStats(m);

  refreshScorecard();
}

// LAST SIX DELIVERIES
function renderLastSix() {
  const root = $("lastSixBalls");

  if (!root) return;

  if (!recentBalls.length) {
    root.innerHTML =
      '<span class="muted">Waiting for deliveries...</span>';
    return;
  }

  root.innerHTML = "";

  recentBalls.forEach(ball => {
    const result = document.createElement("span");
    result.className = "ball-result";

    const isWicket = Boolean(
      ball.wicket || ball.isWicket || ball.dismissal
    );

    const runs = Number(ball.runs || 0);

    if (isWicket) {
      result.textContent = "W";
      result.classList.add("wicket");
    } else {
      result.textContent = runs;

      if (runs === 4 || runs === 6) {
        result.classList.add("boundary");
      }
    }

    result.title = ball.commentary || `${runs} run(s)`;

    root.appendChild(result);
  });
}

// BATSMAN AND BOWLER SCORECARDS
async function refreshScorecard() {
  if (!matchData) return;

  const battingRoot = $("battingScorecard");
  const bowlingRoot = $("bowlingScorecard");

  if (!battingRoot || !bowlingRoot) return;

  try {
    const data = await request(
      `/api/matches/${MATCH_ID}/scorecard?innings=${matchData.innings}`
    );

    const scorecard = data.scorecard;

    battingRoot.innerHTML = "";

    if (!scorecard.batting.length) {
      battingRoot.innerHTML =
        '<tr><td colspan="5">Waiting for batting data...</td></tr>';
    } else {
      scorecard.batting.forEach(player => {
        const row = document.createElement("tr");

        const nameCell = document.createElement("td");
        const name = document.createElement("strong");
        name.textContent = player.name;

        const status = document.createElement("small");
        status.className = "player-status";
        status.textContent = player.out ? "Out" : "Not out";

        nameCell.append(name, document.createElement("br"), status);
        row.appendChild(nameCell);

        [
          player.runs,
          player.balls,
          player.fours,
          player.sixes
        ].forEach(value => {
          const cell = document.createElement("td");
          cell.textContent = value;
          row.appendChild(cell);
        });

        battingRoot.appendChild(row);
      });
    }

    bowlingRoot.innerHTML = "";

    if (!scorecard.bowling.length) {
      bowlingRoot.innerHTML =
        '<tr><td colspan="4">Waiting for bowling data...</td></tr>';
    } else {
      scorecard.bowling.forEach(player => {
        const row = document.createElement("tr");

        [
          player.name,
          player.overs,
          player.runs,
          player.wickets
        ].forEach(value => {
          const cell = document.createElement("td");
          cell.textContent = value;
          row.appendChild(cell);
        });

        bowlingRoot.appendChild(row);
      });
    }

  } catch (error) {
    console.error("Scorecard error:", error);
  }
}

// LIVE COMMENTARY
function renderBall(ball) {
  if (!ball || !ball.seq || ball.seq <= lastSeq) return;

  lastSeq = ball.seq;

  const box = $("commentary");
  box.classList.remove("empty");

  if (box.textContent.includes("Waiting for")) {
    box.textContent = "";
  }

  const item = document.createElement("div");
  item.className = "delivery";

  const label = `${ball.over + 1}.${ball.ballInOver}`;

  const score = ball.score
    ? `${ball.score.runs}/${ball.score.wickets}`
    : "";

  item.innerHTML = `
    <span class="delivery-over">${label}</span>
    <span class="delivery-text"></span>
    <span class="delivery-score"></span>
  `;

  item.querySelector(".delivery-text").textContent =
    ball.commentary || `${ball.batter} — ${ball.runs} run(s)`;

  item.querySelector(".delivery-score").textContent = score;

  box.prepend(item);

  while (box.children.length > 35) {
    box.lastElementChild.remove();
  }

  $("feedCount").textContent = `${lastSeq} deliveries`;

  recentBalls.push(ball);

  if (recentBalls.length > 6) {
    recentBalls.shift();
  }

  renderLastSix();

  // Update statistics from every delivery
  if (ball.score && matchData) {
    updateScore({
      ...matchData,
      runs: ball.score.runs,
      wickets: ball.score.wickets,
      legalBalls: ball.score.legalBalls,
      score: ball.score
    });
  }

  refreshLeaderboard();
  refreshPredictionState();
}

// WEBSOCKET CONNECTION
function connectSocket() {
  if (
    socket &&
    (socket.readyState === WebSocket.OPEN ||
      socket.readyState === WebSocket.CONNECTING)
  ) {
    return;
  }

  const scheme =
    location.protocol === "https:" ? "wss" : "ws";

  socket = new WebSocket(
    `${scheme}://${location.host}/ws?matchId=${MATCH_ID}&since=${lastSeq}`
  );

  socket.onopen = () => setConnection(true);

  socket.onmessage = event => {
    try {
      const data = JSON.parse(event.data);

      if (data.type === "ball") {
        renderBall(data);
      } else if (data.type === "chat") {
        addChatMessage(data.message);
      } else if (data.type === "match") {
        updateScore(data.match);
        refreshPredictionState();
      }
    } catch (e) {
      console.error(e);
    }
  };

  socket.onclose = () => {
    setConnection(false);
    clearTimeout(reconnectTimer);
    reconnectTimer = setTimeout(connectSocket, 1800);
  };

  socket.onerror = () => socket.close();
}

// INITIAL DATA
async function loadInitial() {
  const [matches, balls, chats] = await Promise.all([
    request("/api/matches"),
    request(`/api/matches/${MATCH_ID}/balls?since=0`),
    request(`/api/matches/${MATCH_ID}/chat`)
  ]);

  const m = matches.matches.find(x => x.id === MATCH_ID);

  if (m) {
    updateScore(m);
  }

  for (const ball of balls.balls) {
    renderBall(ball);
  }

  $("chatMessages").innerHTML = "";
  chats.messages.forEach(addChatMessage);

  await refreshScorecard();
  await refreshLeaderboard();
  await refreshPredictionState();
}

// REFRESH LATEST MATCH DATA FROM SERVER
async function refreshMatchData() {
  try {
    const data = await request(`/api/matches/${MATCH_ID}`);

    if (data.match) {
      updateScore(data.match);
    }
  } catch (error) {
    console.error("Match refresh error:", error);
  }
}

// LEADERBOARD
async function refreshLeaderboard() {
  try {
    const data = await request(
      `/api/matches/${MATCH_ID}/leaderboard`
    );

    const root = $("leaderboard");
    root.innerHTML = "";

    if (!data.leaderboard.length) {
      root.innerHTML =
        '<p class="muted">No points yet. Make a prediction!</p>';
      return;
    }

    data.leaderboard.forEach((row, index) => {
      const el = document.createElement("div");
      el.className = "leader-row";

      const rank = document.createElement("span");
      rank.className = "rank";
      rank.textContent = `#${index + 1}`;

      const name = document.createElement("span");
      name.className = "leader-name";
      name.textContent = row.name;

      const points = document.createElement("span");
      points.className = "leader-points";
      points.textContent = `${row.points} pts`;

      el.append(rank, name, points);
      root.append(el);
    });

  } catch (e) {
    console.error(e);
  }
}

// PREDICTION STATUS
async function refreshPredictionState() {
  if (!matchData) return;

  const currentOver = Math.floor(
    (matchData.legalBalls || 0) / 6
  );

  $("predictionOver").textContent =
    `Over ${currentOver + 1}`;

  try {
    const balls = await request(
      `/api/matches/${MATCH_ID}/balls?since=0`
    );

    const started = balls.balls.some(
      b => b.innings === matchData.innings &&
           b.over === currentOver
    );

    const already = currentUser
      ? (await request(
          `/api/matches/${MATCH_ID}/my-prediction?innings=${matchData.innings}&over=${currentOver}`
        ).catch(() => ({ prediction: null }))).prediction
      : null;

    const open =
      !started &&
      !already &&
      matchData.status === "LIVE";

    $("predictBtn").disabled =
      !currentUser || !open || !selectedBucket;

    $("predictBtn").textContent =
      !currentUser
        ? "Sign in to predict"
        : already
          ? `Predicted: ${already.bucket}`
          : open
            ? "Submit prediction"
            : "Predictions locked";

    $("predictionStatus").textContent = already
      ? "Your prediction is saved. Points are awarded when the over ends."
      : open
        ? "Choose a run bucket before the first ball."
        : "This over has started. Wait for the next over.";

    document.querySelectorAll(".bucket").forEach(button => {
      button.disabled = !open;
    });

  } catch (e) {
    const started = (matchData.legalBalls % 6) !== 0;
    const open = !started && matchData.status === "LIVE";

    $("predictBtn").disabled =
      !currentUser || !open || !selectedBucket;

    $("predictBtn").textContent =
      !currentUser
        ? "Sign in to predict"
        : open
          ? "Submit prediction"
          : "Predictions locked";

    document.querySelectorAll(".bucket").forEach(button => {
      button.disabled = !open;
    });
  }
}

// CHAT
function addChatMessage(message) {
  if (!message || !message.text) return;

  const root = $("chatMessages");

  if (root.querySelector(".muted")) {
    root.innerHTML = "";
  }

  if (root.querySelector(`[data-message-id="${message.id}"]`)) {
    return;
  }

  const row = document.createElement("div");
  row.className = "chat-message";
  row.dataset.messageId = message.id;

  const name = document.createElement("b");
  name.textContent = message.user?.name || "Fan";

  const text = document.createElement("span");
  text.textContent = message.text;

  const time = document.createElement("time");
  time.textContent = new Date(message.createdAt).toLocaleTimeString(
    [],
    { hour: "2-digit", minute: "2-digit" }
  );

  row.append(name, text, time);
  root.append(row);
  root.scrollTop = root.scrollHeight;
}

// AUTHENTICATION
function openAuth(mode = "login") {
  authMode = mode;

  $("authModal").classList.remove("hidden");
  $("authMessage").textContent = "";

  $("authTitle").textContent =
    mode === "login" ? "Welcome back" : "Create your account";

  $("authSubmit").textContent =
    mode === "login" ? "Sign in" : "Create account";

  $("nameLabel").classList.toggle("hidden", mode === "login");
  $("loginTab").classList.toggle("active", mode === "login");
  $("signupTab").classList.toggle("active", mode === "signup");
}

$("authOpen").addEventListener("click", () => openAuth("login"));

$("authClose").addEventListener("click", () =>
  $("authModal").classList.add("hidden")
);

$("loginTab").addEventListener("click", () => openAuth("login"));
$("signupTab").addEventListener("click", () => openAuth("signup"));

$("authForm").addEventListener("submit", async event => {
  event.preventDefault();

  const body = {
    email: $("emailInput").value,
    password: $("passwordInput").value,
    name: $("nameInput").value
  };

  try {
    const result = await request(
      `/api/auth/${authMode === "login" ? "login" : "signup"}`,
      {
        method: "POST",
        body: JSON.stringify(body),
        headers: {}
      }
    );

    token = result.token;
    currentUser = result.user;

    localStorage.setItem("krikbuzz_token", token);
    localStorage.setItem(
      "krikbuzz_user",
      JSON.stringify(currentUser)
    );

    $("authModal").classList.add("hidden");

    updateAccount();
    await refreshPredictionState();
    await refreshLeaderboard();

  } catch (e) {
    $("authMessage").textContent = e.message;
  }
});

// LOGOUT
$("logoutBtn").addEventListener("click", () => {
  token = "";
  currentUser = null;

  localStorage.removeItem("krikbuzz_token");
  localStorage.removeItem("krikbuzz_user");

  updateAccount();
  refreshPredictionState();
});

// PREDICTION BUCKETS
document.querySelectorAll(".bucket").forEach(button => {
  button.addEventListener("click", () => {
    selectedBucket = button.dataset.bucket;

    document.querySelectorAll(".bucket").forEach(b => {
      b.classList.toggle("selected", b === button);
    });

    refreshPredictionState();
  });
});

// SUBMIT PREDICTION
$("predictBtn").addEventListener("click", async () => {
  if (!selectedBucket || !matchData) return;

  const over = Math.floor(matchData.legalBalls / 6);

  try {
    const result = await request(
      `/api/matches/${MATCH_ID}/predictions`,
      {
        method: "POST",
        body: JSON.stringify({
          bucket: selectedBucket,
          over,
          innings: matchData.innings
        })
      }
    );

    $("predictionStatus").textContent =
      `Saved: ${result.prediction.bucket}. Points will be added when the over finishes.`;

    selectedBucket = "";

    document.querySelectorAll(".bucket").forEach(b => {
      b.classList.remove("selected");
    });

    await refreshPredictionState();

  } catch (e) {
    $("predictionStatus").textContent = e.message;
    await refreshPredictionState();
  }
});

// CHAT FORM
$("chatForm").addEventListener("submit", async event => {
  event.preventDefault();

  const input = $("chatInput");
  const text = input.value.trim();

  if (!text) {
    $("chatHint").textContent = "Please type a message first.";
    return;
  }

  try {
    const result = await request(
      `/api/matches/${MATCH_ID}/chat`,
      {
        method: "POST",
        body: JSON.stringify({ text })
      }
    );

    addChatMessage(result.message);
    input.value = "";
    $("chatHint").textContent = "Message sent.";

  } catch (e) {
    $("chatHint").textContent = e.message;
  }
});

// ASK THE MATCH
async function ask(question) {
  if (!question.trim()) return;

  $("askAnswer").classList.remove("hidden");
  $("askAnswer").textContent = "Thinking…";

  try {
    const result = await request(
      `/api/matches/${MATCH_ID}/ask`,
      {
        method: "POST",
        body: JSON.stringify({ question })
      }
    );

    $("askAnswer").textContent = result.answer;

  } catch (e) {
    $("askAnswer").textContent = e.message;
  }
}

$("askForm").addEventListener("submit", event => {
  event.preventDefault();
  ask($("askInput").value);
});

document.querySelectorAll("[data-question]").forEach(button => {
  button.addEventListener("click", () => {
    $("askInput").value = button.dataset.question;
    ask(button.dataset.question);
  });
});

// START APPLICATION
updateAccount();

loadInitial()
  .then(connectSocket)
  .catch(err => {
    console.error(err);

    $("predictionStatus").textContent =
      `Could not load match: ${err.message}`;

    connectSocket();
  });

// REFRESH DATA
setInterval(() => {
  refreshMatchData();
  refreshLeaderboard();
  refreshPredictionState();
  refreshScorecard();
}, 5000);
