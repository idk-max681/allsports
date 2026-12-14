import fs from 'node:fs';
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const MOCK = process.argv.includes('--mock') || process.env.MOCK === '1';
const LANGNAME = { en: 'English', it: 'Italian', es: 'Spanish', fr: 'French', de: 'German', pt: 'Brazilian Portuguese' };

/** GET JSON. In mock mode, reads test/fixtures/<name>.json instead of the network. */
export async function getJSON(url, { headers = {}, fixture } = {}) {
  if (MOCK) {
    const f = `test/fixtures/${fixture}.json`;
    return fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : {};
  }
  const r = await fetch(url, { headers: { 'User-Agent': `AllSportsBot/1.0 (+https://github.com/${process.env.GITHUB_REPOSITORY || 'allsports'})`, Accept: 'application/json', ...headers } });
  if (!r.ok) throw new Error(`${r.status} ${r.statusText} for ${url}`);
  return r.json();
}

const nums = (s) => (String(s).match(/\d+(?:[.,]\d+)?/g) || []).map((x) => x.replace(',', '.'));
/** Rejects text that contains a number which is not present in the facts (basic anti-hallucination check). */
export function checkNumbers(text, facts) {
  const allowed = new Set(nums(JSON.stringify(facts)));
  const bad = nums(text).filter((n) => !allowed.has(n) && !/^20\d\d$/.test(n));
  return bad;
}
export function validateArticleText(a, facts) {
  const errs = [];
  for (const [lang, v] of Object.entries(a)) {
    if (!v || typeof v.t !== 'string' || typeof v.p !== 'string' || !Array.isArray(v.b)) { errs.push(`${lang}: wrong shape`); continue; }
    if (v.t.length < 8 || v.t.length > 160) errs.push(`${lang}: title length`);
    if (v.b.length < 2 || v.b.length > 4 || v.b.some((x) => typeof x !== 'string' || x.length < 40)) errs.push(`${lang}: body paragraphs`);
    const all = [v.t, v.p, ...v.b].join(' ');
    if (/https?:|<\w/.test(all)) errs.push(`${lang}: contains link or markup`);
    const bad = checkNumbers(all, facts);
    if (bad.length) errs.push(`${lang}: numbers not in the facts: ${[...new Set(bad)].join(', ')}`);
  }
  return errs;
}

const PROMPT = (facts, langs) => `You are a careful sports news writer for the site AllSports.
Write ONE short news article using ONLY the facts in the JSON below.
Rules:
- Do not add any name, number, date, cause, opinion or quote that is not in the facts.
- Neutral tone, plain words. Title up to 14 words. "subtitle" is one sentence. "body" has exactly 2 paragraphs of 35-60 words.
- Do not copy sentences from any source; write in your own words.
- Write the article in these languages: ${langs.map((l) => `${l} (${LANGNAME[l]})`).join(', ')}. Keep names of people, teams and places unchanged.
- Answer with JSON only, in this exact shape: {${langs.map((l) => `"${l}":{"title":"","subtitle":"","body":["",""]}`).join(',')}}
FACTS:
${JSON.stringify(facts)}`;

let MODEL = null; // model found automatically when the configured one is no longer available
const apiErr = (msg, status) => Object.assign(new Error(msg), { status });
const GEM = 'https://generativelanguage.googleapis.com/v1beta';

/** Pick the newest "flash" model that can generate text (stable ones first). */
export function pickFlash(names) {
  const flash = names.filter((n) => /flash/.test(n) && !/(lite|image|tts|live|audio|thinking|vision|robotics|embedding)/.test(n));
  const stable = flash.filter((n) => !/(preview|exp)/.test(n));
  const ver = (n) => parseFloat((n.match(/(\d+(?:\.\d+)?)/) || [0, 0])[1]);
  const best = (l) => [...l].sort((x, y) => ver(y) - ver(x) || x.length - y.length)[0] || null;
  return best(stable) || best(flash);
}
async function listModels(key) {
  const r = await fetch(`${GEM}/models?pageSize=200`, { headers: { 'x-goog-api-key': key } });
  if (!r.ok) throw apiErr(`Gemini list models ${r.status}`, r.status);
  const j = await r.json();
  return (j.models || []).filter((m) => (m.supportedGenerationMethods || []).includes('generateContent')).map((m) => m.name.replace(/^models\//, ''));
}
const callGemini = (model, key, prompt) => fetch(`${GEM}/models/${model}:generateContent`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-goog-api-key': key }, body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }], generationConfig: { temperature: 0.3, responseMimeType: 'application/json' } }) });

/** Ask Gemini to write the article (or, in mock mode, write it from the facts without any network). */
export async function writeArticle(facts, langs, cfg) {
  let raw;
  if (MOCK) raw = mockWrite(facts, langs);
  else {
    const key = process.env.GEMINI_API_KEY;
    if (!key) throw apiErr('GEMINI_API_KEY is missing', 401);
    const prompt = PROMPT(facts, langs);
    let r = await callGemini(process.env.GEMINI_MODEL || MODEL || cfg.geminiModel, key, prompt);
    if (r.status === 404 && !MODEL) { // the configured model was retired: find the current one once and retry
      const m = pickFlash(await listModels(key));
      if (m) { console.log(`Model ${cfg.geminiModel} is not available. Using ${m} instead (set "geminiModel" in config/config.json to keep it).`); MODEL = m; r = await callGemini(m, key, prompt); }
    }
    if (!r.ok) throw apiErr(`Gemini ${r.status}: ${(await r.text()).slice(0, 160).replace(/\s+/g, ' ')}`, r.status);
    const j = await r.json();
    raw = JSON.parse(j.candidates?.[0]?.content?.parts?.[0]?.text ?? 'null');
  }
  const out = {};
  for (const l of langs) { const v = raw?.[l]; out[l] = v && { t: v.title, p: v.subtitle, b: v.body }; }
  return out;
}

function mockWrite(f, langs) {
  const bad = process.env.MOCK_BAD === '1' ? ' A crowd of 99999 watched.' : '';
  let en, it;
  if (f.type === 'match') {
    const res = `${f.home} ${f.homeGoals}-${f.awayGoals} ${f.away}`;
    en = { title: `${res} in ${f.competition}`, subtitle: `${f.home} and ${f.away} met in ${f.competition} on ${f.date}.`,
      body: [`${f.home} played ${f.away} in ${f.competition} on ${f.date}. The final score was ${f.homeGoals}-${f.awayGoals}, according to the match data used for this report.${bad}`, `This is an automatic summary based only on the final score. More details will be added when the data provider publishes them.`] };
    it = { title: `${res} in ${f.competition}`, subtitle: `${f.home} e ${f.away} si sono affrontate in ${f.competition} il ${f.date}.`,
      body: [`${f.home} ha giocato contro ${f.away} in ${f.competition} il ${f.date}. Il risultato finale è stato ${f.homeGoals}-${f.awayGoals}, secondo i dati della partita usati per questo resoconto.${bad}`, `Questo è un riassunto automatico basato solo sul risultato finale. Altri dettagli saranno aggiunti quando il fornitore dei dati li pubblicherà.`] };
  } else {
    const top = f.results.slice(0, 3).map((r) => r.driver).join(', ');
    en = { title: `${f.raceName}: ${f.results[0].driver} wins`, subtitle: `${f.results[0].driver} won the round ${f.round} race on ${f.date}.`,
      body: [`${f.results[0].driver} won the ${f.raceName}, round ${f.round} of ${f.season}, on ${f.date}. The first three were ${top}.${bad}`, `This is an automatic summary based only on the classification published by the data provider.`] };
    it = { title: `${f.raceName}: vince ${f.results[0].driver}`, subtitle: `${f.results[0].driver} ha vinto la gara del round ${f.round} il ${f.date}.`,
      body: [`${f.results[0].driver} ha vinto il ${f.raceName}, round ${f.round} del ${f.season}, il ${f.date}. I primi tre sono stati ${top}.${bad}`, `Questo è un riassunto automatico basato solo sulla classifica pubblicata dal fornitore dei dati.`] };
  }
  const all = { en, it };
  return Object.fromEntries(langs.map((l) => [l, all[l] || all.en]));
}
