// Build: data/*.json + template/index.html  ->  dist/index.html (a single static page)
import fs from 'node:fs';
import path from 'node:path';
const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const rd = (p) => JSON.parse(fs.readFileSync(path.join(root, p), 'utf8'));
const MON = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
const label = (a) => a.dateLabel || (() => { const [y, m, d] = a.date.split('-').map(Number); return `${d} ${MON[m - 1]}`; })();
const COLOR = { 'Champions League':'var(--fb)','Formula 1':'var(--f1)','MotoGP':'var(--mg)','Tennis':'#65A30D','Analysis':'var(--an)','Transfers':'var(--blue)','Europa League':'var(--f1)','Conference League':'var(--an)' };
const GLOW = { stadium:'#10B981', car:'#FF5A1F', bike:'#A855F7', tennis:'#84CC16' };
const FOOT = ['seriea','premier','laliga','bundesliga','ligue1','ucl','uel','uecl','transfers'];

export function buildData(opts = {}) {
  const articles = opts.articles || rd('data/articles.json');
  const tables = opts.tables || rd('data/tables.json');
  const live = opts.live || rd('data/live.json');
  const home = opts.home || rd('config/home.json');
  const fixtures = opts.fixtures || rd('data/fixtures.json');
  const byDate = [...articles].sort((a, b) => b.date.localeCompare(a.date));
  const byId = Object.fromEntries(articles.map((a) => [a.id, a]));
  const ARTS = {}, TX = {}, XS = {};
  for (const a of articles) {
    const en = a.tr.en;
    ARTS[a.id] = { iso: a.date, t: en.t, p: en.p, b: en.b, k: a.category, d: label(a), a: a.art, bg: a.bg, n: a.source.name, u: a.source.url || '' };
    for (const [lang, v] of Object.entries(a.tr)) if (lang !== 'en') (TX[lang] ||= {})[a.id] = v;
    if (a.extraSources?.length) XS[a.id] = a.extraSources.map((s) => [s.name, s.url || ''].filter((x, i) => i === 0 || x));
  }
  const SEC = { football: [], seriea: [], premier: [], laliga: [], bundesliga: [], ligue1: [], ucl: [], uel: [], uecl: [], transfers: [], f1: [], motogp: [], tennis: [], basketball: [], more: [] };
  for (const a of byDate) for (const s of a.sections) { (SEC[s] ||= []).push(a.id); if (FOOT.includes(s) && !SEC.football.includes(a.id)) SEC.football.push(a.id); }
  let hero, cards, trend;
  if (home.mode === 'pinned') ({ hero, cards, trending: trend } = home);
  else { // auto: newest stories, trying to vary the sport
    const used = new Set(), pick = (n, distinct) => { const out = [], seen = new Set(); for (const a of byDate) { if (used.has(a.id)) continue; const g = a.sections[0] || a.category; if (distinct && seen.has(g)) continue; out.push(a.id); seen.add(g); used.add(a.id); if (out.length === n) break; } return out; };
    hero = pick(3, true); cards = pick(4, true); trend = pick(5, false);
  }
  const col = (a) => COLOR[a.category] || 'var(--fb)';
  const SL = hero.map((id) => { const a = byId[id]; return { k: a.category, c: col(a), t: a.tr.en.t, p: a.tr.en.p, bg: a.bg, g: GLOW[a.art] || '#2B63FF', u: a.source.url || '', s: `${a.source.name} · ${label(a)}` }; });
  const C = cards.map((id) => { const a = byId[id]; return [a.category === 'Formula 1' ? 'F1' : a.category, col(a), a.tr.en.t, `${a.source.name} · ${label(a)}`, a.bg, '']; });
  const TR = trend.map((id) => { const a = byId[id]; return [a.tr.en.t, a.bg, '']; });
  const LG = tables.tables;
  const FX = { ...fixtures, tAsOf: tables.asOf };
  return { ARTS, TX, XS, SEC, LG, FX, MATCH: live.MATCH, KEYS: live.KEYS, SC: live.SC, SL, C, TR, HA: hero.map((i) => byId[i].art), CA: cards.map((i) => byId[i].art), TA: trend.map((i) => byId[i].art), SID: hero, CI: cards, TRI: trend };
}
export function build(opts = {}) {
  const tpl = fs.readFileSync(path.join(root, 'template/index.html'), 'utf8');
  const D = buildData(opts);
  const html = tpl.replace('/*@DATA@*/', () => 'var __D=' + JSON.stringify(D).replace(/</g, '\\u003c') + ';');
  const out = opts.out || path.join(root, 'dist');
  fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(path.join(out, 'index.html'), html);
  fs.writeFileSync(path.join(out, '.nojekyll'), '');
  return { out, articles: Object.keys(D.ARTS).length };
}
if (import.meta.url === 'file://' + process.argv[1]) console.log('built', build());
