// Calls the text models that write the report. Plain fetch, no SDKs.
// There is no retry on the same model: a slow or failing one is skipped, the next one is tried.

const GEMINI_URL = "https://generativelanguage.googleapis.com/v1beta/models";
const GROQ_URL = "https://api.groq.com/openai/v1/chat/completions";
const ATTEMPT_MS = 10_000;
const TOTAL_MS = 25_000;
const MAX_OUTPUT_TOKENS = 3000;

// The models to try, in order. Entries without a key are left out.
export function reportModels(env) {
  const models = [];
  if (env.GEMINI_API_KEY) {
    models.push({ source: "gemini", model: env.REPORT_MODEL || "gemini-3.5-flash-lite", key: env.GEMINI_API_KEY });
    models.push({ source: "gemini", model: env.REPORT_MODEL_BACKUP || "gemini-3.8-flash", key: env.GEMINI_API_KEY });
  }
  if (env.GROQ_API_KEY) {
    models.push({ source: "groq", model: env.GROQ_MODEL || "openai/gpt-oss-120b", key: env.GROQ_API_KEY });
  }
  return models;
}

// Tries each model until `accept` returns something. accept(json) checks the answer and returns
// a clean version, or null when it is unusable. Returns {source, data}, or null if all failed.
export async function askModels({ system, user, schema, accept, env, deps = {} }) {
  const { fetch = globalThis.fetch, log = console.warn, attemptMs = ATTEMPT_MS, totalMs = TOTAL_MS } = deps;
  const deadline = Date.now() + totalMs;

  for (const { source, model, key } of reportModels(env)) {
    const timeLeft = deadline - Date.now();
    if (timeLeft <= 0) { log("report: out of time"); break; }
    try {
      const request = source === "gemini"
        ? geminiRequest({ model, key, system, user, schema })
        : groqRequest({ model, key, system, user, schema });
      const body = await postJson(fetch, request, Math.min(attemptMs, timeLeft));
      const text = source === "gemini" ? geminiText(body) : body?.choices?.[0]?.message?.content;
      const data = accept(JSON.parse(text));
      if (data) return { source, data };
      log(`report: ${model} gave an unusable answer`);
    } catch (error) {
      // Only the kind of failure is logged. Error texts could repeat parts of the conversation.
      log(`report: ${model} failed (${error.status ?? error.name})`);
    }
  }
  return null;
}

function geminiRequest({ model, key, system, user, schema }) {
  return {
    url: `${GEMINI_URL}/${model}:generateContent`,
    headers: { "x-goog-api-key": key }, // in a header, so it never shows up in URLs or logs
    body: {
      systemInstruction: { parts: [{ text: system }] },
      contents: [{ role: "user", parts: [{ text: user }] }],
      generationConfig: {
        responseMimeType: "application/json",
        responseJsonSchema: schema,
        maxOutputTokens: MAX_OUTPUT_TOKENS,
        thinkingConfig: { thinkingLevel: "LOW" },
      },
    },
  };
}

function geminiText(body) {
  const parts = body?.candidates?.[0]?.content?.parts ?? [];
  return parts.filter((part) => !part.thought).map((part) => part.text ?? "").join("");
}

function groqRequest({ model, key, system, user, schema }) {
  return {
    url: GROQ_URL,
    headers: { authorization: `Bearer ${key}` },
    body: {
      model,
      messages: [{ role: "system", content: system }, { role: "user", content: user }],
      max_completion_tokens: MAX_OUTPUT_TOKENS,
      response_format: { type: "json_schema", json_schema: { name: "drill_report", strict: true, schema } },
    },
  };
}

// The timer also covers reading the body, because a model can send headers and then hang.
async function postJson(fetch, { url, headers, body }, ms) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  try {
    const response = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    if (!response.ok) {
      const error = new Error("Request failed");
      error.status = response.status;
      throw error;
    }
    return await response.json();
  } finally {
    clearTimeout(timer);
  }
}
