// Hourly updater: pulls data, refreshes tables and live scores, drafts new articles with Gemini.
// Nothing is published here: the workflow opens a pull request and a person merges it.
import fs from 'node:fs';
import path from 'node:path';
import { getJSON, sleep, MOCK, writeArticle, validateArticleText } from './lib.mjs';

const DIR = process.env.DATA_DIR || 'data';
const cfg = JSON.parse(fs.readFileSync(process.env.CONFIG || 'config/config.json', 'utf8'));
if (cfg.paused) { console.log('Updates are paused ("paused": true in config/config.json).'); process.exit(0); }
const only = (process.argv.find((a) => a.startsWith('--only=')) || '').slice(7).split(',').filter(Boolean);
const comps = cfg.competitions.filter((c) => !only.length || only.includes(c.code));
const rd = (f) => JSON.parse(fs.readFileSync(path.join(DIR, f), 'utf8'));
const wr = (f, o) => fs.writeFileSync(path.join(DIR, f), JSON.stringify(o, null, 1) + '\n');
const articles = rd('articles.json'), tables = rd('tables.json'), live = rd('live.json');
const have = new Set(articles.map((a) => a.id));
const iso = (d) => d.toISOString().slice(0, 10);
const now = new Date(), from = iso(new Date(now - 2 * 864e5)), from8 = iso(new Date(now - 8 * 864e5)), to = iso(now), to10 = iso(new Date(+now + 10 * 864e5));
const fx = rd('fixtures.json'), fxNew = {}; // per competition: results of the last 8 days and fixtures of the next 10
const nm = (t) => t.shortName || t.name, utc = (d) => d.slice(0, 16);
const FD = 'https://api.football-data.org/v4';
const fdHeaders = { 'X-Auth-Token': process.env.FOOTBALL_DATA_KEY || '' };
const log = [];
const hue = (s) => [...s].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 7);
const color = (s) => `hsl(${hue(s)} 55% 38%)`;

const candidates = [], finished = [];
for (const c of comps) {
  try {
    const st = await getJSON(`${FD}/competitions/${c.code}/standings`, { headers: fdHeaders, fixture: `fd-standings-${c.code}` });
    const table = st.standings?.find((s) => s.type === 'TOTAL')?.table;
    if (c.table && table?.length) {
      const rows = table.map((r) => `${r.team.shortName || r.team.name} ${r.won} ${r.draw} ${r.lost}`).join('|');
      if (tables.tables[c.section] !== rows) { tables.tables[c.section] = rows; tables.asOf = to; log.push(`table updated: ${c.name}`); }
    }
    if (!MOCK) await sleep(cfg.footballDataDelayMs);
    const m = await getJSON(`${FD}/competitions/${c.code}/matches?status=FINISHED&dateFrom=${from8}&dateTo=${to}`, { headers: fdHeaders, fixture: `fd-matches-${c.code}` });
    const box = (fxNew[c.section] = { results: [], fixtures: [] });
    for (const x of m.matches || []) {
      const hg = x.score?.fullTime?.home, ag = x.score?.fullTime?.away;
      if (hg == null || ag == null) continue;
      box.results.push([utc(x.utcDate), nm(x.homeTeam), hg, ag, nm(x.awayTeam)]); (box.src ||= []).push(x);
      if (!MOCK && x.utcDate.slice(0, 10) < from) continue; // only the last 2 days become article candidates (the test data has fixed dates)
      const f = { type: 'match', id: `fd-${x.id}`, competition: c.name, section: c.section, date: x.utcDate.slice(0, 10), home: nm(x.homeTeam), away: nm(x.awayTeam), homeGoals: hg, awayGoals: ag, halfTime: x.score?.halfTime };
      finished.push(f); if (!have.has(f.id)) candidates.push({ facts: f, score: hg + ag });
    }
    if (!MOCK) await sleep(cfg.footballDataDelayMs);
    const u = await getJSON(`${FD}/competitions/${c.code}/matches?status=SCHEDULED,TIMED&dateFrom=${to}&dateTo=${to10}`, { headers: fdHeaders, fixture: `fd-fixtures-${c.code}` });
    for (const x of u.matches || []) box.fixtures.push([utc(x.utcDate), nm(x.homeTeam), nm(x.awayTeam)]);
    if (!MOCK) await sleep(cfg.footballDataDelayMs);
  } catch (e) { log.push(`WARNING ${c.name}: ${e.message}`); }
}
if (cfg.f1 && !only.length) {
  try {
    const j = await getJSON('https://api.jolpi.ca/ergast/f1/current/last/results.json', { fixture: 'f1-last' });
    const r = j.MRData?.RaceTable?.Races?.[0];
    if (r && !have.has(`f1-${r.season}-${r.round}`)) candidates.push({ score: 100, facts: { type: 'f1', id: `f1-${r.season}-${r.round}`, season: r.season, round: r.round, raceName: r.raceName, circuit: r.Circuit?.circuitName, date: r.date,
      results: r.Results.slice(0, 10).map((x) => ({ position: x.position, driver: `${x.Driver.givenName} ${x.Driver.familyName}`, team: x.Constructor.name, time: x.Time?.time || x.status })) } });
  } catch (e) { log.push(`WARNING F1: ${e.message}`); }
}

// ---- results + fixtures shown on the home panel, the league pages and the Results / Fixtures pages
const side = (t, x) => (t?.id === x.homeTeam?.id ? 'h' : 'a');
const minute = (g) => (g.injuryTime ? `${g.minute}+${g.injuryTime}` : g.minute);
let lookups = 0;
for (const [sec, box] of Object.entries(fxNew)) { // keep the old data of a competition whose request failed
  if (!box.results.length && !box.fixtures.length) continue;
  const old = new Map((fx.comps[sec]?.results || []).filter((r) => r[5]).map((r) => [`${r[0]}|${r[1]}|${r[4]}`, r[5]]));
  box.results.forEach((r, i) => {
    const x = box.src[i], key = `fd-${x.id}`;
    if (live.MATCH[key]) { r[5] = key; return; }                 // details already saved
    const kept = old.get(`${r[0]}|${r[1]}|${r[4]}`); if (kept) { r[5] = kept; return; } // e.g. hand-added details
    box.todo = (box.todo || []).concat([[r, x, key]]);
  });
}
// Goals and cards: best effort, newest matches first. The free football-data.org plan may not include them;
// in that case the match dialog simply says that the details are not available.
if (cfg.fetchEvents) {
  const todo = Object.values(fxNew).flatMap((b) => b.todo || []).sort((p, q) => (p[0][0] < q[0][0] ? 1 : -1));
  for (const [r, x, key] of todo) {
    if (lookups >= (cfg.maxEventLookups ?? 6)) break;
    lookups++;
    try {
      const d = await getJSON(`${FD}/matches/${x.id}`, { headers: fdHeaders, fixture: `fd-match-${x.id}` });
      if (!MOCK) await sleep(cfg.footballDataDelayMs);
      const ev = [];
      for (const g of d.goals || []) ev.push([minute(g), side(g.team, x), 'g', g.scorer?.name || '', g.assist?.name || (g.type === 'PENALTY' ? 'pen.' : g.type === 'OWN' ? 'o.g.' : '')]);
      for (const bk of d.bookings || []) if (/YELLOW/.test(bk.card || '')) ev.push([minute(bk), side(bk.team, x), 'y', bk.player?.name || '']);
      if (!ev.length) continue;
      ev.sort((p, q) => parseInt(p[0]) - parseInt(q[0]));
      live.MATCH[key] = { h: nm(x.homeTeam), a: nm(x.awayTeam), s: [r[2], r[3]], c: [color(nm(x.homeTeam)), color(nm(x.awayTeam))], d: `${x.competition?.name || ''} · ${r[0].slice(0, 10)}`.replace(/^ · /, ''), st: null, ev, src: 'football-data.org' };
      r[5] = key;
    } catch (e) { log.push(`WARNING events ${x.id}: ${e.message}`); if (/^(401|403|429)/.test(e.message)) break; }
  }
}
for (const [sec, box] of Object.entries(fxNew)) {
  if (!box.results.length && !box.fixtures.length) continue;
  fx.comps[sec] = { results: box.results.sort((p, q) => (p[0] < q[0] ? 1 : -1)), fixtures: box.fixtures.sort((p, q) => (p[0] < q[0] ? -1 : 1)) };
}
if (Object.keys(fxNew).length) { fx.asOf = now.toISOString().slice(0, 16); fx.source = 'football-data.org'; log.push(`results and fixtures updated (${Object.keys(fxNew).join(', ')})`); }

// ---- draft new articles (most interesting first, limited per run to stay inside the free quota)
let added = 0, attempts = 0;
for (const c of candidates.sort((a, b) => b.score - a.score)) {
  if (added >= cfg.maxArticlesPerRun || attempts >= cfg.maxArticlesPerRun * 2) break; // never hammer the API
  attempts++;
  const f = c.facts;
  try {
    const tr = await writeArticle(f, cfg.languages, cfg);
    const errs = validateArticleText(tr, f);
    if (errs.length) { log.push(`REJECTED ${f.id}: ${errs.join('; ')}`); continue; }
    const f1 = f.type === 'f1';
    articles.push({ id: f.id, sections: [f1 ? 'f1' : f.section], category: f1 ? 'Formula 1' : f.competition, date: f.date, art: f1 ? 'car' : 'stadium', bg: f1 ? '#7A2A0B' : '#0F5B3E', ai: true,
      source: f1 ? { name: 'Jolpica F1 API', url: 'https://api.jolpi.ca' } : { name: 'football-data.org', url: 'https://www.football-data.org' }, extraSources: [], generated: new Date().toISOString(), tr });
    log.push(`DRAFT ${f.id}`); added++;
    if (!MOCK) await sleep(6000); // stay under free-tier requests per minute
  } catch (e) {
    log.push(`WARNING ${f.id}: ${e.message}`);
    if ([401, 403, 404, 429].includes(e.status)) { log.push(`STOP: ${e.status === 429 ? 'free quota reached, try again later' : 'check GEMINI_API_KEY and "geminiModel" in config/config.json'}`); break; }
  }
}
wr('articles.json', articles); wr('tables.json', tables); wr('live.json', live); wr('fixtures.json', fx);
console.log(log.join('\n') || 'nothing to do');
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, '### Update\n' + log.map((l) => `- ${l}`).join('\n') + '\n');
