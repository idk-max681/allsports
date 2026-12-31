// Hourly updater: pulls data, refreshes tables and live scores, drafts new articles with Gemini.
// The workflow saves the result straight to the repository and the host rebuilds the site.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { getJSON, getText, parseRss, sleep, MOCK, writeArticle, validateArticleText, llmDelay, espnBoard, sameTeam, espnToEvents } from './lib.mjs';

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
const tabRows = (sec) => (tables.tables[sec] || '').split('|').filter(Boolean).map((x, i) => { const q = x.split(' '), l = +q.pop(), d = +q.pop(), w = +q.pop(); return { pos: i + 1, team: q.join(' '), played: w + d + l, won: w, drawn: d, lost: l, pts: 3 * w + d }; });
const ctx = (sec, name) => tabRows(sec).find((r) => r.team === name || sameTeam(r.team, name)) || undefined; // table line of a team (position, points...)
const weekKey = (d) => { const t = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate())); const n = t.getUTCDay() || 7; t.setUTCDate(t.getUTCDate() + 4 - n); const y0 = Date.UTC(t.getUTCFullYear(), 0, 1); return `${t.getUTCFullYear()}-W${String(Math.ceil(((t - y0) / 864e5 + 1) / 7)).padStart(2, '0')}`; };
const wk = weekKey(now);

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
      const f = { type: 'match', id: `fd-${x.id}`, competition: c.name, section: c.section, date: x.utcDate.slice(0, 10), home: nm(x.homeTeam), away: nm(x.awayTeam), homeGoals: hg, awayGoals: ag, halfTime: x.score?.halfTime, homeTable: ctx(c.section, nm(x.homeTeam)), awayTable: ctx(c.section, nm(x.awayTeam)) };
      finished.push(f); if (!have.has(f.id)) candidates.push({ facts: f, score: 300 + hg + ag });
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
    if (r && !have.has(`f1-${r.season}-${r.round}`)) candidates.push({ score: 250, facts: { type: 'f1', id: `f1-${r.season}-${r.round}`, season: r.season, round: r.round, raceName: r.raceName, circuit: r.Circuit?.circuitName, date: r.date,
      results: r.Results.slice(0, 10).map((x) => ({ position: x.position, driver: `${x.Driver.givenName} ${x.Driver.familyName}`, team: x.Constructor.name, time: x.Time?.time || x.status })) } });
  } catch (e) { log.push(`WARNING F1: ${e.message}`); }
}

// ---- results + fixtures shown on the home panel, the league pages and the Results / Fixtures pages
const side = (t, x) => (t?.id === x.homeTeam?.id ? 'h' : 'a');
const minute = (g) => (g.injuryTime ? `${g.minute}+${g.injuryTime}` : g.minute);
let lookups = 0, fdGoals = 0;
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
const compName = (sec) => comps.find((c) => c.section === sec)?.name || sec;
if (cfg.espn?.enabled) { // 1st choice for goals/cards: ESPN's public scoreboard (unofficial; see README)
  let matched = 0, tried = 0;
  for (const [sec, slug] of Object.entries(cfg.espn.football || {})) {
    const need = (fxNew[sec]?.todo || []).filter(([r]) => !r[5]); if (!need.length) continue;
    const dates = [...new Set(need.map(([r]) => r[0].slice(0, 10)))].sort().reverse().slice(0, 4), events = [];
    for (const d of dates) { try { events.push(...await espnBoard(`soccer/${slug}`, d.replaceAll('-', ''))); } catch (e) { log.push(`WARNING ESPN ${slug} ${d}: ${e.message}`); } }
    for (const [r, , key] of need) {
      tried++;
      const ev = events.find((e) => e.done && Math.abs(Date.parse(e.date) - Date.parse(r[0] + ':00Z')) < 30 * 36e5 && sameTeam(e.home.name, r[1]) && sameTeam(e.away.name, r[4]));
      const evs = ev ? espnToEvents(ev) : []; if (!evs.length) continue;
      live.MATCH[key] = { h: r[1], a: r[4], s: [r[2], r[3]], c: [color(r[1]), color(r[4])], d: `${compName(sec)} · ${r[0].slice(0, 10)}`, st: null, ev: evs, src: 'ESPN' };
      r[5] = key; matched++;
    }
  }
  log.push(`EVENTS espn: goals/cards found for ${matched} of ${tried} matches`);
}
// Goals and cards: best effort, newest matches first. The free football-data.org plan may not include them;
// in that case the match dialog simply says that the details are not available.
if (cfg.fetchEvents) {
  const todo = Object.values(fxNew).flatMap((b) => b.todo || []).sort((p, q) => (p[0][0] < q[0][0] ? 1 : -1));
  for (const [r, x, key] of todo) {
    if (r[5]) continue;
    if (lookups >= (cfg.maxEventLookups ?? 6)) break;
    lookups++;
    try {
      const d = await getJSON(`${FD}/matches/${x.id}`, { headers: fdHeaders, fixture: `fd-match-${x.id}` });
      if (!MOCK) await sleep(cfg.footballDataDelayMs);
      const ev = [];
      for (const g of d.goals || []) ev.push([minute(g), side(g.team, x), 'g', g.scorer?.name || '', g.assist?.name || (g.type === 'PENALTY' ? 'pen.' : g.type === 'OWN' ? 'o.g.' : '')]);
      for (const bk of d.bookings || []) if (/YELLOW/.test(bk.card || '')) ev.push([minute(bk), side(bk.team, x), 'y', bk.player?.name || '']);
      if (!ev.length) continue;
      fdGoals++;
      ev.sort((p, q) => parseInt(p[0]) - parseInt(q[0]));
      live.MATCH[key] = { h: nm(x.homeTeam), a: nm(x.awayTeam), s: [r[2], r[3]], c: [color(nm(x.homeTeam)), color(nm(x.awayTeam))], d: `${x.competition?.name || ''} · ${r[0].slice(0, 10)}`.replace(/^ · /, ''), st: null, ev, src: 'football-data.org' };
      r[5] = key;
    } catch (e) { log.push(`WARNING events ${x.id}: ${e.message}`); if (/^(401|403|429)/.test(e.message)) break; }
  }
}
if (cfg.fetchEvents && lookups) log.push(`EVENTS football-data: goals/cards found for ${fdGoals} of ${lookups} lookups${fdGoals ? '' : ' (the free plan may not include them)'}`);
for (const [sec, box] of Object.entries(fxNew)) {
  if (!box.results.length && !box.fixtures.length) continue;
  fx.comps[sec] = { results: box.results.sort((p, q) => (p[0] < q[0] ? 1 : -1)), fixtures: box.fixtures.sort((p, q) => (p[0] < q[0] ? -1 : 1)) };
}
if (Object.keys(fxNew).length) { fx.asOf = now.toISOString().slice(0, 16); fx.source = 'football-data.org'; log.push(`results and fixtures updated (${Object.keys(fxNew).join(', ')})`); }

// ---- more content: league round-ups, previews of the coming matches, extra sports
const topTable = (sec, n) => (tables.tables[sec] || '').split('|').filter(Boolean).slice(0, n).map((x, i) => { const q = x.split(' '); q.pop(); const d = +q.pop(), w = +q.pop(); return { pos: i + 1, team: q.join(' '), pts: 3 * w + d }; });
const to3 = iso(new Date(+now + 3 * 864e5));
for (const [sec, box] of Object.entries(fxNew)) {
  const recent = box.results.filter((r) => MOCK || r[0].slice(0, 10) >= from).sort((p, q) => (p[0] < q[0] ? 1 : -1));
  if (cfg.roundups !== false && recent.length >= 2) {
    const md = recent[0][0].slice(0, 10);
    candidates.push({ score: 400, sig: recent.length, upsert: true, meta: { section: sec, category: compName(sec) }, facts: { type: 'roundup', id: `ru-${sec}-${md}`, competition: compName(sec), section: sec, date: md, count: recent.length,
      results: recent.slice(0, 10).map((r) => ({ date: r[0].slice(0, 10), home: r[1], homeGoals: r[2], awayGoals: r[3], away: r[4] })), standings: topTable(sec, 5) } });
  }
  const soon = [...box.fixtures].sort((p, q) => (p[0] < q[0] ? -1 : 1)).filter((f) => MOCK || f[0].slice(0, 10) <= to3).slice(0, 8);
  if (cfg.previews !== false && soon.length >= 2) {
    candidates.push({ score: 200, meta: { section: sec, category: compName(sec) }, facts: { type: 'preview', id: `pv-${sec}-${soon[0][0].slice(0, 10)}`, competition: compName(sec), section: sec, date: to,
      fixtures: soon.map((f) => ({ date: f[0].slice(0, 10), home: f[1], away: f[2], homePos: ctx(sec, f[1])?.pos, awayPos: ctx(sec, f[2])?.pos })), standings: topTable(sec, 3) } });
  }
}
// ---- weekly analysis written from our own numbers: title race, relegation fight, top scorers (once per league and week)
if (cfg.analysis !== false) {
  for (const c of comps.filter((x) => x.table)) {
    const rows = tabRows(c.section); if (rows.length < 6) continue;
    const lines = (list) => list.map((r) => `${r.pos}. ${r.team} ${r.pts} points from ${r.played} games (${r.won} wins, ${r.drawn} draws, ${r.lost} defeats)`);
    const top = rows.slice(0, 6).map((r) => ({ ...r, gapToLeader: rows[0].pts - r.pts })), bottom = rows.slice(-5);
    const recentOf = (team) => (fxNew[c.section]?.results || []).filter((r) => r[1] === team || r[4] === team).slice(0, 3).map((r) => `${r[1]} ${r[2]}-${r[3]} ${r[4]}`);
    candidates.push({ score: 80, meta: { section: c.section, category: c.name }, facts: { type: 'analysis', kind: 'title race', id: `race-${c.section}-${wk}`, competition: c.name, section: c.section, date: to, lines: lines(top.slice(0, 5)).map((l, i) => `${l}, ${top[i].gapToLeader} behind the leader`), standings: top, recentResultsOfTheTopTwo: [...recentOf(top[0].team), ...recentOf(top[1].team)] } });
    candidates.push({ score: 70, meta: { section: c.section, category: c.name }, facts: { type: 'analysis', kind: 'relegation fight', id: `drop-${c.section}-${wk}`, competition: c.name, section: c.section, date: to, lines: lines(bottom), standings: bottom, pointsBetweenLastAndFifthFromBottom: bottom[4].pts - bottom[0].pts } });
    if (!have.has(`top-${c.section}-${wk}`)) {
      try {
        const sc = await getJSON(`${FD}/competitions/${c.code}/scorers?limit=10`, { headers: fdHeaders, fixture: `fd-scorers-${c.code}` });
        if (!MOCK) await sleep(cfg.footballDataDelayMs);
        const list = (sc.scorers || []).slice(0, 8).map((s, i) => ({ pos: i + 1, player: s.player?.name, team: s.team?.shortName || s.team?.name, goals: s.goals, assists: s.assists ?? undefined, penalties: s.penalties ?? undefined, games: s.playedMatches }));
        if (list.length >= 3) candidates.push({ score: 90, meta: { section: c.section, category: c.name }, facts: { type: 'analysis', kind: 'top scorers', id: `top-${c.section}-${wk}`, competition: c.name, section: c.section, date: to, lines: list.map((s) => `${s.pos}. ${s.player} (${s.team}) ${s.goals} goals${s.assists != null ? `, ${s.assists} assists` : ''} in ${s.games} games`), scorers: list } });
      } catch (e) { log.push(`WARNING scorers ${c.name}: ${e.message}`); }
    }
  }
}
for (const x of cfg.espn?.enabled ? cfg.espn.extraSports || [] : []) { // other sports from ESPN's public scoreboard (unofficial)
  try {
    const evs = new Map();
    for (const d of [to, iso(new Date(now - 864e5))]) for (const e of await espnBoard(x.path, d.replaceAll('-', ''))) evs.set(e.id, e);
    const done = [...evs.values()].filter((e) => e.done && Number.isFinite(e.home.score) && Number.isFinite(e.away.score)).sort((p, q) => (q.date < p.date ? -1 : 1));
    if (done.length >= 2) {
      const md = done[0].date.slice(0, 10);
      candidates.push({ score: 350, sig: done.length, upsert: true, meta: { section: x.section, category: x.name, art: x.art, bg: x.bg, source: { name: 'ESPN', url: 'https://www.espn.com' } },
        facts: { type: 'roundup', id: `ru-${x.section}-${md}`, competition: x.name, section: x.section, date: md, count: done.length, results: done.slice(0, 10).map((e) => ({ date: e.date.slice(0, 10), home: e.home.name, homeGoals: e.home.score, awayGoals: e.away.score, away: e.away.name })) } });
    }
  } catch (e) { log.push(`WARNING ${x.name}: ${e.message}`); }
}

// ---- short briefs from public news feeds (tennis, MotoGP, F1, NBA, football): the AI rewrites them and links the source
const toIso = (d) => { const t = Date.parse(d); return Number.isFinite(t) ? new Date(t).toISOString() : ''; };
for (const fd of cfg.feeds || []) {
  try {
    const items = parseRss(await getText(fd.url, { fixture: `rss-${fd.id}` })), re = fd.filter ? new RegExp(fd.filter, 'i') : null;
    const usable = items.filter((i) => i.title && i.link && (!re || re.test(`${i.title} ${i.description}`)));
    let n = 0;
    for (const it of usable) {
      const when = toIso(it.date);
      if (!MOCK && when && Date.now() - Date.parse(when) > (cfg.briefMaxAgeHours || 48) * 36e5) continue;
      const id = 'rss-' + crypto.createHash('sha1').update(it.link).digest('hex').slice(0, 10);
      if (have.has(id)) continue;
      candidates.push({ score: 100 - n, meta: { section: fd.section, category: fd.category, art: fd.art, bg: fd.bg, source: { name: fd.name, url: it.link } },
        facts: { type: 'brief', id, sport: fd.category, headline: it.title, summary: it.description.slice(0, 500), source: fd.name, date: (when || now.toISOString()).slice(0, 10) } });
      if (++n >= (fd.perRun || 2)) break;
    }
    log.push(`feed ${fd.id}: ${items.length} items${re ? `, ${usable.length} match the filter` : ''}, ${n} new`);
  } catch (e) { log.push(`WARNING feed ${fd.id}: ${e.message}`); }
}

// ---- write the articles (most interesting first, limited per run to stay inside the free quota)
let added = 0, attempts = 0;
const quota = { roundup: 7, preview: 3, match: 3, brief: 8, analysis: 3, f1: 1, ...cfg.perRunByType }, usedBy = {}; // so that one kind of article cannot take all the places of a run
for (const c of candidates.sort((p, q) => q.score - p.score)) {
  const f = c.facts, ex = articles.find((a) => a.id === f.id), m = c.meta || {}, f1 = f.type === 'f1';
  if (ex && (!c.upsert || ex.sig === c.sig)) continue;          // already written (round-ups are rewritten only when more results arrive)
  if ((usedBy[f.type] || 0) >= (quota[f.type] ?? 99)) continue;
  if (added >= cfg.maxArticlesPerRun || attempts >= cfg.maxArticlesPerRun * 2) break; // never hammer the API
  attempts++;
  try {
    const tr = await writeArticle(f, cfg.languages, cfg);
    const errs = validateArticleText(tr, f);
    if (errs.length) { log.push(`REJECTED ${f.id}: ${errs.join('; ')}`); continue; }
    const rec = { id: f.id, sections: [m.section || (f1 ? 'f1' : f.section)], category: m.category || (f1 ? 'Formula 1' : f.competition), date: f.date, art: m.art || (f1 ? 'car' : 'stadium'), bg: m.bg || (f1 ? '#7A2A0B' : '#0F5B3E'), ai: true,
      source: m.source || (f1 ? { name: 'Jolpica F1 API', url: 'https://api.jolpi.ca' } : { name: 'football-data.org', url: 'https://www.football-data.org' }), extraSources: [], generated: new Date().toISOString(), sig: c.sig, tr };
    if (ex) Object.assign(ex, rec); else articles.push(rec);
    log.push(`${ex ? 'UPDATED' : 'DRAFT'} ${f.id}`); added++; usedBy[f.type] = (usedBy[f.type] || 0) + 1;
    if (!MOCK) await sleep(llmDelay(cfg)); // stay under the requests-per-minute limit of the plan in use
  } catch (e) {
    log.push(`WARNING ${f.id}: ${e.message}`);
    if ([401, 403, 404, 429].includes(e.status)) { log.push(`STOP: ${e.status === 429 ? 'free quota reached, try again later' : 'check GEMINI_API_KEY and "geminiModel" in config/config.json'}`); break; }
  }
}
const keepN = cfg.keepArticles || 600; // older generated articles are dropped from the data file (hand-written ones are kept)
if (articles.length > keepN) { const old = articles.filter((a) => a.generated).sort((p, q) => q.date.localeCompare(p.date)).slice(keepN).map((a) => a.id); for (const id of old) articles.splice(articles.findIndex((a) => a.id === id), 1); log.push(`pruned ${old.length} old articles`); }
wr('articles.json', articles); wr('tables.json', tables); wr('live.json', live); wr('fixtures.json', fx);
console.log(log.join('\n') || 'nothing to do');
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, '### Update\n' + log.map((l) => `- ${l}`).join('\n') + '\n');
