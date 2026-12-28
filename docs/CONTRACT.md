# Contract

Everything the parts agree on. Change this file first, code second.
Node 22+, ES modules, no build step, no framework. Only runtime dependency: `ws`.

## Files and owners
- A (relay): `server/index.js`, `server/live.js`, `server/mock-live.js`, `server/session.js`, `server/limits.js`, `Dockerfile`, `.dockerignore`, `render.yaml`, `test/server.*.test.js`
- B (browser): everything in `public/`, `test/browser.*.test.js`
- C (content): `server/scenarios.js`, `server/redact.js`, `server/report.js`, `server/providers.js`, `test/content.*.test.js`, `test/fixtures/`

## HTTP
- `GET /` static files from `public/` (no path traversal)
- `GET /healthz` -> `{ok:true}`
- `GET /api/config` -> `{mock:boolean, needsAccessCode:boolean, maxCallSec:240, scenarios:[{id,title,blurb}], languages:[{id,label}]}`

## WebSocket `/ws`: one socket per drill
Binary frames are raw PCM16 little-endian mono: browser->server 16000 Hz (about 40 ms per frame), server->browser 24000 Hz. Everything else is JSON text.

Browser -> server
- `{type:"start", scenarioId, language, accessCode?}` first message, once
- `{type:"text", text}` typed line in place of speech (accessibility and tests), max 500 chars
- `{type:"hangup"}` person presses the red button
- `{type:"coach_start"}` after `report`, starts the spoken debrief
- `{type:"bye"}` ends the coach and closes

Server -> browser
- `{type:"ready", phase:"call"|"coach", card?}` audio may flow now. `card` only for phase "call"
- `{type:"transcript", role:"caller"|"you"|"coach", text}` incremental fragment, already masked, append to the current bubble of that role
- `{type:"interrupted"}` drop all queued playback immediately
- `{type:"turn_complete"}`
- `{type:"call_ended", reason, durationSec}`
- `{type:"report", report}`
- `{type:"coach_ended"}`
- `{type:"error", code, message, fatal}` codes: `bad_request, access_code, busy, rate_limited, upstream, no_key, report_failed`. `message` is plain language for a non-technical reader.

End reasons: `hangup, safe_word, distress, time_limit, caller_gave_up, complied, connection_lost`.

Phases: `idle -> connecting -> call -> reporting -> reported -> coach -> done`. Messages that do not fit the phase are ignored.

## Languages
`hinglish` (default), `hi`, `en`. Live `languageCode`: `hi-IN` for the first two, `en-IN` for `en`.

## Scenarios
ids `parcel`, `kyc`, `relative`. All officers, departments, companies are INVENTED (no CBI, TRAI, RBI, police force, FedEx, bank names etc. spoken as the caller's identity).

## Card (fake identity shown on screen)
`{name, idNumber, otp, bankName, accountLast4, upiPin}` all strings. Obviously fake. `idNumber` 12 digits starting with 0 (real Aadhaar never starts with 0 or 1), `otp` 6 digits, `upiPin` 4 digits.

## Module interfaces
`server/scenarios.js` (C)
- `SCENARIOS`: `[{id,title,blurb}]`, `LANGUAGES`: `[{id,label,languageCode}]`
- `makeCard(): Card`
- `callerSetup({scenarioId, language, card}) -> {systemInstruction:string, tools:[functionDeclaration], openingCue:string}`. The one tool is `end_call({reason:"safe_word"|"distress"|"caller_gave_up"|"complied"})`
- `coachSetup({language, report}) -> {systemInstruction, tools:[], openingCue}`
- `isSafeWord(text) -> boolean` matches "drill band karo", Devanagari, "stop the drill", and likely mis-transcriptions
- `isDistress(text) -> boolean` conservative

`server/redact.js` (C)
- `mask(text) -> string` replaces digit runs of 4+ (spaces/dashes allowed, Devanagari digits, spelled-out English/Hindi digits in both scripts) with `••••`, plus emails and UPI ids
- `findLeaks(text, card) -> [{field}]` run BEFORE masking; only card values

`server/report.js` (C)
- `buildReport({scenarioId, language, card, turns:[{role:"caller"|"you", text, tMs}], endReason, durationSec, deps?}) -> Promise<Report>`; masks before any text leaves for a text model. On all providers failing returns a rules-only report with `source:"rules"`; never throws for provider trouble.
- Leaks, end reason and timings are computed by code. The model only fills tactics, moments and advice. Quotes from the model must occur in the transcript, otherwise they are dropped.

`server/live.js`, `server/mock-live.js` (A), same shape
- `openLive({systemInstruction, tools, openingCue, languageCode, voice, vocabulary}) -> EventEmitter` with `sendAudio(Buffer)`, `sendText(string)`, `close()`; events: `open`, `audio(Buffer)`, `heard(text)`, `said(text)`, `interrupted`, `turnComplete`, `toolCall({name,args})`, `error(Error)`, `closed({code,reason})`

## Report
```
{ version:1, createdAt:ISO, scenarioId, language, source:"gemini"|"groq"|"rules"|"mock",
  endReason, durationSec,
  outcome:"safe"|"partly"|"caught",
  headline:string,
  leaks:[{field:"idNumber"|"otp"|"upiPin"|"accountLast4"|"name", label:string, atSec:number}],
  tactics:[{name:string, quote:string, whyItWorks:string}],   // 0-4
  goodMoments:[{quote:string, why:string}],                    // 0-3
  sayNextTime:string, familyTip:string }
```
Outcome rule (code, not model): any of otp/upiPin/idNumber leaked, or endReason `complied` = caught; accountLast4 leaked, or `time_limit` = partly; otherwise safe. `safe_word` and `distress` ends are never described as failure. A name alone is not a failure.
Text fields are written in the drill language (`hinglish` in Roman script).

## Real-world help shown in the UI and coach
India cybercrime helpline 1930, cybercrime.gov.in. "Digital arrest" does not exist in Indian law.

## Gemini Live facts (checked against docs, Dec 2026)
- `wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent?key=KEY`
- first message `{setup:{model:"models/gemini-live-1", generationConfig:{responseModalities:["AUDIO"], speechConfig:{voiceConfig:{prebuiltVoiceConfig:{voiceName}}, languageCode}}, systemInstruction:{parts:[{text}]}, tools:[{functionDeclarations}], inputAudioTranscription:{}, outputAudioTranscription:{}, realtimeInputConfig:{automaticActivityDetection:{...}}}}`; wait for `setupComplete`
- send `{realtimeInput:{audio:{data:base64, mimeType:"audio/pcm;rate=16000"}}}` and `{realtimeInput:{text}}`
- receive `serverContent.{modelTurn.parts[].inlineData.data, inputTranscription.text, outputTranscription.text, interrupted, turnComplete}`, `toolCall.functionCalls[]`, `goAway`
- 120 s without client messages closes the socket; audio-only sessions last 15 min
- proactive audio cannot be turned off; omit affective dialog and history config

## Report model order (changed after live test, 2026-12-28)
`REPORT_MODEL` (gemini-3.5-flash-lite) -> `REPORT_MODEL_BACKUP` (gemini-3.8-flash) -> Groq if a key exists -> rules. Total budget 25 s, at most 10 s per attempt. In testing 3.8-flash returned 503 or timed out on 4 of 4 tries; 3.5-flash-lite answered 3 of 3 in 0.8-2.6 s.
