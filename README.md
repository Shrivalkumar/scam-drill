# Scam Drill

A fire drill for "digital arrest" phone calls. An AI plays a made-up officer in Hinglish, Hindi or English. You practise getting off the call. Then a calm coach talks it through with you, and you get a one-page report.

Everyone in the call is invented, the person agrees first, and they use a fake identity card shown on screen.

**Live: https://scam-drill-wmhx.onrender.com**

You need an access code to start a call, so that the free voice quota is not used up by strangers. Ask me for one. The first load can take about a minute, because the free server sleeps when nobody is using it.

## Run it

Needs Node 22 or newer.

```
npm install
npm run mock          # scripted caller, no keys needed
```

For real calls, copy `.env.example` to `.env`, add a Gemini key, then `npm start` and open http://localhost:3000. A Groq key is optional.

Browsers only allow the microphone on `localhost` or `https`. To use a phone, deploy it first.

## How it works

```
browser  --16 kHz mic audio-->  Node relay  -->  Gemini Live (caller, then coach)
         <--24 kHz voice------             <--  voice + transcripts of both sides
                                    |
                                    +--> masked transcript --> Gemini text model --> report
                                         (backup model, then Groq, then fixed rules)
```

- **The relay** keeps the API key off the page, enforces the time limits, and ends the call on the safe word or on signs of distress even if the model misses them.
- **Facts come from code.** What was leaked, when, and the outcome are computed. The model only writes the tactics, the good moments and the advice, and any quote that was not really said is dropped.
- **Numbers are masked** before the transcript goes to the page, the logs or the report model.

`docs/CONTRACT.md` has the message format, `docs/WALKTHROUGH.md` explains the code, `docs/FAILURE_LOG.md` lists what broke.

## Tests

```
npm test                                  # offline, about 3 seconds
node tools/live-check.mjs 3000            # five real calls, against a running server
```

`live-check` uses the macOS Hindi voice as the person, and real API quota.

## Privacy

The app stores no audio. Reports stay in the browser. Audio does go to Google's Gemini API, and on the free tier Google may use it to improve its products. The consent screen says so.

## Deploy

`render.yaml` and `Dockerfile` are ready for a free Render web service. Set `ACCESS_CODE` first, or strangers can use up your quota.

## Left out on purpose

Real phone numbers, accounts, a database, an avatar, voice cloning, more than three scenarios.
