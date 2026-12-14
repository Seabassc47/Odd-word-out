// Odd Word Out: writes secret hint words for a custom word.
// Runs on Netlify. Netlify's AI Gateway fills in ANTHROPIC_API_KEY and ANTHROPIC_BASE_URL automatically,
// so there is no API key to set up. Usage is billed to the site's Netlify credits.

const MODELS = ["claude-haiku-5-5", "claude-haiku-4-5", "claude-sonnet-4-5"]; // first one that the gateway accepts is used

function prompt(word){
  return `You write hints for a party word game. Crewmates all get a secret word. The imposter gets a hint word instead and has to bluff.

Secret word: "${word}"

Reply with:
- "category": a broad category the secret word belongs to (1 to 3 words). Examples: Pizza -> "Italian food", Minecraft -> "Video game", Soccer -> "Sport".
- "hints": two different words (1 or 2 words each) that are clearly connected to the secret word but also fit other things, so they don't give it away instantly. Examples: Pizza -> "Slice", "Cheese". Soccer -> "Goal", "Kick". Minecraft -> "Blocks", "Pickaxe".

Rules:
- Never use the secret word, any word from it, or a spelling of it, in the category or the hints.
- If the secret word looks like an inside joke or a name you don't know, base the hints on what its words suggest.
- If the input is gibberish or hateful, reply {"ok": false}.

Reply with only JSON, no other text: {"ok": true, "category": "...", "hints": ["...", "..."]}`;
}

const clean = s => String(s || "").replace(/\s+/g, " ").trim().slice(0, 30);

export default async (req) => {
  if (req.method !== "POST") return Response.json({ error: "method" }, { status: 405 });
  let word = "";
  try { word = clean((await req.json()).word); } catch {}
  if (!word) return Response.json({ error: "bad_word" }, { status: 400 });

  const key = process.env.ANTHROPIC_API_KEY;
  const base = (process.env.ANTHROPIC_BASE_URL || "https://api.anthropic.com").replace(/\/$/, "");
  if (!key) return Response.json({ error: "no_ai" }, { status: 503 });

  for (const model of MODELS) {
    let res;
    try {
      res = await fetch(`${base}/v1/messages`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-api-key": key, "anthropic-version": "2023-06-01" },
        body: JSON.stringify({ model, max_tokens: 150, messages: [{ role: "user", content: prompt(word) }] }),
      });
    } catch {
      return Response.json({ error: "ai_unreachable" }, { status: 502 });
    }
    if (res.status === 400 || res.status === 404) continue; // model not offered here: try the next one
    if (!res.ok) return Response.json({ error: "ai_error", status: res.status }, { status: 502 });
    const data = await res.json().catch(() => null);
    const text = (data && data.content || []).map(c => c.text || "").join("");
    const json = text.match(/\{[\s\S]*\}/);
    let out = null;
    try { out = json && JSON.parse(json[0]); } catch {}
    if (!out || out.ok !== true) return Response.json({ ok: false, error: "no_hints" });
    const category = clean(out.category);
    const hints = (Array.isArray(out.hints) ? out.hints : []).map(clean).filter(Boolean).slice(0, 2);
    if (!category || hints.length < 2) return Response.json({ ok: false, error: "no_hints" });
    return Response.json({ ok: true, category, hints });
  }
  return Response.json({ error: "no_model" }, { status: 502 });
};

// Served at /api/hints. The rate limit keeps strangers from burning through the site's credits.
export const config = {
  path: "/api/hints",
  rateLimit: { windowLimit: 20, windowSize: 60, aggregateBy: ["ip", "domain"] },
};
