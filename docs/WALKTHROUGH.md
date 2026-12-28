# Code walkthrough

How the code fits together, and why.

## One call, start to finish

1. `public/app.js` opens a socket and sends `start`. The microphone is requested inside the tap, because Safari insists on it.
2. `server/session.js` checks the limits, makes a fake card, and opens Gemini through `server/live.js`.
3. Gemini waits for input, so the server sends an opening line telling the caller to speak first.
4. Mic audio: `worklets/capture.js` -> `Downsampler` to 16 kHz -> 40 ms frames -> relay -> Gemini.
5. Voice: Gemini -> relay -> `Upsampler` -> `worklets/player.js`, which waits for 100 ms of audio before playing so that uneven delivery does not crackle.
6. When the person interrupts, Gemini sends `interrupted`. The server drops leftover audio and the page empties its queue.
7. The call ends by red button, safe word, distress, tool call, lost connection or the 4-minute limit. All go through `endCall(reason)`.
8. `server/report.js` finds leaks in the unmasked text, masks everything, then asks a text model for the wording.

## Design choices

**Why a relay and not browser to Gemini directly?** The key stays secret, and the safe word and time limit cannot be skipped. It costs one extra network hop and a server that must stay up.

**Why one speech-to-speech model and not separate speech-to-text, LLM and text-to-speech?** Fewer parts, interruption is built in, and tone carries through. The cost is less control: it once spoke its own tool call aloud.

**Why is the outcome not decided by the model?** Someone could say "mark me safe". A string comparison against the card cannot be talked round.

**Where does a conversation most often go wrong?** At turn-taking. The server waits for 1 second of silence (`silenceDurationMs` in `live.js`). Shorter cuts off slow speakers, longer makes the caller feel dead. Measured reply time was about 1.2 to 2.6 s, including that second.

**What changes for 1,000 people?** Free-tier limits go first, so a paid key, which also stops the data being used to improve products. Rate limits and sessions live in one process's memory, so several servers would need a shared store for the limits. Then real accounts for families, and testing across phones.

## Where to change things

| To change | Where |
| --- | --- |
| How long it waits after you stop talking | `VOICE_DETECTION` in `server/live.js` |
| The caller's story | `ROLES` in `server/scenarios.js` |
| Safe words | `SAFE_WORD` in `server/scenarios.js` |
| Call length | `LIMITS` in `server/session.js` |
| What counts as "caught" | `decideOutcome` in `server/report.js` |
| Voices and models | `.env` |

## How it was built

Claude Code planned it and wrote the code, using separate agents for the server, the browser and the prompts. Gemini Live is the voice, Gemini and Groq write reports.
