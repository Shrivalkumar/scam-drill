# What broke

Found on 28 Dec 2026, in real calls to Gemini. A macOS computer voice played the person in these runs, not a human tester.

| What happened | Cause | What changed |
| --- | --- | --- |
| The report model returned 503 or timed out on 4 of 4 tries | gemini-3.8-flash was overloaded | gemini-3.5-flash-lite is now first (3 of 3 tries under 3 s), then 3.8-flash, Groq, fixed rules |
| The coach asked the person to say a sentence, then praised them before they had said anything | The prompt listed all steps, so the model did them in one breath | The prompt now makes it stop and listen after the question |
| The caller said `end_call(reason="caller_gave_up")` out loud and the call never ended | The model wrote its tool call as speech | The server spots this text, hides it and ends the call |
| The caller's last sentence was cut off | The tool call arrives while speech is still being made | The call ends 0.8 s after the last audio, 8 s at most |
| The report praised "please don't block my SIM" | "Things done well" was too vague in the prompt | Only refusing, doubting, checking, involving family, 1930 or ending the call count |
| After "I have chest pain", the report quoted it as a good moment | Distress was treated like any other call | No analysis after distress, just an instant kind page |
| The advice used male or female verbs at random | Hindi verbs carry gender | The prompt asks for neutral wording |
| 1930 was hidden in the captions | It was said twice, so it looked like an 8-digit number | Repeats of 1930 are never masked |
| An empty audio chunk could silence the caller for good | Gemini sometimes sends a chunk of one sample, which became an empty chunk that the player never moved past | Empty chunks are skipped, with a test |
| On the deployed site the coach was refused: "free limit reached" | gemini-live-1 allows 20 sessions a day on the free tier, and a drill with its coach uses two | The server moves to gemini-4-live, then gemini-3.8-live, which have their own limits |

## Known limits

- Three or fewer digits said alone are not masked. Real names and addresses are not masked at all.
- If one digit of the OTP is misheard, the leak may be missed.
- Distress detection in code knows clear phrases only. Tone is left to the model.
- The caller starts talking as soon as the card appears.
- Not tried yet: Safari, iPhone, Android, Bluetooth headsets, loudspeaker echo.

## From real testers

_To be filled in after a real person tries it: who, what they said or did, what broke._
