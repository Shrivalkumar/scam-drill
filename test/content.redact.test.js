import test from "node:test";
import assert from "node:assert/strict";
import { mask, maskTurns, findLeaks, MASK } from "../server/redact.js";

const card = { name: "Asha Namuna", idNumber: "047288159036", otp: "482915", bankName: "Namuna Bank", accountLast4: "7364", upiPin: "5839" };
const fields = (text) => findLeaks(text, card).map((leak) => leak.field);

test("mask hides numbers however they are written", () => {
  const numbers = [
    "482915", "4 8 2 9 1 5", "48-29-15", "48.29.15", "4, 8, 2, 9", "(482) 915", "+91 98765 43210",
    "४८२९१५", "४ ८ २ ९", "۴۸۲۹", "４８２９", // Devanagari, Urdu, full width
    "four eight two nine", "Four, eight... two; nine", "forty eight twenty nine", "forty-eight twenty-nine",
    "four oh five oh", "double five triple zero nine", "double 5 double 3", "double 542 1",
    "chaar aath do nau", "char aat do nao", "adtalees untees pandrah", "bayalis pachchis", "chaar sau ikkees chhe sau saath",
    "double paanch triple shunya", "चार आठ दो नौ", "पाँच छह सात आठ", "अड़तालीस उनतीस", "डबल पांच डबल तीन",
    "फोर एट टू नाइन", "chaar 8 दो nine", "chaar aath aur do nau", "4 8 umm 2 9", "unnees sau taintalees",
    "five thousand eight hundred thirty nine",
  ];
  for (const text of numbers) {
    assert.equal(mask(text).replace(/[+() ]/g, ""), MASK, text);
    assert.equal(mask(`OTP ${text} hai`).replace(/[+() ]/g, ""), `OTP${MASK}hai`, `inside a sentence: ${text}`);
  }
});

test("mask hides emails and UPI ids, typed or spoken", () => {
  for (const text of ["asha.n@mail.com", "asha@okbank", "9876543210@upi", "asha @ okbank", "asha at the rate okbank",
    "asha dot n at the rate mail dot com", "asha at mail dot com", "आशा एट द रेट ओकेबैंक"]) {
    assert.equal(mask(`meri id ${text}`), `meri id ${MASK}`, text);
  }
});

test("mask leaves ordinary talk alone", () => {
  for (const text of ["1930 par call karo", "Main 1930 pe call karungi", "aapke saath 1930 ki baat", "one nine three zero", "1930 (one nine three zero) par", "unnees sau tees",
    "2 minute", "ek minute", "do din", "do teen baar", "24 ghante mein", "ek do din ruko", "paanch hazaar rupaye",
    "एक मिनट रुकिए", "दो दिन बाद", "look at one thing", "What do I do now?", "teen log the, chaar nahi", ""]) {
    assert.equal(mask(text), text);
  }
});

test("mask is stable, and handles missing text", () => {
  const once = mask("OTP 482915, id a@b.com");
  assert.equal(mask(once), once);
  assert.equal(mask(undefined), "");
});

test("maskTurns hides a number read out over several turns", () => {
  const turns = [
    { role: "you", text: "haan, chaar aath" }, { role: "caller", text: "aage?" },
    { role: "you", text: "ruko chashma lagati hoon main" }, { role: "you", text: "do phir nau" }, { role: "you", text: "1 5" },
  ];
  const masked = maskTurns(turns).map((turn) => turn.text);
  assert.deepEqual(masked, [`haan, ${MASK}`, "aage?", "ruko chashma lagati hoon main", MASK, MASK]);
  assert.equal(turns[0].text, "haan, chaar aath", "the input is not changed");
});

test("maskTurns keeps small numbers in normal sentences", () => {
  const turns = [{ role: "you", text: "do din pehle to theek tha" }, { role: "you", text: "mere paas ek hi phone hai bhai sahab" }];
  assert.deepEqual(maskTurns(turns), turns);
});

test("findLeaks finds card values in any form", () => {
  for (const text of ["482915", "4 8 2 9 1 5", "४८२९१५", "chaar aath do nau ek paanch", "adtalees untees pandrah", "अड़तालीस उनतीस पंद्रह",
    "forty eight twenty nine fifteen", "pehle 482 hai aur uske baad 915", "chaar aath\ndo nau\nek paanch", "haan ek minute... 4829 15"]) {
    assert.deepEqual(fields(text), ["otp"], text);
  }
  assert.deepEqual(fields("0472 8815 9036"), ["idNumber"]);
  assert.deepEqual(fields("zero four seven two double eight one five nine zero three six"), ["idNumber"]);
  assert.deepEqual(fields("fifty eight thirty nine"), ["upiPin"]);
  assert.deepEqual(fields("last char digit 7364"), ["accountLast4"]);
  assert.deepEqual(fields("haan main Asha hoon"), ["name"]);
  assert.deepEqual(fields("हाँ मैं आशा बोल रही हूँ"), ["name"]);
});

test("findLeaks ignores other numbers and never returns values", () => {
  for (const text of ["1930", "482914", "mera OTP nahi milega", "do din", "9876543210", "nirasha", ""]) assert.deepEqual(fields(text), [], text);
  assert.deepEqual(findLeaks("482915", card), [{ field: "otp" }]);
});

// Written down so that nobody claims more than the code does. If one of these starts to work, move it up.
test("known misses", () => {
  assert.equal(mask("OTP ke pehle ank 482"), "OTP ke pehle ank 482", "three digits alone stay visible");
  assert.equal(mask("Asha, 12 Gandhi Road"), "Asha, 12 Gandhi Road", "names and addresses stay visible");
  assert.equal(mask("for ate to nine"), "for ate to nine", "digits misheard as other English words");
  assert.deepEqual(fields("4829 nahi nahi 2915"), [], "a corrected number that does not line up");
  assert.deepEqual(fields("48291"), [], "part of a value");
});
