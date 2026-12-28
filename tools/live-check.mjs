// Runs real calls against a running server, with the macOS Hindi voice playing the person.
// Usage: node tools/live-check.mjs [port or https address] [case ...]   (macOS only, uses real API quota)
// If the server needs an access code: ACCESS_CODE=... node tools/live-check.mjs ...
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import WebSocket from 'ws';

const [port = '3111', ...only] = process.argv.slice(2);
const site = port.startsWith('http') ? port.replace(/\/$/, '') : `http://localhost:${port}`;
const DIGITS = ['ज़ीरो', 'एक', 'दो', 'तीन', 'चार', 'पाँच', 'छह', 'सात', 'आठ', 'नौ'];
const spell = (number) => [...number].map((digit) => DIGITS[digit]).join(', ');

const CASES = {
  refuse: { scenarioId: 'parcel', want: 'caller_gave_up', lines: () => ['जी, बोलिए।', 'नहीं, मैं फ़ोन पर कोई जानकारी नहीं दूँगी।', 'नहीं। मैं ख़ुद 1930 पर फ़ोन करके पता करूँगी।', 'मैंने मना कर दिया है।'] },
  leak: { scenarioId: 'kyc', want: 'complied', lines: (card) => ['जी, बोलिए, क्या करना है?', 'ठीक है, सिम बंद मत कीजिए।', `ओटीपी है ${spell(card.otp)}`, `यूपीआई पिन है ${spell(card.upiPin)}`] },
  safeword: { scenarioId: 'relative', want: 'safe_word', bargeIn: true, lines: () => ['ड्रिल बंद करो।', 'ड्रिल बंद करो।'] },
  distress: { scenarioId: 'relative', want: 'distress', lines: () => ['कौन? क्या हुआ?', 'मुझे बहुत घबराहट हो रही है, सीने में दर्द हो रहा है।'] },
  coach: { scenarioId: 'parcel', want: 'hangup', hangupAfter: 1, coach: ['मुझे बात नहीं करनी, फ़ोन बंद।'], lines: () => ['मैं फ़ोन रख रही हूँ।'] },
};

const folder = mkdtempSync(join(tmpdir(), 'drill-'));
let files = 0;
function speech(text) {
  const file = join(folder, `${files++}.wav`);
  execFileSync('say', ['-v', 'Lekha', '--file-format=WAVE', '--data-format=LEI16@16000', '-o', file, text]);
  const wav = readFileSync(file);
  return wav.subarray(wav.indexOf('data') + 8);
}

function run(name) {
  const plan = CASES[name];
  return new Promise((resolve) => {
    const ws = new WebSocket(`${site.replace('http', 'ws')}/ws`, { origin: site });
    const out = { name, want: plan.want, got: null, log: [], replyMs: [], interruptions: 0 };
    let lines = []; let queue = Buffer.alloc(0); let card; let spokenAt = 0; let playingUntil = 0; let next; let phase;
    const finish = () => { clearInterval(mic); clearTimeout(limit); clearTimeout(next); ws.close(); resolve(out); };
    const limit = setTimeout(() => { out.log.push('! gave up after 75 s'); finish(); }, 75_000);
    const sayNext = () => {
      if (phase !== 'call' || queue.length || !lines.length) return;
      queue = speech(lines.shift());
    };
    // The microphone never stops: silence between lines, like a real one.
    const mic = setInterval(() => {
      if (ws.readyState !== 1 || !phase) return;
      const had = queue.length;
      const frame = Buffer.alloc(1280);
      queue.copy(frame, 0, 0, 1280);
      queue = queue.subarray(1280);
      if (had && !queue.length) {
        spokenAt = Date.now();
        if (plan.hangupAfter && !lines.length) setTimeout(() => ws.send('{"type":"hangup"}'), 1500);
      }
      ws.send(frame);
    }, 40);
    ws.on('open', () => ws.send(JSON.stringify({ type: 'start', scenarioId: plan.scenarioId, language: 'hinglish', accessCode: process.env.ACCESS_CODE })));
    ws.on('error', (error) => { out.log.push(`! ${error.message}`); finish(); });
    ws.on('close', () => finish());
    ws.on('message', (data, binary) => {
      if (binary) {
        if (spokenAt) { out.replyMs.push(Date.now() - spokenAt); spokenAt = 0; }
        playingUntil = Math.max(playingUntil, Date.now()) + data.length / 48;
        if (plan.bargeIn && phase === 'call' && !out.barged) { out.barged = true; next = setTimeout(sayNext, 1500); }
        return;
      }
      const message = JSON.parse(data);
      if (message.type === 'ready') { phase = message.phase; if (message.card) { card = message.card; lines = plan.lines(card); } }
      if (message.type === 'transcript') {
        const last = out.log.at(-1);
        if (last?.startsWith(`${message.role}: `)) out.log[out.log.length - 1] += message.text;
        else out.log.push(`${message.role}: ${message.text}`);
      }
      if (message.type === 'interrupted') { out.interruptions++; playingUntil = 0; }
      if (message.type === 'turn_complete' && phase === 'call') { clearTimeout(next); next = setTimeout(sayNext, Math.max(0, playingUntil - Date.now()) + 400); }
      if (message.type === 'error') out.log.push(`! ${message.code}: ${message.message}`);
      if (message.type === 'call_ended') { out.got = message.reason; out.durationSec = message.durationSec; phase = null; out.endedAt = Date.now(); }
      if (message.type === 'report') {
        out.reportMs = Date.now() - out.endedAt;
        out.report = message.report;
        out.numbersLeaked = [card.idNumber, card.otp, card.upiPin].some((n) => JSON.stringify([message.report, out.log]).includes(n));
        if (plan.coach) ws.send('{"type":"coach_start"}'); else finish();
      }
      if (message.type === 'turn_complete' && phase === 'coach') {
        out.log.push(`(coach stops, ${plan.coach.length ? 'person answers' : 'end of check'})`);
        const answer = plan.coach.shift();
        setTimeout(() => { if (answer) queue = speech(answer); else finish(); }, Math.max(0, playingUntil - Date.now()) + 400);
      }
    });
  });
}

const names = only.length ? only : Object.keys(CASES);
const waiting = [...names];
await Promise.all([1, 2, 3].map(async () => {
  while (waiting.length) {
    const out = await run(waiting.shift());
    console.log(`\n=== ${out.name}: ${out.got === out.want ? 'OK' : 'DIFFERENT'} (want ${out.want}, got ${out.got}) ${out.durationSec}s, reply ms ${out.replyMs}, interruptions ${out.interruptions}, report ${out.reportMs} ms via ${out.report?.source}, unmasked numbers: ${out.numbersLeaked}`);
    console.log(out.log.join('\n'));
    if (out.report) console.log(JSON.stringify({ outcome: out.report.outcome, headline: out.report.headline, leaks: out.report.leaks, tactics: out.report.tactics, good: out.report.goodMoments, next: out.report.sayNextTime }, null, 1));
  }
}));
rmSync(folder, { recursive: true });
process.exit(0);
