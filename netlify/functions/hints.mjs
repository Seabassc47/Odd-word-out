// Odd Word Out: writes secret hint words for a custom word.
// Runs on Netlify. Netlify's AI Gateway fills in ANTHROPIC_API_KEY and ANTHROPIC_BASE_URL automatically,
// so there is no API key to set up. Usage is billed to the site's Netlify credits.
//
// Test it in a browser: https://odd-word-out.netlify.app/api/hints?test=pizza

// Models to try, in order. If none is offered, the function asks the gateway which models it has.
const PREFERRED = [
  "claude-haiku-5-5", "claude-haiku-4-5", "claude-haiku-4-5-20251001",
  "claude-3-5-haiku-latest", "claude-sonnet-4-5", "claude-sonnet-4-5-20250929",
];
let workingModel = null; // remembered while the function stays warm

function prompt(word){
  return `You write hints for a party word game. Crewmates all get a secret word. The imposter gets a hint word instead and has to bluff.

Secret word: "${word}"

Reply with:
- "category": a broad category the secret word belongs to (1 to 3 words). Examples: Pizza -> "Italian food", Minecraft -> "Video game", Soccer -> "Sport".
- "hints": two different words (1 or 2 words each) that are clearly connected to the secret word but also fit other things, so they don't give it away instantly. Examples: Pizza -> "Slice", "Cheese". Soccer -> "Goal", "Kick". Minecraft -> "Blocks", "Pickaxe".

Rules:
- Never use the secret word, any word from it, or a spelling of it, in the category or the hints.
- If the secret word looks like an inside joke, a place, or a name you don't know well, base the hints on what it suggests.
- If the input is gibberish or hateful, reply {"ok": false}.

Reply with only JSON, no other text: {"ok": true, "category": "...", "hints": ["...", "..."]}`;
}

const clean = s => String(s || "").replace(/\s+/g, " ").trim().slice(0, 30);
const headers = key => ({ "content-type": "application/json", "x-api-key": key, "anthropic-version": "2023-06-01" });

async function listModels(base, key){
  try {
    const r = await fetch(`${base}/v1/models?limit=100`, { headers: headers(key) });
    if (!r.ok) return { ok: false, status: r.status, text: (await r.text()).slice(0, 300) };
    const d = await r.json();
    return { ok: true, ids: (d.data || []).map(m => m.id) };
  } catch (e) { return { ok: false, error: String(e).slice(0, 200) }; }
}

// Returns { status, body } so both the game (POST) and the browser test (GET) can use it.
async function makeHints(word){
  const key = process.env.ANTHROPIC_API_KEY;
  const base = (process.env.ANTHROPIC_BASE_URL || "https://api.anthropic.com").replace(/\/$/, "");
  if (!key) return { status: 503, body: { error: "no_ai", detail: "No AI credentials on this deploy (AI Gateway not active here)." } };

  const candidates = workingModel ? [workingModel, ...PREFERRED.filter(m => m !== workingModel)] : PREFERRED.slice();
  const tried = [];
  let listed = null;
  for (let i = 0; i < candidates.length; i++) {
    const model = candidates[i];
    let res;
    try {
      res = await fetch(`${base}/v1/messages`, {
        method: "POST", headers: headers(key),
        body: JSON.stringify({ model, max_tokens: 200, messages: [{ role: "user", content: prompt(word) }] }),
      });
    } catch (e) {
      return { status: 502, body: { error: "ai_unreachable", detail: String(e).slice(0, 200), tried } };
    }
    if (!res.ok) {
      tried.push({ model, status: res.status, text: (await res.text()).slice(0, 300) });
      if (res.status === 401 || res.status === 403 || res.status === 429) return { status: 502, body: { error: "ai_error", tried } };
      // Probably a model this gateway doesn't offer. Once the list runs out, ask which models it has.
      if (i === candidates.length - 1 && !listed) {
        listed = await listModels(base, key);
        if (listed.ok) {
          const ids = listed.ids.filter(id => !candidates.includes(id));
          const ranked = ids.filter(id => /haiku/i.test(id)).concat(ids.filter(id => /sonnet/i.test(id)), ids.filter(id => /claude/i.test(id)));
          candidates.push(...[...new Set(ranked)].slice(0, 4));
        }
      }
      continue;
    }
    workingModel = model;
    const data = await res.json().catch(() => null);
    const text = (data && data.content || []).map(c => c.text || "").join("");
    const match = text.match(/\{[\s\S]*\}/);
    let out = null;
    try { out = match && JSON.parse(match[0]); } catch {}
    if (!out || out.ok !== true) return { status: 200, body: { ok: false, error: "no_hints", model, raw: text.slice(0, 300) } };
    const category = clean(out.category);
    const hints = (Array.isArray(out.hints) ? out.hints : []).map(clean).filter(Boolean).slice(0, 2);
    if (!category || hints.length < 2) return { status: 200, body: { ok: false, error: "no_hints", model, raw: text.slice(0, 300) } };
    return { status: 200, body: { ok: true, category, hints, model } };
  }
  return { status: 502, body: { error: "no_model", tried, models: listed } };
}

export default async (req) => {
  if (req.method === "GET") {
    const test = clean(new URL(req.url).searchParams.get("test"));
    if (!test) return Response.json({ error: "method", hint: "Add ?test=pizza to the address to try the AI." }, { status: 405 });
    const r = await makeHints(test);
    if (r.status >= 500) console.log("hints test failed", JSON.stringify(r.body));
    return Response.json({ test, ...r.body, gateway: !!process.env.ANTHROPIC_BASE_URL }, { status: r.status });
  }
  if (req.method !== "POST") return Response.json({ error: "method" }, { status: 405 });
  let word = "";
  try { word = clean((await req.json()).word); } catch {}
  if (!word) return Response.json({ error: "bad_word" }, { status: 400 });
  const r = await makeHints(word);
  if (r.status >= 500) console.log("hints failed", JSON.stringify(r.body));
  return Response.json(r.body, { status: r.status });
};

// Served at /api/hints. The rate limit keeps strangers from burning through the site's credits.
export const config = {
  path: "/api/hints",
  rateLimit: { windowLimit: 20, windowSize: 60, aggregateBy: ["ip", "domain"] },
};
