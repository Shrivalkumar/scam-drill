// Turns the server's report into exactly the words the page shows. No DOM here.
import { textFor } from './text.js';

const list = (value) => (Array.isArray(value) ? value : []);

export function formatClock(seconds) {
  const total = Math.max(0, Math.floor(Number(seconds) || 0));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}

// The person asked to stop. That is always a good ending, whatever happened before it.
const STOPPED = ['safe_word', 'distress'];

export function reportView(report) {
  const t = textFor(report.language).report;
  const stopped = STOPPED.includes(report.endReason);
  const outcome = ['safe', 'partly', 'caught'].includes(report.outcome) ? report.outcome : 'partly';
  const leaks = list(report.leaks);

  return {
    tone: stopped || outcome === 'safe' ? 'safe' : 'practice',
    title: stopped ? t.stopped : t.outcome[outcome],
    headline: report.headline || '',
    duration: t.duration(formatClock(report.durationSec)),
    ending: t.endings[report.endReason] || '',
    // After distress the short report is on purpose, so do not call it unavailable.
    sourceNote: report.endReason === 'distress' && report.source === 'rules' ? '' : t.source[report.source] || '',
    sayNextTime: report.sayNextTime || t.defaultSay,
    familyTip: report.familyTip || '',
    leaks: leaks.map((leak) => ({
      label: t.fields[leak.field] || leak.label || '',
      time: t.at(formatClock(leak.atSec)),
    })),
    leaksIntro: leaks.length ? t.leaksSome : t.leaksNone,
    tactics: list(report.tactics).slice(0, 4),
    goodMoments: list(report.goodMoments).slice(0, 3),
  };
}

// Fixed wording on purpose: the message never contains quotes, numbers or anything the
// person said in the call, and never tells the family group how they did.
export function shareText(language) {
  return textFor(language).share;
}

export function shareLink(language) {
  return `https://wa.me/?text=${encodeURIComponent(shareText(language))}`;
}
