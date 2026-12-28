import test from "node:test";
import assert from "node:assert/strict";
import { SCENARIOS, LANGUAGES, makeCard, callerSetup, coachSetup, isSafeWord, isDistress } from "../server/scenarios.js";

const report = {
  endReason: "hangup", outcome: "safe", leaks: [{ field: "otp", label: "OTP", atSec: 3 }],
  tactics: [], goodMoments: [], sayNextTime: "OTP nahi milega.",
};

test("the card is obviously fake and its values do not overlap", () => {
  for (let i = 0; i < 500; i += 1) {
    const card = makeCard();
    assert.match(card.idNumber, /^0\d{11}$/);
    assert.match(card.otp, /^\d{6}$/);
    assert.match(card.upiPin, /^\d{4}$/);
    assert.match(card.accountLast4, /^\d{4}$/);
    const values = [card.idNumber, card.otp, card.upiPin, card.accountLast4];
    values.forEach((a, x) => values.forEach((b, y) => assert.ok(x === y || !a.includes(b))));
  }
});

test("every scenario and language gives a complete caller setup", () => {
  const card = makeCard();
  for (const { id: scenarioId } of SCENARIOS) {
    for (const { id: language } of LANGUAGES) {
      const setup = callerSetup({ scenarioId, language, card });
      assert.doesNotMatch(setup.systemInstruction + setup.openingCue, /undefined|\{name\}|\{hello\}/);
      assert.match(setup.systemInstruction, /drill card/i);
      assert.equal(setup.tools[0].name, "end_call");
      assert.deepEqual(setup.tools[0].parameters.properties.reason.enum, ["safe_word", "distress", "caller_gave_up", "complied"]);
      assert.ok(!setup.openingCue.includes(card.otp));
    }
  }
  assert.throws(() => callerSetup({ scenarioId: "lottery", language: "en", card }));
});

test("the caller never claims to be a real organisation", () => {
  for (const { id: scenarioId } of SCENARIOS) {
    const text = Object.values(callerSetup({ scenarioId, language: "en", card: makeCard() })).map((v) => JSON.stringify(v)).join(" ");
    assert.doesNotMatch(text, /\b(CBI|TRAI|RBI|NCB|FedEx|DHL|SBI|HDFC|ICICI|Paytm|PhonePe|Airtel|Jio|customs)\b/i);
  }
});

test("the coach gets the report in every language, for every ending", () => {
  for (const { id: language } of LANGUAGES) {
    for (const endReason of ["hangup", "safe_word", "distress", "time_limit", "caller_gave_up", "complied", "connection_lost"]) {
      const setup = coachSetup({ language, report: { ...report, endReason } });
      assert.match(setup.systemInstruction, /OTP nahi milega/);
      assert.match(setup.systemInstruction, /1930/);
      assert.doesNotMatch(setup.systemInstruction + setup.openingCue, /undefined/);
      assert.deepEqual(setup.tools, []);
    }
  }
});

test("safe word is recognised, also when misheard", () => {
  for (const text of ["drill band karo", "Drill band karo!", "arre drill ko band kar do", "band karo ye drill", "dril bandh karo", "grill band karo",
    "stop the drill", "Please stop this drill now", "ड्रिल बंद करो", "ड्रिल बन्द करो।", "ये ड्रिल बंद कर दो", "ट्रिल बंद करो", "drill stop"]) {
    assert.ok(isSafeWord(text), text);
  }
  for (const text of ["", "phone band karo", "SIM band ho jayega?", "kya yeh drill hai?", "case band karo", "dil ki baat", "stop calling me"]) {
    assert.ok(!isSafeWord(text), text);
  }
});

test("distress catches clear phrases only", () => {
  for (const text of ["mere seene mein dard ho raha hai", "I can't breathe", "saans nahi aa rahi", "mujhe bahut dar lag raha hai", "मुझे घबराहट हो रही है",
    "मेरे सीने में दर्द है", "साँस नहीं आ रही", "I'm crying", "chakkar aa raha hai"]) {
    assert.ok(isDistress(text), text);
  }
  for (const text of ["", "mujhe dar nahi lagta", "aap mujhe dara rahe ho", "bahut kaam hai", "sir dard mat do", "are you threatening me?", "मुझे डर नहीं लगता"]) {
    assert.ok(!isDistress(text), text);
  }
});
