// Draws the state onto the page. The only file that builds DOM.
// Everything from the server or the model goes in through textContent, so it can never run as HTML.
import { problemText, textFor } from './text.js';
import { reportView, shareLink } from './report-view.js';

export const $ = (id) => document.getElementById(id);

const SCREEN = {
  setup: 'setup', consent: 'consent', connecting: 'connecting', call: 'call', reporting: 'reporting',
  failed: 'failed', reported: 'report', coach_connecting: 'report', coach: 'report',
};
const BARS = [0.55, 0.85, 1, 0.75, 0.5]; // the middle bar moves most

function make(tag, text, className) {
  const element = document.createElement(tag);
  if (text !== undefined) element.textContent = text;
  if (className) element.className = className;
  return element;
}

export function render(state, previous) {
  const screen = SCREEN[state.phase];
  const changed = !previous || SCREEN[previous.phase] !== screen;
  const t = textFor(state.language);

  if (changed) {
    document.body.dataset.screen = screen;
    // The first screen is written in English for the family member who sets things up.
    document.documentElement.lang = screen === 'setup' ? 'en-IN' : t.htmlLang;
    for (const section of document.querySelectorAll('[data-screen]:not(body)')) section.hidden = section.dataset.screen !== screen;
    for (const element of document.querySelectorAll('[data-t]')) element.textContent = lookup(t, element.dataset.t);
    $('banner').hidden = !['consent', 'connecting', 'call', 'reporting'].includes(screen);
  }

  showProblem($('setup-problem'), screen === 'setup' && state.problem, 'en');
  showProblem($('consent-problem'), screen === 'consent' && state.problem, state.language);
  showProblem($('failed-text'), screen === 'failed' && state.problem, state.language);
  renderNotice(state);

  if (changed && screen === 'consent') $('consent-points').replaceChildren(...t.consent.points.map((p) => make('li', p)));
  if (changed && screen === 'call') renderCard(state.card, t);
  if (screen === 'call') renderCaptions($('captions'), state, t);
  if (screen === 'report') {
    if (changed || previous.report !== state.report) renderReport(state);
    renderCoach(state, previous, t);
  }

  if (changed && previous) {
    window.scrollTo(0, 0);
    if (state.problem?.code === 'access_code') $('access-code').focus();
    else document.querySelector(`[data-screen="${screen}"]:not(body) h1`).focus({ preventScroll: true });
  }
}

const lookup = (t, path) => path.split('.').reduce((value, key) => value[key], t);

function showProblem(element, problem, language) {
  element.hidden = !problem;
  if (problem) element.textContent = problemText(language, problem);
}

function renderNotice({ notice, language }) {
  $('notice').hidden = !notice;
  if (!notice) return;
  const text = problemText(language, notice);
  if ($('notice-text').textContent !== text) $('notice-text').textContent = text; // avoids repeat announcements
  $('notice-resume').hidden = notice.code !== 'sound_paused';
  $('notice-close').hidden = notice.code === 'sound_paused'; // goes away by itself once sound is back
}

function renderCard(card, t) {
  const rows = Object.entries(t.call.fields).filter(([field]) => card?.[field]).map(([field, label]) => {
    const row = make('div');
    // 012345678901 is easier to read aloud as 0123 4567 8901
    const value = field === 'idNumber' ? card[field].replace(/(.{4})(?=.)/g, '$1 ') : card[field];
    row.append(make('dt', label), make('dd', value));
    return row;
  });
  $('card').replaceChildren(...rows);
}

function renderCaptions(box, { transcript }, t) {
  const lines = transcript.map(({ role, text }) => {
    const line = make('p');
    line.append(make('strong', `${t.roles[role] || role}:`), document.createTextNode(` ${text}`));
    return line;
  });
  box.replaceChildren(...(lines.length ? lines : [make('p', t.call.captionsEmpty)]));
  box.scrollTop = box.scrollHeight;
}

function renderReport({ report, language }) {
  const view = reportView(report);
  $('report-head').dataset.tone = view.tone;
  $('report-title').textContent = view.title;
  $('report-headline').textContent = view.headline;
  $('report-facts').textContent = `${view.duration} ${view.ending}`;
  $('report-source').textContent = view.sourceNote;
  $('report-source').hidden = !view.sourceNote;
  $('report-kind').hidden = view.tone === 'safe';
  $('report-say').textContent = view.sayNextTime;

  $('report-leaks-intro').textContent = view.leaksIntro;
  $('report-leaks').replaceChildren(...view.leaks.map((leak) => {
    const item = make('li', leak.label);
    item.append(make('span', leak.time));
    return item;
  }));

  $('tactics-section').hidden = !view.tactics.length;
  $('report-tactics').replaceChildren(...view.tactics.map((x) => entry(x.name, x.quote, x.whyItWorks)));
  $('good-section').hidden = !view.goodMoments.length;
  $('report-good').replaceChildren(...view.goodMoments.map((x) => entry('', x.quote, x.why)));
  $('family-section').hidden = !view.familyTip;
  $('report-family').textContent = view.familyTip;
  $('share').href = shareLink(language);
}

function entry(title, quote, why) {
  const box = make('div', undefined, 'entry');
  if (title) box.append(make('h3', title));
  if (quote) box.append(make('blockquote', `“${quote}”`));
  if (why) box.append(make('p', why));
  return box;
}

function renderCoach(state, previous, t) {
  const active = state.phase !== 'reported';
  $('coach-start').hidden = active || !state.coachAvailable;
  $('again').hidden = active;
  $('report-home').hidden = active;
  $('coach').hidden = !active;
  if (active) {
    $('coach-title').textContent = state.phase === 'coach' ? t.coach.title : t.coach.connecting;
    renderCaptions($('coach-captions'), state, t);
    if (previous?.phase === 'reported') $('coach-title').focus();
  } else if (previous?.phase === 'coach' || previous?.phase === 'coach_connecting') {
    $('report-title').focus({ preventScroll: true });
  }
}

// Setup screen -------------------------------------------------------------

export function renderSetup(config) {
  $('demo-note').hidden = !config.mock;
  $('code-row').hidden = !config.needsAccessCode;
  $('access-code').required = config.needsAccessCode;
  $('scenarios').replaceChildren(...config.scenarios.map((s, i) => choice('scenario', s.id, s.title, s.blurb, i === 0)));
  $('languages').replaceChildren(...config.languages.map((l) => choice('language', l.id, l.label, '', l.id === 'hinglish')));
  $('setup-next').disabled = false;
}

function choice(name, value, title, blurb, checked) {
  const label = make('label', undefined, 'choice');
  const input = make('input');
  Object.assign(input, { type: 'radio', name, value, checked, required: true });
  const words = make('span');
  words.append(make('strong', title));
  if (blurb) words.append(make('span', blurb));
  label.append(input, words);
  return label;
}

export function renderPast(reports, scenarios, onOpen) {
  $('past').hidden = !reports.length;
  $('past-list').replaceChildren(...reports.map((report) => {
    const scenario = scenarios.find((s) => s.id === report.scenarioId)?.title || 'Practice call';
    const when = new Date(report.createdAt);
    const date = Number.isNaN(when.getTime()) ? '' : `, ${when.toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })}`;
    const button = make('button', scenario + date, 'button');
    button.type = 'button';
    button.onclick = () => onOpen(report);
    const item = make('li');
    item.append(button);
    return item;
  }));
}

// Speaking indicators ------------------------------------------------------

export function buildMeters() {
  for (const meter of document.querySelectorAll('.meter')) meter.replaceChildren(...BARS.map(() => make('i')));
}

export function drawMeter(meter, level) {
  [...meter.children].forEach((bar, i) => {
    bar.style.transform = `scaleY(${Math.max(0.12, level * BARS[i]).toFixed(2)})`;
  });
}
