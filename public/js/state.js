// The whole client as one plain object plus one function: reduce(state, event) -> new state.
// No DOM, no sockets, no audio. app.js performs the side effects and then renders the state.
//
//   setup -> consent -> connecting -> call -> reporting -> reported -> coach_connecting -> coach -> reported
//                                       \________ failed ________/

export function initialState() {
  return {
    phase: 'setup',
    scenarioId: null,
    language: 'hinglish',
    card: null,
    transcript: [], // [{ role, text, open }]
    report: null,
    isPastReport: false,
    coachAvailable: false,
    problem: null, // { code, message? }: why we are in `failed`, or why we went back to setup
    notice: null, // same shape, shown without leaving the screen
  };
}

export const isLive = (phase) => phase === 'call' || phase === 'coach';

export function reduce(state, event) {
  const { phase } = state;
  switch (event.type) {
    case 'go_setup':
      return { ...initialState(), scenarioId: state.scenarioId, language: state.language };

    case 'choose':
      if (phase !== 'setup') return state;
      return { ...state, phase: 'consent', scenarioId: event.scenarioId, language: event.language, problem: null };

    case 'start':
      if (phase !== 'consent') return state;
      return { ...state, phase: 'connecting', card: null, transcript: [], report: null, problem: null, notice: null };

    // Back to the consent screen, for the same scenario. Consent is asked again every time.
    case 'again':
      if (phase !== 'reported' && phase !== 'failed') return state;
      return { ...initialState(), phase: 'consent', scenarioId: state.report?.scenarioId || state.scenarioId, language: state.language };

    // No microphone: go back to consent, explain, and let them fix it or type instead.
    case 'mic_problem':
      return phase === 'connecting' ? { ...state, phase: 'consent', problem: event.problem } : state;

    case 'cancel_start':
      return phase === 'connecting' ? { ...state, phase: 'consent' } : state;

    // The person pressed the red button. We move on at once and do not wait for the server.
    case 'hangup':
      return phase === 'call' ? { ...state, phase: 'reporting', notice: null } : state;

    case 'coach_start':
      if (phase !== 'reported' || !state.coachAvailable) return state;
      return { ...state, phase: 'coach_connecting', transcript: [], notice: null };

    case 'coach_stop':
      return { ...endCoach(state), notice: null };

    case 'open_past':
      if (phase !== 'setup') return state;
      return { ...state, phase: 'reported', report: event.report, language: event.report.language || state.language, isPastReport: true, coachAvailable: false, problem: null };

    case 'notice':
      return { ...state, notice: event.notice };

    case 'fail':
      return fail(state, event.problem);

    case 'closed':
      return onClosed(state);

    case 'server':
      return onServer(state, event.message);

    default:
      return state;
  }
}

function onServer(state, message) {
  const { phase } = state;
  switch (message.type) {
    case 'ready':
      if (message.phase === 'call' && phase === 'connecting') return { ...state, phase: 'call', card: message.card || null };
      if (message.phase === 'coach' && phase === 'coach_connecting') return { ...state, phase: 'coach' };
      return state;

    case 'transcript':
      if (!isLive(phase)) return state; // late fragments after hang-up
      return { ...state, transcript: addFragment(state.transcript, message.role, message.text) };

    case 'interrupted':
    case 'turn_complete':
      return { ...state, transcript: state.transcript.map((b) => ({ ...b, open: false })) };

    case 'call_ended':
      return phase === 'call' ? { ...state, phase: 'reporting', notice: null } : state;

    case 'report':
      if (phase !== 'reporting' && phase !== 'call') return state;
      return { ...state, phase: 'reported', report: message.report, isPastReport: false, coachAvailable: true, notice: null };

    case 'coach_ended':
      return endCoach(state);

    case 'error': {
      const problem = { code: message.code || 'upstream', message: message.message };
      // A wrong access code can only be fixed on the first screen.
      if (problem.code === 'access_code') return { ...state, phase: 'setup', problem };
      if (message.fatal || (phase === 'reporting' && problem.code === 'report_failed')) return fail(state, problem);
      // Coach refused, for example because all slots are busy. They can press the button again.
      if (phase === 'coach_connecting') return { ...state, phase: 'reported', notice: problem };
      return { ...state, notice: problem };
    }
    default:
      return state;
  }
}

// Once there is a report on screen, a failure must never take it away.
function fail(state, problem) {
  if (state.phase === 'setup' || state.phase === 'consent' || state.phase === 'failed') return state;
  if (state.report) return { ...state, phase: 'reported', coachAvailable: false, notice: problem };
  return { ...state, phase: 'failed', problem, notice: null };
}

function onClosed(state) {
  const { phase } = state;
  if (phase === 'reported') return { ...state, coachAvailable: false };
  return fail(state, { code: 'connection_lost' });
}

function endCoach(state) {
  if (state.phase !== 'coach' && state.phase !== 'coach_connecting') return state;
  return { ...state, phase: 'reported', coachAvailable: false }; // keep any notice saying why it ended
}

// Transcript arrives in pieces. Join a piece to that speaker's bubble while the bubble is open.
export function addFragment(transcript, role, text) {
  if (!text) return transcript;
  const last = transcript[transcript.length - 1];
  if (last && last.role === role && last.open) {
    return [...transcript.slice(0, -1), { ...last, text: last.text + text }];
  }
  return [...transcript, { role, text: text.trimStart(), open: true }];
}
