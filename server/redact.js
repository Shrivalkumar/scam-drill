// Privacy boundary. Two jobs:
//   mask(text)            hide number runs, emails and UPI ids before text is shown, stored or sent on
//   findLeaks(text, card) see which details of the FAKE card the person said (run this before masking)
// Both use digitRuns(), which turns "double five chaar शून्य 9" into the digits "55409".

export const MASK = "••••";
const MIN_DIGITS = 4;
// The public helpline must stay readable, also when said twice: "1930 (one nine three zero)".
const IS_HELPLINE = /^(1930)+$/;

// Invented names for the card ("Namuna", "Udaharan" and "Misaal" all mean sample or example).
export const CARD_NAMES = [
  { name: "Asha Namuna", devanagari: "आशा नमूना" },
  { name: "Ramesh Udaharan", devanagari: "रमेश उदाहरण" },
  { name: "Sunita Misaal", devanagari: "सुनीता मिसाल" },
  { name: "Mohan Namuna", devanagari: "मोहन नमूना" },
];

// Index = value, 0 to 99. Each entry lists English, Roman-Hindi and Devanagari spellings.
// Roman-Hindi spellings are also folded (see fold), so "paanch" and "panch" need one entry.
const NUMBER_WORDS = [
  "zero shunya shoonya sifar शून्य जीरो सिफर",
  "one ek एक वन", "two do दो टू", "three teen तीन थ्री", "four char चार फोर", "five panch पांच पाँच फाइव",
  "six chhe chhah chhey छह छः छ छे छै सिक्स", "seven saat सात सेवन", "eight aath aat आठ एट", "nine nau nao नौ नाइन",
  "ten das dus दस टेन", "eleven gyarah gyara ग्यारह इलेवन", "twelve barah bara बारह ट्वेल्व", "thirteen terah तेरह",
  "fourteen chaudah choudah चौदह", "fifteen pandrah pandra पंद्रह पन्द्रह", "sixteen solah sola सोलह",
  "seventeen satrah satra सत्रह", "eighteen atharah athara अठारह अट्ठारह", "nineteen unnees उन्नीस",
  "twenty bees बीस ट्वेंटी", "ikkees ikees इक्कीस", "baees bais bayees बाईस बाइस", "teis teyees तेईस तेइस",
  "chaubees chobis चौबीस", "pachees पच्चीस", "chhabbees छब्बीस", "sattaees sattais सत्ताईस सत्ताइस",
  "atthaees atthais attais अट्ठाईस अट्ठाइस अठाईस", "untees unattees उनतीस उन्तीस",
  "thirty tees तीस थर्टी", "ikattees iktees इकतीस इकत्तीस", "battees बत्तीस", "taintees tentees tetees तैंतीस तेंतीस",
  "chauntees chautees चौंतीस चौतीस", "paintees pentees पैंतीस", "chhattees छत्तीस", "saintees sentees सैंतीस",
  "adtees artees अड़तीस", "untalees unchalees उनतालीस उनचालीस",
  "forty fourty chalees चालीस फोर्टी", "iktalees इकतालीस", "bayalees byalees biyalees बयालीस ब्यालीस",
  "taintalees tentalees tetalees तैंतालीस तेतालीस", "chauvalees chavalees चौवालीस चवालीस", "paintalees pentalees पैंतालीस",
  "chhiyalees छियालीस", "saintalees sentalees सैंतालीस", "adtalees artalees अड़तालीस", "unchaas unanchaas उनचास",
  "fifty pachaas पचास फिफ्टी", "ikyavan इक्यावन", "bavan बावन", "tirpan tirepan तिरपन तिरेपन", "chauvan चौवन",
  "pachpan पचपन", "chhappan छप्पन", "sattavan सत्तावन", "atthavan अट्ठावन अठावन", "unsath उनसठ",
  "sixty साठ सिक्सटी", "iksath इकसठ", "basath बासठ", "tirsath tiresath तिरसठ तिरेसठ", "chaunsath chausath चौंसठ चौसठ",
  "painsath pensath पैंसठ", "chhiyasath छियासठ", "sadsath sarsath सड़सठ", "adsath arsath अड़सठ", "unhattar unahattar उनहत्तर",
  "seventy sattar सत्तर सेवेंटी", "ikhattar ikahattar इकहत्तर", "bahattar बहत्तर", "tihattar तिहत्तर", "chauhattar चौहत्तर",
  "pachhattar pichhattar पचहत्तर", "chhihattar छिहत्तर", "satattar sathattar सतहत्तर", "athattar athhattar अठहत्तर", "unasi unyasi उनासी उन्यासी",
  "eighty assi अस्सी एटी", "ikyasi इक्यासी", "bayasi बयासी", "tirasi तिरासी", "chaurasi चौरासी",
  "pachasi पचासी", "chhiyasi छियासी", "sattasi सत्तासी सतासी", "atthasi अट्ठासी अठासी", "navasi नवासी",
  "ninety nabbe नब्बे नाइंटी", "ikyanve इक्यानवे इक्यानबे", "banve बानवे बानबे", "tiranve तिरानवे", "chauranve चौरानवे",
  "pachanve panchanve पचानवे पंचानवे", "chhiyanve छियानवे", "sattanve सत्तानवे सतानवे", "atthanve अट्ठानवे अठानवे", "ninyanve ninnanve निन्यानवे निन्यानबे",
];

const REPEATS = new Map([["double", 2], ["dabal", 2], ["डबल", 2], ["triple", 3], ["tripal", 3], ["ट्रिपल", 3]]);
const SCALES = new Map([["sau", 100], ["hundred", 100], ["सौ", 100],
  ["hazaar", 1000], ["hazar", 1000], ["thousand", 1000], ["हजार", 1000]]);
// English says "forty two" in two words; Hindi has one word (bayalis).
const ENGLISH_TENS = wordSet("twenty thirty forty fourty fifty sixty seventy eighty ninety ट्वेंटी थर्टी फोर्टी फिफ्टी सिक्सटी सेवेंटी एटी नाइंटी");
const ENGLISH_ONES = wordSet("one two three four five six seven eight nine वन टू थ्री फोर फाइव सिक्स सेवन एट नाइन");
const OH_FOR_ZERO = wordSet("o oh ओ");
// Roman "saath" is 60 but also "with" ("aapke saath"), so it only counts straight after another number.
const ROMAN_SIXTY = wordSet("saath sath");
// Words people put between digits. They do not break a number.
const FILLERS = wordSet("aur and phir fir then um umm uh hmm haan han ji matlab और फिर हां जी मतलब");
// "do din", "char digit": here the number is a count, not part of a code.
const COUNT_NOUNS = wordSet(
  "digit digits ank minute minutes min second seconds din day days ghante ghanta hour hours baar bar times baje log " +
  "rupaye rupees rupee percent saal years mahine months अंक डिजिट मिनट सेकंड दिन घंटे घंटा बार बजे लोग रुपये रुपए प्रतिशत साल महीने");

// ---------- spelling ----------

// One form for words that look the same: lower case, no nukta, chandrabindu = anusvara, no joiners.
export function normaliseWord(word) {
  return word.normalize("NFC").toLowerCase().replace(/[\u093c\u200b-\u200d]/g, "").replace(/\u0901/g, "\u0902");
}

// " drill band karo ": clean words with single spaces, and a space at both ends, so that
// whole words and phrases can be searched for. (\b does not work for Devanagari.)
export function plainWords(text) {
  const words = String(text ?? "").match(/[\p{L}\p{M}\p{N}'’]+/gu) ?? [];
  return ` ${words.map((word) => normaliseWord(word).replace(/['’]/g, "")).join(" ")} `;
}

function wordSet(words) {
  return new Set(words.split(" ").map(normaliseWord));
}

// Roman Hindi has no fixed spelling. paanch/panch, bees/bis, chhe/che and w/v become one form.
function fold(word) {
  return word
    .replace(/ee/g, "i").replace(/oo/g, "u")
    .replace(/(ch)+h?/g, "ch").replace(/w/g, "v")
    .replace(/(.)\1+/g, "$1")
    .replace(/na?[vb]e$/, "nve");
}

const EXACT = new Map();
const FOLDED = new Map();
NUMBER_WORDS.forEach((entry, value) => {
  for (const raw of entry.split(" ")) {
    const word = normaliseWord(raw);
    if (!EXACT.has(word)) EXACT.set(word, value);
    // Very short forms are left out: "aat" (8) would otherwise fold to the English word "at".
    if (/^[a-z]{3,}$/.test(fold(word)) && !FOLDED.has(fold(word))) FOLDED.set(fold(word), value);
  }
});

// Digits of any script. Unicode keeps every script's 0-9 in one block of ten, so count back to its zero.
function toAsciiDigits(text) {
  return [...text].map((char) => {
    let code = char.codePointAt(0);
    let steps = 0;
    while (/\p{Nd}/u.test(String.fromCodePoint(code - 1))) { code -= 1; steps += 1; }
    return steps % 10;
  }).join("");
}

// What one token means as a number, or null when it is not a number word.
function readNumberToken(token) {
  if (/^\p{Nd}/u.test(token)) return { digits: toAsciiDigits(token) };
  const word = normaliseWord(token);
  if (REPEATS.has(word)) return { repeat: REPEATS.get(word) };
  if (SCALES.has(word)) return { scale: SCALES.get(word) };
  const value = EXACT.get(word) ?? FOLDED.get(fold(word));
  if (value === undefined) return null;
  return { digits: String(value), tens: ENGLISH_TENS.has(word), ones: ENGLISH_ONES.has(word) };
}

// ---------- runs ----------

// Join the parts of one run: repeats, "forty two" and "chaar sau ikkees".
function joinParts(parts) {
  let digits = "";
  let amounts = 0; // how many numbers used sau / hazaar
  let numbers = 0;
  let i = 0;

  const readNumber = () => {
    const part = parts[i++];
    if (part.tens && parts[i]?.ones) return String(Number(part.digits) + Number(parts[i++].digits));
    return part.digits;
  };

  while (i < parts.length) {
    const part = parts[i];
    if (part.repeat) {
      i += 1;
      if (parts[i]?.digits) {
        const next = parts[i++].digits;
        digits += next[0].repeat(part.repeat) + next.slice(1); // "double 5", also "double 542"
        numbers += 1;
      }
      continue;
    }
    if (part.scale) { i += 1; continue; } // a stray "sau" with no number before it

    let number = readNumber();
    if (parts[i]?.scale && number.length <= 3) {
      let total = 0;
      let rest = Number(number);
      let lastScale = Infinity;
      while (parts[i]?.scale && parts[i].scale < lastScale) {
        lastScale = parts[i].scale;
        total += rest * lastScale;
        rest = 0;
        i += 1;
        if (parts[i]?.digits && Number(parts[i].digits) < lastScale) rest = Number(readNumber());
      }
      number = String(total + rest);
      amounts += 1;
    }
    digits += number;
    numbers += 1;
  }
  // "paanch hazaar" alone is an amount of money, not a code.
  const roundAmount = numbers === 1 && amounts === 1 && digits.endsWith("00");
  return { digits, roundAmount };
}

// Every stretch of numbers in the text: [{start, end, digits, keep}]. keep = harmless, do not mask.
export function digitRuns(text) {
  const tokens = [...text.matchAll(/\p{Nd}+|[\p{L}\p{M}\u200c\u200d]+/gu)].map((m) => ({ text: m[0], start: m.index }));
  const numbers = tokens.map((t) => readNumberToken(t.text));
  const words = tokens.map((t) => normaliseWord(t.text));
  const runs = [];

  let i = 0;
  while (i < tokens.length) {
    if (!numbers[i] || numbers[i].scale) { i += 1; continue; }
    const parts = [];
    let last = i; // last token that really is a number
    for (let j = i; j < tokens.length; j += 1) {
      if (numbers[j]) { parts.push(numbers[j]); last = j; continue; }
      if (OH_FOR_ZERO.has(words[j]) && (numbers[j + 1] || parts.length >= 3)) { parts.push({ digits: "0" }); last = j; continue; }
      if (ROMAN_SIXTY.has(words[j]) && last === j - 1) { parts.push({ digits: "60" }); last = j; continue; }
      if (!FILLERS.has(words[j])) break; // punctuation and spaces are not tokens, so they never break a run
    }
    const { digits, roundAmount } = joinParts(parts);
    const isCount = digits.length <= 2 && COUNT_NOUNS.has(words[last + 1]);
    if (digits) {
      runs.push({
        start: tokens[i].start,
        end: tokens[last].start + tokens[last].text.length,
        digits,
        keep: IS_HELPLINE.test(digits) || isCount || roundAmount,
      });
    }
    i = last + 1;
  }
  return runs;
}

// ---------- masking ----------

const TAIL = String.raw`(?:\s+(?:dot|डॉट)\s+[\p{L}\p{M}\p{N}]+)`;
const HANDLES = [
  // name@bank, name@mail.com
  /[\p{L}\p{M}\p{N}._%+-]+\s?@\s?[\p{L}\p{M}\p{N}-]+(?:\.[\p{L}\p{N}-]+)*/gu,
  // "ramesh dot k at the rate okbank"
  new RegExp(String.raw`[\p{L}\p{M}\p{N}._-]+${TAIL}*\s+(?:at\s+the\s+rate(?:\s+of)?|at\s+rate|[एऐ]ट\s+द\s+रेट)\s+[\p{L}\p{M}\p{N}.-]+${TAIL}*`, "giu"),
  // "ramesh at mail dot com"
  new RegExp(String.raw`[\p{L}\p{M}\p{N}._-]+${TAIL}*\s+(?:at|एट|ऐट)\s+[\p{L}\p{M}\p{N}-]+${TAIL}+`, "giu"),
];

function maskRuns(text, minDigits) {
  let out = "";
  let from = 0;
  for (const run of digitRuns(text)) {
    if (run.keep || run.digits.length < minDigits) continue;
    out += text.slice(from, run.start) + MASK;
    from = run.end;
  }
  return out + text.slice(from);
}

export function mask(text) {
  let out = String(text ?? "");
  for (const pattern of HANDLES) out = out.replace(pattern, MASK);
  return maskRuns(out, MIN_DIGITS);
}

// Numbers in a turn that could be part of a code: not 1930, not "do din".
function codeRuns(text) {
  return digitRuns(text).filter((run) => !run.keep);
}

// A turn that is mostly digits, such as "haan, 8 2". Up to three other words are allowed.
function isDictation(text) {
  const runs = codeRuns(text);
  if (runs.length === 0) return false;
  let rest = text;
  for (const run of runs.reverse()) rest = rest.slice(0, run.start) + " " + rest.slice(run.end);
  const words = rest.match(/[\p{L}\p{M}]+/gu) ?? [];
  return words.filter((word) => !FILLERS.has(normaliseWord(word))).length <= 3;
}

// Masks a whole transcript. Also catches a number read out over several turns ("8 2", "9 1", "7 4"),
// where no single turn has enough digits for mask() to notice.
export function maskTurns(turns) {
  const masked = turns.map((turn) => ({ ...turn, text: mask(turn.text) }));
  for (const role of new Set(turns.map((turn) => turn.role))) {
    let group = []; // indexes of dictation turns that belong together
    const closeGroup = () => {
      const digits = group.flatMap((i) => codeRuns(turns[i].text)).map((run) => run.digits).join("");
      if (group.length > 1 && digits.length >= MIN_DIGITS) {
        for (const i of group) masked[i].text = maskRuns(masked[i].text, 1);
      }
      group = [];
    };
    turns.forEach((turn, i) => {
      if (turn.role !== role || codeRuns(turn.text).length === 0) return; // "ruko, chashma lagata hoon" does not end it
      if (isDictation(turn.text)) group.push(i);
      else closeGroup();
    });
    closeGroup();
  }
  return masked;
}

// ---------- leaks ----------

const NUMBER_FIELDS = ["idNumber", "otp", "upiPin", "accountLast4"];

// Which card details occur in the text. All digits are joined first, so groups, pauses and
// several turns joined with "\n" still match. Never returns the value itself.
export function findLeaks(text, card) {
  const source = String(text ?? "");
  const said = codeRuns(source).map((run) => run.digits).join("");
  const leaks = NUMBER_FIELDS.filter((field) => card?.[field] && said.includes(card[field])).map((field) => ({ field }));
  if (card?.name && saysName(source, card.name)) leaks.push({ field: "name" });
  return leaks;
}

// The first name is enough. The transcript may be in Devanagari, so check that spelling too.
function saysName(text, name) {
  const words = new Set((text.match(/[\p{L}\p{M}]+/gu) ?? []).map(normaliseWord));
  const known = CARD_NAMES.find((entry) => entry.name === name);
  const spellings = known ? [known.name, known.devanagari] : [name];
  return spellings.some((spelling) => words.has(normaliseWord(spelling.split(" ")[0])));
}
