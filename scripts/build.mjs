// Build: data/*.json + template/index.html  ->  dist/index.html (a single static page)
import fs from 'node:fs';
import path from 'node:path';
const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const rd = (p) => JSON.parse(fs.readFileSync(path.join(root, p), 'utf8'));
const MON = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
const label = (a) => a.dateLabel || (() => { const [y, m, d] = a.date.split('-').map(Number); return `${d} ${MON[m - 1]}`; })();
const COLOR = { 'Champions League':'var(--fb)','Formula 1':'var(--f1)','MotoGP':'var(--mg)','Tennis':'#65A30D','Analysis':'var(--an)','Transfers':'var(--blue)','Europa League':'var(--f1)','Conference League':'var(--an)' };
const SECCOLOR = { f1: 'var(--f1)', motogp: 'var(--mg)', tennis: '#65A30D', basketball: '#F97316' };
const GLOW = { stadium:'#10B981', car:'#FF5A1F', bike:'#A855F7', tennis:'#84CC16', court:'#F97316' };
const FOOT = ['seriea','premier','laliga','bundesliga','ligue1','ucl','uel','uecl','transfers'];
const rot = (l, k) => (l.length ? l.slice(k % l.length).concat(l.slice(0, k % l.length)) : l);

export function buildData(opts = {}) {
  const cfg = opts.config || (fs.existsSync(path.join(root, 'config/config.json')) ? rd('config/config.json') : {});
  const all = opts.articles || rd('data/articles.json');
  const tables = opts.tables || rd('data/tables.json');
  const live = opts.live || rd('data/live.json');
  const home = opts.home || rd('config/home.json');
  const fixtures = opts.fixtures || rd('data/fixtures.json');
  const sortedAll = [...all].sort((a, b) => b.date.localeCompare(a.date));
  const pinned = new Set(home.mode === 'pinned' ? [...home.hero, ...home.cards, ...home.trending] : []);
  const keep = new Set(sortedAll.slice(0, cfg.siteArticles || 120).map((a) => a.id)); // the page carries the newest N stories
  const articles = all.filter((a) => keep.has(a.id) || pinned.has(a.id));
  const byDate = [...articles].sort((a, b) => b.date.localeCompare(a.date));
  const byId = Object.fromEntries(articles.map((a) => [a.id, a]));
  const col = (a) => COLOR[a.category] || SECCOLOR[a.sections[0]] || 'var(--fb)';
  const ARTS = {}, TX = {}, XS = {};
  for (const a of articles) {
    const en = a.tr.en;
    ARTS[a.id] = { iso: a.date, cc: col(a), t: en.t, p: en.p, b: en.b, k: a.category, d: label(a), a: a.art, bg: a.bg, n: a.source.name, u: a.source.url || '' };
    for (const [lang, v] of Object.entries(a.tr)) if (lang !== 'en') (TX[lang] ||= {})[a.id] = v;
    if (a.extraSources?.length) XS[a.id] = a.extraSources.map((s) => [s.name, s.url || ''].filter((x, i) => i === 0 || x));
  }
  const SEC = { football: [], seriea: [], premier: [], laliga: [], bundesliga: [], ligue1: [], ucl: [], uel: [], uecl: [], transfers: [], f1: [], motogp: [], tennis: [], basketball: [], more: [] };
  for (const a of byDate) for (const s of a.sections) { (SEC[s] ||= []).push(a.id); if (FOOT.includes(s) && !SEC.football.includes(a.id)) SEC.football.push(a.id); }
  let hero, cards, trend;
  if (home.mode === 'pinned') ({ hero, cards, trending: trend } = home);
  else { // auto: newest stories; the three pools rotate with every update so the home page looks different each time
    const seed = cfg.rotate === false ? 0 : Math.floor(Date.parse((fixtures.asOf || '2026-01-01T00:00') + ':00Z') / 36e5);
    const used = new Set(), take = (n, pool) => { const out = []; for (const a of rot(pool.filter((x) => !used.has(x.id)), seed)) { out.push(a.id); used.add(a.id); if (out.length === n) break; } return out; };
    hero = take(3, byDate.slice(0, 6)); cards = take(4, byDate.slice(0, 16)); trend = take(5, byDate.slice(0, 30));
  }
  const SL = hero.map((id) => { const a = byId[id]; return { k: a.category, c: col(a), t: a.tr.en.t, p: a.tr.en.p, bg: a.bg, g: GLOW[a.art] || '#2B63FF', u: a.source.url || '', s: `${a.source.name} · ${label(a)}` }; });
  const C = cards.map((id) => { const a = byId[id]; return [a.category === 'Formula 1' ? 'F1' : a.category, col(a), a.tr.en.t, `${a.source.name} · ${label(a)}`, a.bg, '']; });
  const TR = trend.map((id) => [byId[id].tr.en.t, byId[id].bg, '']);
  const FX = { ...fixtures, tAsOf: tables.asOf };
  return { ARTS, TX, XS, SEC, LG: tables.tables, FX, MATCH: live.MATCH, KEYS: live.KEYS, SC: live.SC, SL, C, TR, HA: hero.map((i) => byId[i].art), CA: cards.map((i) => byId[i].art), TA: trend.map((i) => byId[i].art), SID: hero, CI: cards, TRI: trend };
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
