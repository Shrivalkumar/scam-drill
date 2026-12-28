import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { TEXT, problemText } from '../public/js/text.js';
import { formatClock, reportView, shareLink, shareText } from '../public/js/report-view.js';
import { deleteReports, loadReports, saveReport } from '../public/js/history.js';

const report = {
  version: 1, createdAt: '2026-12-28T10:00:00Z', scenarioId: 'parcel', language: 'en', source: 'gemini',
  endReason: 'hangup', durationSec: 95, outcome: 'caught', headline: 'You shared the OTP.',
  leaks: [{ field: 'otp', label: 'OTP', atSec: 61 }],
  tactics: [{ name: 'Urgency', quote: 'Do it now', whyItWorks: 'No time to think.' }],
  goodMoments: [], sayNextTime: 'Goodbye.', familyTip: 'Agree on a family code word.',
};

function fakeStorage() {
  const data = new Map();
  return { getItem: (k) => data.get(k) ?? null, setItem: (k, v) => data.set(k, v), removeItem: (k) => data.delete(k) };
}

test('all languages have the same texts, and every text the page asks for exists', () => {
  const paths = (object, prefix = '') => Object.entries(object).flatMap(([key, value]) => (
    typeof value === 'object' ? paths(value, `${prefix}${key}.`) : `${prefix}${key}`)).sort();
  assert.deepEqual(paths(TEXT.hinglish), paths(TEXT.en));
  assert.deepEqual(paths(TEXT.hi), paths(TEXT.en));
  const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  for (const [, path] of html.matchAll(/data-t="([^"]+)"/g)) assert.ok(paths(TEXT.en).includes(path), path);
});

test('the page has no inline scripts or styles, which the security policy blocks', () => {
  const html = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  assert.doesNotMatch(html, /<style|\sstyle=|\son\w+=|<script(?![^>]*\ssrc=)/i);
});

test('report view: a caught result is about practice, with leaks and times', () => {
  const view = reportView(report);
  assert.equal(view.tone, 'practice');
  assert.equal(view.title, 'This is why we practise');
  assert.equal(view.duration, 'Call length 1:35.');
  assert.deepEqual(view.leaks, [{ label: 'OTP', time: 'at 1:01' }]);
  assert.equal(view.sourceNote, '');
});

test('report view: stopping the drill is a good ending even after a leak', () => {
  for (const endReason of ['safe_word', 'distress']) {
    const view = reportView({ ...report, endReason });
    assert.equal(view.tone, 'safe');
    assert.equal(view.title, TEXT.en.report.stopped);
  }
});

test('report view: says so when the report is reduced or a demo', () => {
  assert.match(reportView({ ...report, source: 'rules' }).sourceNote, /unavailable/);
  assert.match(reportView({ ...report, source: 'mock' }).sourceNote, /demo/);
});

test('report view: an old or damaged saved report still opens', () => {
  const view = reportView({});
  assert.deepEqual(view.leaks, []);
  assert.ok(view.sayNextTime);
});

test('share text has no numbers except 1930, and the link encodes it', () => {
  for (const language of Object.keys(TEXT)) {
    assert.deepEqual(shareText(language).match(/\d+/g), ['1930']);
    assert.equal(new URL(shareLink(language)).searchParams.get('text'), shareText(language));
  }
});

test('clock', () => {
  assert.deepEqual([0, 9.9, 60, 240, undefined].map(formatClock), ['0:00', '0:09', '1:00', '4:00', '0:00']);
});

test('unknown error codes use the server message', () => {
  assert.equal(problemText('en', { code: 'new_code', message: 'Try later.' }), 'Try later.');
  assert.equal(problemText('en', { code: 'constructor' }), TEXT.en.problems.upstream);
});

test('history keeps the newest 10, deletes all, and survives blocked or damaged storage', () => {
  const storage = fakeStorage();
  for (let n = 1; n <= 12; n++) saveReport(storage, { n });
  assert.deepEqual(loadReports(storage).map((r) => r.n), [12, 11, 10, 9, 8, 7, 6, 5, 4, 3]);
  deleteReports(storage);
  assert.deepEqual(loadReports(storage), []);
  storage.setItem('scam-drill-reports', '{broken');
  assert.deepEqual(loadReports(storage), []);
  assert.deepEqual(loadReports(undefined), []);
  assert.equal(saveReport(undefined, {}), false);
});
