const DEFAULT_GEMINI_MODEL = "gemini-3.5-flash-lite";
const DEFAULT_TIMEOUT_MS = 15000;

/**
 * Call the Gemini generateContent REST API with structured JSON output.
 * Never logs or exposes GEMINI_API_KEY.
 */
export async function generateGeminiJson({
  systemInstruction,
  prompt,
  responseSchema,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  temperature = 0.2,
}) {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    return {
      ok: false,
      reason: "missing_api_key",
      message: "Gemini API key is not configured on the server.",
    };
  }

  const model = process.env.GEMINI_MODEL?.trim() || DEFAULT_GEMINI_MODEL;
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
    model
  )}:generateContent`;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const body = {
      contents: [
        {
          role: "user",
          parts: [{ text: prompt }],
        },
      ],
      generationConfig: {
        temperature,
        responseMimeType: "application/json",
        ...(responseSchema ? { responseSchema } : {}),
      },
      ...(systemInstruction
        ? {
            systemInstruction: {
              parts: [{ text: systemInstruction }],
            },
          }
        : {}),
    };

    let res;
    for (let attempt = 0; attempt < 2; attempt++) {
      res = await fetch(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": apiKey,
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      if (res.status < 500 || attempt === 1) break;
      await new Promise((r) => setTimeout(r, 600));
    }

    if (res.status === 429) {
      return {
        ok: false,
        reason: "rate_limited",
        message: "AI recommendation service is currently rate-limited. Please try again shortly.",
      };
    }

    if (!res.ok) {
      return {
        ok: false,
        reason: "upstream_error",
        message: `AI recommendation service returned status ${res.status}.`,
      };
    }

    const payload = await res.json();
    const rawText = payload?.candidates?.[0]?.content?.parts
      ?.map((p) => p?.text || "")
      .join("")
      .trim();

    if (!rawText) {
      return {
        ok: false,
        reason: "empty_response",
        message: "AI recommendation service returned an empty response.",
      };
    }

    const cleaned = rawText
      .replace(/^```json\s*/i, "")
      .replace(/^```\s*/i, "")
      .replace(/\s*```$/i, "")
      .trim();

    let parsed;
    try {
      parsed = JSON.parse(cleaned);
    } catch {
      return {
        ok: false,
        reason: "invalid_json",
        message: "AI recommendation service returned malformed JSON.",
      };
    }

    return {
      ok: true,
      model,
      data: parsed,
    };
  } catch (err) {
    if (err?.name === "AbortError") {
      return {
        ok: false,
        reason: "timeout",
        message: "AI recommendation request timed out.",
      };
    }
    return {
      ok: false,
      reason: "network_error",
      message: "Unable to reach the AI recommendation service.",
    };
  } finally {
    clearTimeout(timer);
  }
}
