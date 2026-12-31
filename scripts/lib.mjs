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

/** GET text (RSS / Atom). In mock mode reads test/fixtures/<name>.xml. */
export async function getText(url, { fixture } = {}) {
  if (MOCK) { const f = `test/fixtures/${fixture}.xml`; return fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : ''; }
  const r = await fetch(url, { headers: { 'User-Agent': `AllSportsBot/1.0 (+https://github.com/${process.env.GITHUB_REPOSITORY || 'allsports'})`, Accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml' } });
  if (!r.ok) throw new Error(`${r.status} ${r.statusText} for ${url}`);
  return r.text();
}
const decode = (x) => x.replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16))).replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(+d)).replace(/&quot;/g, '"').replace(/&apos;|&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
const clean = (x) => decode(x.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
/** Minimal RSS 2.0 / Atom reader -> [{title, description, link, date}] */
export function parseRss(xml) {
  const items = [];
  for (const m of String(xml).matchAll(/<(item|entry)\b[\s\S]*?<\/\1>/gi)) {
    const b = m[0], g = (t) => { const r = b.match(new RegExp(`<${t}\\b[^>]*>([\\s\\S]*?)</${t}>`, 'i')); return r ? clean(r[1]) : ''; };
    const href = b.match(/<link\b[^>]*href="([^"]+)"/i)?.[1];
    items.push({ title: g('title'), description: g('description') || g('summary') || g('content'), link: g('link') || href || '', date: g('pubDate') || g('published') || g('updated') || g('dc:date') });
  }
  return items;
}
/** True when the text repeats 6 or more words in a row from the source (we want a rewrite, not a copy). */
export function copiesSource(text, source) {
  const w = (x) => String(x).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim().split(' ').filter(Boolean);
  const t = w(text), src = w(source), grams = new Set();
  for (let i = 0; i + 6 <= src.length; i++) grams.add(src.slice(i, i + 6).join(' '));
  for (let i = 0; i + 6 <= t.length; i++) if (grams.has(t.slice(i, i + 6).join(' '))) return true;
  return false;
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
    if (v.b.length < (facts.type === 'brief' ? 1 : 2) || v.b.length > 4 || v.b.some((x) => typeof x !== 'string' || x.length < 40)) errs.push(`${lang}: body paragraphs`);
    const all = [v.t, v.p, ...v.b].join(' ');
    if (/https?:|<\w/.test(all)) errs.push(`${lang}: contains link or markup`);
    if (facts.type === 'brief' && copiesSource(all, `${facts.headline} ${facts.summary}`)) errs.push(`${lang}: copies the source`);
    const bad = checkNumbers(all, facts);
    if (bad.length) errs.push(`${lang}: numbers not in the facts: ${[...new Set(bad)].join(', ')}`);
  }
  return errs;
}

const SHAPE = {
  brief: 'exactly 1 paragraph of 30-60 words (a short news brief). Rewrite the headline and summary completely in your own words; never repeat 6 words in a row from them and add nothing that is not in them',
  match: 'between 2 and 3 paragraphs of 40-80 words: what happened in the match, then where the result leaves both teams (use the table context only if it is in the facts), then a neutral closing sentence without new facts',
  f1: 'between 2 and 3 paragraphs of 40-80 words: the winner and the podium, the rest of the top ten, and a neutral closing sentence',
  roundup: 'exactly 3 paragraphs of 50-90 words: the results (group them: biggest wins, draws, surprises if the facts allow), then the league table, then what comes next only if it is in the facts',
  preview: 'between 2 and 3 paragraphs of 40-80 words about the coming matches (mention dates, never times; use the table positions if they are in the facts)',
  analysis: 'exactly 3 paragraphs of 50-90 words: the picture, the numbers that explain it, and a neutral closing sentence; every number must come from the facts' };
const PROMPT = (facts, langs) => `You are a sports journalist writing for the site AllSports. Write ONE news article using ONLY the facts in the JSON below.
Style: clear, lively and neutral. Lead with the most important fact. Vary sentence length. No clichés, no filler, no exclamation marks, never address the reader.
Hard rules:
- Never add a name, number, date, cause, opinion or quote that is not in the facts. If the facts are thin, write less instead of inventing.
- Do not copy sentences from any source: write in your own words.
- The title has up to 14 words and tells the news. "subtitle" is one sentence that adds something the title does not say. "body" has ${SHAPE[facts.type] || SHAPE.match}.
- Write the article in these languages: ${langs.map((l) => `${l} (${LANGNAME[l]})`).join(', ')}. Keep names of people, teams and places unchanged. Each language must read as if it was written natively, not translated word by word.
- Answer with JSON only, in this exact shape: {${langs.map((l) => `"${l}":{"title":"","subtitle":"","body":["",""]}`).join(',')}}
FACTS:
${JSON.stringify(facts)}`;

const apiErr = (msg, status) => Object.assign(new Error(msg), { status });
const GEM = 'https://generativelanguage.googleapis.com/v1beta';
let MODEL = null; // Gemini model found automatically when the configured one is no longer available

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

/** Which AI writes the articles: "auto" uses whichever key is present (Meta Muse, then Claude, then Gemini). */
export function resolveLLM(cfg) {
  const l = cfg.llm || {};
  let p = l.provider || 'auto';
  if (p === 'auto') p = process.env.MODEL_API_KEY ? 'meta' : process.env.ANTHROPIC_API_KEY ? 'anthropic' : 'gemini';
  const base = {
    meta: { kind: 'openai', baseUrl: 'https://api.meta.ai/v1', model: 'muse-spark-1.3', keyEnv: 'MODEL_API_KEY', delayMs: 1500 },
    anthropic: { kind: 'anthropic', baseUrl: 'https://api.anthropic.com/v1', model: 'claude-sonnet-5-6', keyEnv: 'ANTHROPIC_API_KEY', delayMs: 1500 },
    openai: { kind: 'openai', baseUrl: 'https://api.openai.com/v1', model: '', keyEnv: 'OPENAI_API_KEY', delayMs: 1500 },
    gemini: { kind: 'gemini', model: cfg.geminiModel || 'gemini-3.8-flash', keyEnv: 'GEMINI_API_KEY', delayMs: 6000 }
  }[p];
  if (!base) throw new Error(`Unknown AI provider "${p}" in config/config.json (use auto, meta, anthropic, openai or gemini)`);
  return { provider: p, ...base, ...(l[p] || {}) };
}
/** Pause between two requests (the free Gemini plan allows few requests per minute). */
export const llmDelay = (cfg) => { try { return resolveLLM(cfg).delayMs; } catch { return 1500; } };

/** Reads the JSON object out of a model answer, also when it is wrapped in ``` fences or has text around it. */
export function parseJsonLoose(t) {
  const x = String(t ?? '').replace(/```(?:json)?/gi, '');
  const i = x.indexOf('{'), j = x.lastIndexOf('}');
  if (i < 0 || j < i) throw new Error('the AI answer has no JSON');
  return JSON.parse(x.slice(i, j + 1));
}

async function askLLM(llm, prompt) {
  const key = process.env[llm.keyEnv];
  if (!key) throw apiErr(`${llm.keyEnv} is missing (add it in Settings > Secrets > Actions)`, 401);
  let r;
  if (llm.kind === 'openai') {
    r = await fetch(`${llm.baseUrl}/chat/completions`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
      body: JSON.stringify({ model: llm.model, max_tokens: llm.maxTokens || 8000, messages: [{ role: 'user', content: prompt }] }) });
    if (!r.ok) throw apiErr(`${llm.provider} ${r.status}: ${(await r.text()).slice(0, 160).replace(/\s+/g, ' ')}`, r.status);
    const j = await r.json(); return j.choices?.[0]?.message?.content;
  }
  if (llm.kind === 'anthropic') {
    r = await fetch(`${llm.baseUrl}/messages`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': key, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({ model: llm.model, max_tokens: llm.maxTokens || 4096, messages: [{ role: 'user', content: prompt }] }) });
    if (!r.ok) throw apiErr(`${llm.provider} ${r.status}: ${(await r.text()).slice(0, 160).replace(/\s+/g, ' ')}`, r.status);
    const j = await r.json(); return (j.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('');
  }
  // Gemini
  const call = (model) => fetch(`${GEM}/models/${model}:generateContent`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-goog-api-key': key },
    body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }], generationConfig: { temperature: 0.3, responseMimeType: 'application/json' } }) });
  r = await call(process.env.GEMINI_MODEL || MODEL || llm.model);
  if (r.status === 404 && !MODEL) { // the configured model was retired: find the current one once and retry
    const m = pickFlash(await listModels(key));
    if (m) { console.log(`Model ${llm.model} is not available. Using ${m} instead (set the model in config/config.json to keep it).`); MODEL = m; r = await call(m); }
  }
  if (!r.ok) throw apiErr(`Gemini ${r.status}: ${(await r.text()).slice(0, 160).replace(/\s+/g, ' ')}`, r.status);
  const j = await r.json(); return j.candidates?.[0]?.content?.parts?.[0]?.text;
}

let announced = false;
/** Ask the AI to write the article (or, in mock mode, write it from the facts without any network). */
export async function writeArticle(facts, langs, cfg) {
  let raw;
  if (MOCK) raw = mockWrite(facts, langs);
  else {
    const llm = resolveLLM(cfg);
    if (!announced) { console.log(`AI: ${llm.provider} / ${llm.model}`); announced = true; }
    const prompt = PROMPT(facts, langs);
    try { raw = parseJsonLoose(await askLLM(llm, prompt)); }
    catch (e) { if (e.status || !/JSON|Unexpected|position/.test(e.message)) throw e; raw = parseJsonLoose(await askLLM(llm, prompt)); } // one retry when the answer was not valid JSON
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
  } else if (f.type === 'analysis') {
    const list = f.lines.join('; ');
    en = { title: `${f.competition}: ${f.kind}`, subtitle: `A look at the numbers behind the ${f.kind} in ${f.competition}.`,
      body: [`This is the picture in ${f.competition}: ${list}.${bad}`, `The figures come from the latest data published by the provider and are updated every week.`, `This is an automatic analysis based only on those figures.`] };
    it = { title: `${f.competition}: ${f.kind}`, subtitle: `Uno sguardo ai numeri di ${f.competition}.`,
      body: [`Questo è il quadro in ${f.competition}: ${list}.${bad}`, `I numeri arrivano dagli ultimi dati pubblicati dal fornitore e vengono aggiornati ogni settimana.`, `Questa è un’analisi automatica basata solo su quei numeri.`] };
  } else if (f.type === 'brief') {
    const w = f.headline.split(/\s+/).slice(0, 4).join(' ');
    en = { title: `${f.sport}: ${w}`, subtitle: `A short ${f.sport} brief based on a report by ${f.source}.`, body: [`${f.source} reported on ${f.date} about this ${f.sport} story.${bad} The original report has the full details, so please read it on the source site.`] };
    it = { title: `${f.sport}: ${w}`, subtitle: `Una breve di ${f.sport} basata su un articolo di ${f.source}.`, body: [`${f.source} ha riportato il ${f.date} questa notizia di ${f.sport}.${bad} L’articolo originale contiene tutti i dettagli: leggilo sul sito della fonte.`] };
  } else if (f.type === 'roundup') {
    const list = f.results.map((r) => `${r.home} ${r.homeGoals}-${r.awayGoals} ${r.away}`).join('; ');
    const tab = (f.standings || []).map((t) => `${t.pos}. ${t.team} (${t.pts})`).join(', ');
    en = { title: `${f.competition}: ${f.count} results to catch up on`, subtitle: `A quick look at the latest ${f.competition} results.`,
      body: [`These are the latest results in ${f.competition}: ${list}.${bad}`, tab ? `The table now reads: ${tab}.` : `The table is not part of this summary because the data provider did not send it.`, `This is an automatic summary based only on the data published by the provider.`] };
    it = { title: `${f.competition}: ${f.count} risultati da recuperare`, subtitle: `Uno sguardo agli ultimi risultati di ${f.competition}.`,
      body: [`Questi sono gli ultimi risultati in ${f.competition}: ${list}.${bad}`, tab ? `La classifica ora è: ${tab}.` : `La classifica non fa parte di questo riassunto perché il fornitore dei dati non l’ha inviata.`, `Questo è un riassunto automatico basato solo sui dati pubblicati dal fornitore.`] };
  } else if (f.type === 'preview') {
    const list = f.fixtures.map((x) => `${x.home} v ${x.away} on ${x.date}`).join('; ');
    const listIt = f.fixtures.map((x) => `${x.home} contro ${x.away} il ${x.date}`).join('; ');
    en = { title: `${f.competition}: ${f.fixtures.length} matches coming up`, subtitle: `The next ${f.competition} fixtures.`,
      body: [`Coming up in ${f.competition}: ${list}.${bad}`, `This is an automatic preview based only on the published schedule. Kick-off times are in the match list on the site.`] };
    it = { title: `${f.competition}: in arrivo ${f.fixtures.length} partite`, subtitle: `Le prossime partite di ${f.competition}.`,
      body: [`In arrivo in ${f.competition}: ${listIt}.${bad}`, `Questa è un’anteprima automatica basata solo sul calendario pubblicato. Gli orari delle partite sono nell’elenco del sito.`] };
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

// ---------- ESPN scoreboard (unofficial public JSON, no key): used for goals/cards and for extra sports
const ESPN = 'https://site.api.espn.com/apis/site/v2/sports';
function normEspn(e) {
  const c = e.competitions?.[0] || {}, cs = c.competitors || [];
  const h = cs.find((x) => x.homeAway === 'home') || cs[0] || {}, a = cs.find((x) => x.homeAway === 'away') || cs[1] || {};
  const t = (x) => ({ id: String(x.team?.id ?? x.id ?? ''), name: x.team?.displayName || x.team?.shortDisplayName || x.team?.name || '', score: Number(x.score) });
  return { id: String(e.id), date: e.date, done: !!e.status?.type?.completed, home: t(h), away: t(a), details: c.details || [] };
}
export async function espnBoard(sport, ymd) {
  const j = await getJSON(`${ESPN}/${sport}/scoreboard?dates=${ymd}`, { fixture: `espn-${sport.replace(/[^a-z0-9]+/gi, '_')}` });
  return (j.events || []).map(normEspn);
}
const ALIAS = { psg: 'paris saint germain', 'man city': 'manchester city', 'man united': 'manchester united', spurs: 'tottenham', 'nott m forest': 'nottingham forest', 'paris fc': 'paris fc' };
const toks = (n) => { let x = n.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim(); x = ALIAS[x] || x;
  return x.replace(/\b(fc|cf|afc|ac|as|ss|sc|ssc|us|rc|cd|ud|real|club|calcio|de|the|1)\b/g, ' ').split(/\s+/).filter((t) => t.length >= 3); };
/** True when two team names probably mean the same club ("Man City" / "Manchester City", "Inter" / "Internazionale"). */
export function sameTeam(a, b) {
  const x = toks(a), y = toks(b);
  return x.some((t) => y.some((u) => t === u || (t.length >= 5 && u.length >= 5 && (t.startsWith(u) || u.startsWith(t)))));
}
/** Goals and yellow cards from an ESPN event -> [minute, 'h'|'a', 'g'|'y', player, extra] */
export function espnToEvents(ev) {
  const out = [];
  for (const d of ev.details || []) {
    const txt = (d.type?.text || '').toLowerCase(), side = String(d.team?.id) === ev.home.id ? 'h' : 'a';
    const m = String(d.clock?.displayValue || '').replace(/'/g, '').trim(), who = d.athletesInvolved?.[0]?.displayName || '';
    if (d.scoringPlay) out.push([m, side, 'g', who, d.penaltyKick ? 'pen.' : d.ownGoal ? 'o.g.' : '']);
    else if (/yellow/.test(txt)) out.push([m, side, 'y', who]);
  }
  return out.sort((p, q) => parseInt(p[0]) - parseInt(q[0]));
}
