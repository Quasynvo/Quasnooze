import assert from "node:assert/strict";
import { test } from "node:test";

import { parsePlan, planPeriodFor, planUsage, usageReport, costOfTurn } from "../src/cost.js";

test("parsePlan: empty env = nothing declared, reset day defaults to 1", () => {
  const p = parsePlan({});
  assert.equal(p.name, null);
  assert.equal(p.tokenLimit, null);
  assert.equal(p.requestLimit, null);
  assert.equal(p.budgetUsd, null);
  assert.equal(p.resetDay, 1);
});

test("parsePlan: declared limits parse; junk and 0 mean undeclared", () => {
  const p = parsePlan({ PLAN_NAME: "Claude Max", PLAN_TOKEN_LIMIT: "100000", PLAN_REQUEST_LIMIT: "50", PLAN_BUDGET_USD: "20", PLAN_RESET_DAY: "15" });
  assert.equal(p.name, "Claude Max");
  assert.equal(p.tokenLimit, 100_000);
  assert.equal(p.requestLimit, 50);
  assert.equal(p.budgetUsd, 20);
  assert.equal(p.resetDay, 15);
  assert.equal(parsePlan({ PLAN_TOKEN_LIMIT: "0" }).tokenLimit, null);
  assert.equal(parsePlan({ PLAN_TOKEN_LIMIT: "abc" }).tokenLimit, null);
  assert.equal(parsePlan({ PLAN_RESET_DAY: "31" }).resetDay, 1);
  assert.equal(parsePlan({ PLAN_BUDGET_USD: "", SPEND_CAP_USD: "9" }).budgetUsd, 9);
});

test("planPeriodFor: period containing now, both sides of the reset day", () => {
  const mid = planPeriodFor(15, new Date(2026, 11, 25)); // Dec 25, reset 15th
  assert.equal(mid.start.toISOString().slice(0, 10), "2026-12-15");
  assert.equal(mid.end.toISOString().slice(0, 10), "2027-01-15");
  const early = planPeriodFor(15, new Date(2026, 11, 10)); // Dec 10 → period began Nov 15
  assert.equal(early.start.toISOString().slice(0, 10), "2026-11-15");
  assert.equal(early.end.toISOString().slice(0, 10), "2026-12-15");
  const first = planPeriodFor(1, new Date(2026, 11, 25));
  assert.equal(first.start.toISOString().slice(0, 10), "2026-12-01");
  assert.equal(first.end.toISOString().slice(0, 10), "2027-01-01");
});

const NOW = new Date(2026, 11, 25, 12, 0, 0);
const TURNS = [
  { ts: "2026-12-20T10:00:00Z", provider: "openai", model: "gpt-4o-mini", tokens: 10_000 },
  { ts: "2026-12-21T10:00:00Z", provider: "openai", model: "gpt-4o-mini", tokens: 10_000 },
  { ts: "2026-11-20T10:00:00Z", provider: "openai", model: "gpt-4o-mini", tokens: 50_000 }, // prior period
  { ts: "2026-12-22T10:00:00Z", provider: "ollama", model: "qwen3:4b", tokens: 5_000 },
];

test("planUsage counts only the current period and prices priced turns", () => {
  const u = planUsage({
    env: { PLAN_TOKEN_LIMIT: "200000", PLAN_REQUEST_LIMIT: "100", PLAN_BUDGET_USD: "10", PLAN_RESET_DAY: "1" },
    now: NOW, turns: TURNS,
  });
  assert.equal(u.configured, true);
  assert.equal(u.requests, 3); // the November turn is out of period
  assert.equal(u.tokens, 25_000);
  assert.equal(u.usage.tokensPct, 12.5);
  assert.equal(u.usage.requestsPct, 3.0);
  assert.ok(u.spendUsd.high > 0);
  assert.match(u.note, /declared locally/);
});

test("planUsage with nothing declared reports unknown, never 0%", () => {
  const u = planUsage({ env: {}, now: NOW, turns: TURNS });
  assert.equal(u.configured, false);
  assert.equal(u.usage.tokensPct, null);
  assert.equal(u.usage.requestsPct, null);
  assert.equal(u.usage.budgetPct, null);
  assert.match(u.note, /Nothing is fetched/);
});

test("usageReport renders declared and undeclared forms", () => {
  const declared = usageReport({ env: { PLAN_NAME: "Test Plan", PLAN_TOKEN_LIMIT: "100000" }, now: NOW });
  // File-backed ledger; just assert it renders without throwing and names the plan.
  assert.match(declared, /Test Plan/);
  const undeclared = usageReport({ env: {}, now: NOW });
  assert.match(undeclared, /no limit declared/);
});

test("costOfTurn still prices local models free and unknown models unknown", () => {
  assert.equal(costOfTurn({ provider: "ollama", model: "qwen3:4b", tokens: 100 }).state, "local");
  assert.equal(costOfTurn({ provider: "cli", model: "claude-code", tokens: 100 }).state, "unknown");
});
