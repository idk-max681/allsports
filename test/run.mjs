// Offline end-to-end test: mock data + mock writer -> update -> validate -> build.  Run: npm test
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { build } from '../scripts/build.mjs';

// The tests start from a fixed snapshot (test/baseline), never from the live data/ folder, so they do not break when real runs add articles.
const copy = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'allsports-')); for (const f of fs.readdirSync('test/baseline')) fs.copyFileSync(path.join('test/baseline', f), path.join(d, f)); return d; };
const cfgFile = (over) => { const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'cfg-')), 'config.json'); fs.writeFileSync(f, JSON.stringify({ ...JSON.parse(fs.readFileSync('config/config.json', 'utf8')), ...over })); return f; };
const NOANA = cfgFile({ analysis: false });  // the main sequence below is about match reports, round-ups, previews and briefs
const run = (dir, env = {}, args = [], config = NOANA) => spawnSync('node', ['scripts/update.mjs', '--mock', ...args], { env: { ...process.env, DATA_DIR: dir, CONFIG: config, GITHUB_STEP_SUMMARY: '', ...env }, encoding: 'utf8' });
const rd = (d, f) => JSON.parse(fs.readFileSync(path.join(d, f), 'utf8'));
let n = 0; const ok = (m) => console.log(`PASS ${++n} ${m}`);

// 1) normal run
const d1 = copy(), before = rd(d1, 'articles.json').length;
const r1 = run(d1); console.log(r1.stdout.trim().split('\n').map((l) => '   ' + l).join('\n'));
assert.equal(r1.status, 0, r1.stderr);
const a1 = rd(d1, 'articles.json');
assert.equal(a1.length, before + 11); ok('11 new articles (3 match reports, 2 round-ups, 1 preview, 1 Grand Prix, 4 feed briefs)');
const fresh = a1.slice(before);
assert.ok(fresh.every((a) => a.ai && a.tr.en.t && a.tr.it.t && a.tr.it.b.length >= 1 && a.sections.length === 1)); ok('each draft has English + Italian text, AI flag and a section');
assert.ok(rd(d1, 'tables.json').tables.seriea.startsWith('Lazio 12 3 0|Roma 10 3 2')); ok('Serie A table refreshed from the data feed');
const live = rd(d1, 'live.json'); const fx = rd(d1, 'fixtures.json');
assert.equal(fx.source, 'football-data.org'); assert.equal(fx.comps.seriea.results.length, 2); assert.equal(fx.comps.seriea.fixtures.length, 2); assert.equal(fx.comps.ucl.results.length, 1);
assert.deepEqual(fx.comps.seriea.fixtures[0].slice(1), ['Juventus', 'Fiorentina']); assert.equal(fx.comps.laliga.results.length > 0, true); ok('results and fixtures refreshed (Serie A: 2 results + 2 fixtures sorted by time; other competitions keep their old data)');
const lz = fx.comps.seriea.results.find((r) => r[1] === 'Lazio');
assert.equal(lz[5], 'fd-900001'); const m1 = live.MATCH['fd-900001'];
assert.equal(m1.ev.length, 5); assert.deepEqual(m1.ev[0].slice(0, 4), [12, 'h', 'g', 'Test Scorer One']); const pk = m1.ev.find((e) => e[0] === '45+2'); assert.deepEqual(pk.slice(0, 3), ['45+2', 'h', 'g']); assert.equal(pk[4], 'pen.'); assert.deepEqual(m1.ev.map((e) => parseInt(e[0])), [12, 30, 45, 60, 88]); assert.equal(m1.ev.find((e) => e[2] === 'y')[1], 'a');
ok('goals and cards are fetched for new matches and attached to the result row (home/away side, penalty, yellow card)');
const d3 = copy(); { const f3 = rd(d3, 'fixtures.json'); f3.comps.seriea.results.unshift(['2026-12-12T17:00', 'Lazio', 3, 1, 'Napoli', 'hand-key']); fs.writeFileSync(path.join(d3, 'fixtures.json'), JSON.stringify(f3)); }
run(d3); assert.equal(rd(d3, 'fixtures.json').comps.seriea.results.find((r) => r[1] === 'Lazio')[5], 'hand-key');
ok('details already attached to a match (e.g. added by hand) survive the hourly refresh');
const m2 = live.MATCH['fd-900002']; assert.equal(m2.src, 'ESPN'); assert.deepEqual(m2.ev.map((e) => e.slice(0, 4)), [['31', 'a', 'g', 'Espn Scorer A'], ['55', 'h', 'y', 'Espn Booked'], ['90+3', 'h', 'g', 'Espn Scorer B']]); assert.equal(m2.ev[2][4], 'pen.');
ok('goals and cards also come from the ESPN scoreboard (team names "AC Milan"/"Genoa" matched to "Milan"/"Genoa")');
const nba = a1.find((a) => a.id.startsWith('ru-basketball')); assert.deepEqual([nba.category, nba.sections[0], nba.art, nba.source.name], ['NBA', 'basketball', 'court', 'ESPN']);
assert.ok(!/Jazz/.test(JSON.stringify(nba.tr)), 'games still in progress are not reported'); ok('NBA round-up created from completed games only');
const briefs = a1.filter((a) => a.id.startsWith('rss-'));
assert.equal(briefs.filter((a) => a.sections[0] === 'tennis').length, 3); assert.equal(briefs.filter((a) => a.sections[0] === 'motogp').length, 1);
assert.ok(briefs.every((a) => /^https:\/\/example\.com\//.test(a.source.url) && a.source.name === 'BBC Sport' && a.tr.en.b.length === 1 && a.tr.it.b.length === 1));
assert.deepEqual(briefs.find((a) => a.sections[0] === 'motogp').tr.en.t.slice(0, 7), 'MotoGP:'); assert.ok(!briefs.some((a) => /Rally/.test(JSON.stringify(a.tr))));
ok('feed briefs: 3 tennis (per-feed limit of 3 per run), 1 MotoGP (the rally story is filtered out), each linking its source');
const ru = a1.find((a) => a.id === 'ru-seriea-2026-12-12'); assert.equal(ru.tr.en.b.length, 3); assert.ok(a1.some((a) => a.id.startsWith('pv-seriea')));
ok('league round-up (3 paragraphs) and preview of the coming matches are written');
const r1a = run(d1); assert.equal(rd(d1, 'articles.json').length, before + 12); assert.equal((r1a.stdout.match(/DRAFT/g) || []).length, 1); assert.match(r1a.stdout, /DRAFT rss-/);
ok('the next run picks up only the tennis story that exceeded the per-feed limit');
const r1b = run(d1); assert.equal(rd(d1, 'articles.json').length, before + 12); assert.doesNotMatch(r1b.stdout, /DRAFT|UPDATED/); ok('the run after that adds nothing (no duplicates, round-ups not rewritten)');
{ const arts = rd(d1, 'articles.json'); arts.find((a) => a.id === 'ru-seriea-2026-12-12').sig = 1; fs.writeFileSync(path.join(d1, 'articles.json'), JSON.stringify(arts));
  const r1c = run(d1); assert.match(r1c.stdout, /UPDATED ru-seriea-2026-12-12/); assert.equal(rd(d1, 'articles.json').length, before + 12); }
ok('a round-up is rewritten in place (not duplicated) when more results arrive');

// 2) a writer that invents a number must be rejected
const d2 = copy(), r2 = run(d2, { MOCK_BAD: '1' });
assert.equal(rd(d2, 'articles.json').length, before); assert.match(r2.stdout, /REJECTED .*numbers not in the facts: 99999/); ok('invented number is rejected, nothing is added');

// 2b) weekly analysis from our own numbers (title race, relegation fight, top scorers), only one league here
const d4 = copy(), r4 = run(d4, {}, ['--only=SA'], cfgFile({ analysis: true })); const a4 = rd(d4, 'articles.json').filter((a) => /^(race|drop|top)-seriea-/.test(a.id));
assert.equal(a4.length, 3, r4.stdout); const top = a4.find((a) => a.id.startsWith('top-')), race = a4.find((a) => a.id.startsWith('race-'));
assert.match(top.tr.en.b[0], /Test Striker One \(Lazio\) 12 goals, 3 assists in 15 games/); assert.match(race.tr.en.b[0], /1\. Lazio 39 points from 15 games \(12 wins, 3 draws, 0 defeats\), 0 behind the leader/); assert.match(race.tr.en.b[0], /2\. Roma 33 points.*6 behind the leader/);
assert.ok(a4.every((a) => a.sections[0] === 'seriea' && a.tr.it.b.length === 3)); ok('weekly analysis: title race, relegation fight and top scorers, built from the table and scorers data');
const r4b = run(d4, {}, ['--only=SA'], cfgFile({ analysis: true })); assert.equal(rd(d4, 'articles.json').filter((a) => /^(race|drop|top)-seriea-/.test(a.id)).length, 3); ok('the analysis is written once per week, not every hour');

// 3) build the site from the updated data
const out = fs.mkdtempSync(path.join(os.tmpdir(), 'site-'));
const res = build({ articles: a1, tables: rd(d1, 'tables.json'), live, fixtures: fx, home: { mode: 'auto' }, out });
const html = fs.readFileSync(path.join(out, 'index.html'), 'utf8');
assert.equal(res.articles, before + 11);
assert.ok(html.includes('Lazio 3-1 Napoli in Serie A') && html.includes('Australian Grand Prix: Test Driver One wins')); ok('site contains the new English articles');
assert.ok(html.includes('vince Test Driver One')); ok('site contains the Italian versions');
console.log(`\nAll ${n} checks passed. Site written to ${out}`);
fs.writeFileSync('/tmp/last_site_dir.txt', out);
