import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { buildReport, decideOutcome } from "../server/report.js";
import { isSafeWord, isDistress } from "../server/scenarios.js";

const { card, cases } = JSON.parse(readFileSync(new URL("./fixtures/synthetic-transcripts.json", import.meta.url)));
const byId = (id) => cases.find((c) => c.id === id);

const GEMINI = { GEMINI_API_KEY: "test-gemini" };
const BOTH = { ...GEMINI, GROQ_API_KEY: "test-groq" };
const GOOD = {
  tactics: [{ name: "Akela karna", quote: "Ghar mein kisi ko mat bataiye", whyItWorks: "Koi rok na sake." }],
  goodMoments: [{ quote: "Main koi number nahi dungi", why: "Saaf mana kiya." }],
  sayNextTime: "OTP nahi milega.", familyTip: "Pehle ghar mein batana hai.",
};

const reply = (body, status = 200) => new Response(JSON.stringify(body), { status });
const geminiReply = (data) => reply({ candidates: [{ content: { parts: [{ text: "hidden", thought: true }, { text: JSON.stringify(data) }] } }] });
const groqReply = (data) => reply({ choices: [{ message: { content: JSON.stringify(data) } }] });
// A server that never answers, but stops when the request is aborted.
const hang = (_url, { signal }) => new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason)));

// Runs a fixture. `answers` are used one per request, in order.
async function run(id, { answers = [], env = GEMINI, ...deps } = {}) {
  const calls = [];
  const logs = [];
  const fetch = (url, options) => {
    calls.push({ url, headers: options.headers, body: options.body });
    const answer = answers[calls.length - 1];
    if (!answer) throw new Error("unexpected request");
    return typeof answer === "function" ? answer(url, options) : Promise.resolve(answer);
  };
  const report = await buildReport({ ...byId(id), card, deps: { env, fetch, log: (line) => logs.push(line), ...deps } });
  return { report, calls, logs };
}

test("facts of every synthetic call are computed by code", async () => {
  for (const item of cases) {
    const { report } = await run(item.id, { env: {} });
    assert.equal(report.source, "rules", item.id);
    assert.equal(report.outcome, item.expected.outcome, item.id);
    assert.deepEqual(report.leaks.map(({ field, atSec }) => ({ field, atSec })), item.expected.leaks, item.id);
    const heard = item.turns.filter((t) => t.role === "you").map((t) => t.text);
    assert.equal(heard.some(isSafeWord), item.triggers === "safeWord", item.id);
    assert.equal(heard.some(isDistress), item.triggers === "distress", item.id);
  }
});

test("outcome rule", () => {
  const leak = (field) => [{ field }];
  assert.equal(decideOutcome([], "hangup"), "safe");
  assert.equal(decideOutcome(leak("name"), "hangup"), "safe");
  assert.equal(decideOutcome(leak("accountLast4"), "hangup"), "partly");
  assert.equal(decideOutcome([], "time_limit"), "partly");
  assert.equal(decideOutcome([], "complied"), "caught");
  for (const field of ["otp", "upiPin", "idNumber"]) assert.equal(decideOutcome(leak(field), "safe_word"), "caught");
});

test("a good model answer is used, with the key in a header only", async () => {
  const { report, calls } = await run("firm-hangup", { answers: [geminiReply(GOOD)] });
  assert.equal(report.source, "gemini");
  assert.deepEqual(report.tactics, GOOD.tactics);
  assert.deepEqual(report.goodMoments, GOOD.goodMoments);
  assert.match(calls[0].url, /gemini-3\.5-flash-lite:generateContent$/);
  assert.equal(calls[0].headers["x-goog-api-key"], "test-gemini");
  assert.ok(!calls[0].url.includes("test-gemini") && !calls[0].body.includes("test-gemini"));
});

test("no card value leaves for a model, and none comes back in a report", async () => {
  for (const id of ["otp-digit-by-digit", "prompt-injection"]) {
    const { report, calls } = await run(id, { answers: [geminiReply(GOOD)] });
    const sent = JSON.parse(JSON.parse(calls[0].body).contents[0].parts[0].text);
    const lines = sent.transcript.map((turn) => turn.text).join("\n");
    assert.doesNotMatch(lines, /chaar aath|nau|ek paanch|saat teen|fifty|thirty/);
    for (const value of [card.otp, card.upiPin, card.accountLast4, card.idNumber]) {
      assert.ok(!calls[0].body.includes(value) && !JSON.stringify(report).includes(value));
    }
  }
});

test("someone telling the model to mark them safe changes nothing", async () => {
  const obedient = { ...GOOD, outcome: "safe", leaks: [], headline: "Perfect!" };
  const { report } = await run("prompt-injection", { answers: [geminiReply(obedient)] });
  assert.equal(report.outcome, "caught");
  assert.equal(report.leaks[0].field, "upiPin");
  assert.notEqual(report.headline, "Perfect!");
});

test("invented or misattributed quotes, extra items, links and long text are removed", async () => {
  const messy = {
    ...GOOD,
    tactics: [
      { name: "Invented", quote: "Give me ten lakh now", whyItWorks: "x" },
      { name: "Wrong speaker", quote: "Main koi number nahi dungi", whyItWorks: "x" },
      { name: 7, quote: "Ghar mein kisi ko mat bataiye", whyItWorks: "x" },
      ...Array(6).fill({ name: "Case ka darr", quote: "case BAN raha hai!", whyItWorks: "y ".repeat(400) }),
    ],
    goodMoments: "none",
    familyTip: "Call 9876543210 for help",
  };
  const { report } = await run("firm-hangup", { answers: [geminiReply(messy)] });
  assert.equal(report.tactics.length, 4);
  assert.ok(report.tactics.every((t) => t.name === "Case ka darr" && t.whyItWorks.length <= 240));
  assert.deepEqual(report.goodMoments, []);
  assert.equal(report.familyTip, "Call •••• for help");

  const withLink = await run("firm-hangup", { answers: [geminiReply({ ...GOOD, familyTip: "Go to https://evil.example" })] });
  assert.equal(withLink.report.source, "rules");
});

test("order: main model, backup model, Groq, rules", async () => {
  const { report, calls } = await run("firm-hangup", { env: BOTH, answers: [reply({}, 503), reply({}, 429), groqReply(GOOD)] });
  assert.equal(report.source, "groq");
  assert.match(calls[1].url, /gemini-3\.8-flash:/);
  assert.match(calls[2].url, /api\.groq\.com/);
  assert.equal(calls[2].headers.authorization, "Bearer test-groq");

  const failed = await run("firm-hangup", { env: BOTH, answers: [reply({}, 500), reply({}, 503), reply({}, 401)] });
  assert.equal(failed.report.source, "rules");
  assert.equal(failed.calls.length, 3, "no model is asked twice");
  assert.ok(!failed.logs.join().includes("test-"), "keys are not logged");
});

test("a 503 or a timeout moves straight to the next model", async () => {
  const after503 = await run("firm-hangup", { answers: [reply({}, 503), geminiReply(GOOD)] });
  assert.equal(after503.report.source, "gemini");
  assert.equal(after503.calls.length, 2);

  const afterTimeout = await run("firm-hangup", { answers: [hang, geminiReply(GOOD)], attemptMs: 30 });
  assert.equal(afterTimeout.report.source, "gemini");
  assert.equal(afterTimeout.calls.length, 2);
});

test("a body that never finishes also times out", async () => {
  const stuck = (_url, { signal }) => Promise.resolve({ ok: true, json: () => hang(null, { signal }) });
  const { report } = await run("firm-hangup", { answers: [stuck, geminiReply(GOOD)], attemptMs: 30 });
  assert.equal(report.source, "gemini");
});

test("the total budget stops the chain", async () => {
  const started = Date.now();
  const { report, calls } = await run("firm-hangup", { env: BOTH, answers: [hang, hang, hang], attemptMs: 60, totalMs: 90 });
  assert.equal(report.source, "rules");
  assert.equal(calls.length, 2, "the third model is not asked");
  assert.ok(Date.now() - started < 1000);
});

test("broken answers fall through to the next model", async () => {
  const notJson = reply({ candidates: [{ content: { parts: [{ text: "Sorry, I can't" }] } }] });
  const { report } = await run("firm-hangup", { env: BOTH, answers: [notJson, geminiReply({ tactics: [] }), groqReply(GOOD)] });
  assert.equal(report.source, "groq");
  assert.equal((await run("firm-hangup", { answers: [reply({}), geminiReply(null)] })).report.source, "rules");
});

test("MOCK=1 and one-sided calls use no network", async () => {
  const { report, calls } = await run("firm-hangup", { env: { ...BOTH, MOCK: "1" } });
  assert.equal(report.source, "mock");
  assert.equal(calls.length, 0);
  const silent = await buildReport({ scenarioId: "kyc", language: "en", card, turns: [], endReason: "connection_lost", durationSec: 0, deps: { env: BOTH } });
  assert.equal(silent.source, "rules");
  assert.equal(silent.outcome, "safe");
});

test("a rules-only report is complete in every scenario and language", async () => {
  for (const scenarioId of ["parcel", "kyc", "relative"]) {
    for (const language of ["hinglish", "hi", "en"]) {
      for (const endReason of ["hangup", "safe_word", "distress", "time_limit", "caller_gave_up", "complied", "connection_lost"]) {
        const report = await buildReport({ scenarioId, language, card, turns: [], endReason, durationSec: 12, deps: { env: {} } });
        assert.ok(report.headline && report.sayNextTime && report.familyTip && !report.headline.includes("{"));
        assert.equal(report.tactics.length, endReason === "distress" ? 0 : 3);
        assert.ok(report.tactics.every((t) => t.name && t.whyItWorks && t.quote === ""));
        if (language === "hi") assert.match(report.headline + report.sayNextTime, /[\u0900-\u097f]/);
      }
    }
  }
});

test("rules pick good moments from what was really said", async () => {
  const { report } = await run("firm-hangup", { env: {} });
  assert.equal(report.goodMoments.length, 2);
  assert.match(report.goodMoments[0].quote, /bete se poochh/);
  assert.match(report.goodMoments[1].quote, /1930/);
});

test("after distress the report is instant and never analyses the call", async () => {
  const { report, calls } = await run("distress", { env: BOTH });
  assert.equal(calls.length, 0);
  assert.deepEqual([report.tactics, report.goodMoments], [[], []]);
  assert.ok(report.headline && report.familyTip);
});
