const test = require("node:test");
const assert = require("node:assert/strict");
const { scoreOf } = require("./server");

test("score snapshot calculates cricket overs and run rate", () => {
  const match = { runs: 24, wickets: 1, legalBalls: 12 };
  const score = scoreOf(match);
  assert.equal(score.overs, "2.0");
  assert.equal(score.runRate, 12);
  assert.equal(score.runs, 24);
});

test("score snapshot handles zero legal balls", () => {
  const score = scoreOf({ runs: 0, wickets: 0, legalBalls: 0 });
  assert.equal(score.overs, "0.0");
  assert.equal(score.runRate, 0);
});
