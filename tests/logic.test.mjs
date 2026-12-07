// Logic tests: run with `node tests/logic.test.mjs`
import assert from 'node:assert/strict';
import { ALIGNMENT, newLeague, currentSeason, simGames, startNextSeason, beginOffseason, draftWarnings, applyResult, clearResult, estimateHE, migrateLeague, addConference, rebuildSchedule, weekName } from '../js/league.js';
import { simulateGame, winProbability, simulatedWinRate, matchOdds, ovr } from '../js/sim.js';
import { confRounds, confSeriesCounts, confTarget, DEFAULT_REG_WEEKS, DEFAULT_MAX_MATCHES } from '../js/schedule.js';
import { records, confStandings, rpi, isFinal, isTie, winnerOf, resultFor, confPts, INDEPENDENT } from '../js/standings.js';
import { gameVenue, postseasonFinish, postseasonRecord, wsTeams, ncaaProblems, fieldSize, DEFAULT_NCAA, postWeeks, ncaaConfig } from '../js/postseason.js';
import { recordBook } from '../js/records.js';
import { readAauLogos, applyAauLogos } from '../js/logo-import.js';
import { seedTeams, splitOvr, COACHES, MEN_COACHES, CONFERENCES, conferencesFor } from '../js/data.js';
import { existsSync } from 'node:fs';
import { rng } from '../js/util.js';

const t0 = Date.now();
let n = 0;
const check = (name, fn) => {
  try { fn(); } catch (e) { console.error(`✗ ${name}`); throw e; }
  n++;
};
const reg = s => s.games.filter(g => g.type === 'regular');
const count = (games, pick = () => true) => { const c = {}; for (const g of games) for (const t of [g.home, g.away]) if (pick(g, t)) c[t] = (c[t] || 0) + 1; return c; };

check('every AAU soccer program, women\'s and men\'s, in the commissioner\'s conferences', () => {
  const w = seedTeams('women'), m = seedTeams('men');
  assert.equal(Object.keys(w).length, 71);
  assert.equal(Object.keys(m).length, 52);
  assert.ok(w.Caltech && !w.Tulane, 'Caltech\'s women are in; Tulane has no women\'s soccer');
  assert.equal(m.UAB.conference, 'Pacific-10 Conference', 'UAB is a Pac-10 affiliate in men\'s soccer');
  for (const side of ['women', 'men']) {
    const teams = seedTeams(side), confs = conferencesFor(side);
    assert.ok(Object.values(teams).every(t => confs[t.conference]), `${side}: every team is in a starting conference`);
    assert.ok(Object.values(teams).every(t => t.stadium && t.city && t.color && t.mascot), `${side}: fields, cities, colors, mascots`);
    for (const t of Object.values(teams)) assert.ok(Math.abs(ovr(t) - (t.off * 0.4 + t.pit * 0.3 + t.def * 0.3)) < 1);
    const coaches = Object.values(teams).map(t => t.coach).filter(Boolean);
    assert.equal(new Set(coaches).size, coaches.length, `${side}: every coach is a different person`);
  }
  assert.ok(Object.values(w).filter(t => !t.coach).length <= 3 && Object.values(m).filter(t => !t.coach).length <= 2, 'only a few open jobs');
  assert.ok(!conferencesFor('men')['Southwest Conference'], 'no Southwest Conference in men\'s soccer');
  for (const c of Object.keys(CONFERENCES)) assert.ok((/^https:\/\//.test(CONFERENCES[c].logo) || existsSync(new URL(`../${CONFERENCES[c].logo}`, import.meta.url))), `${c} logo`);
  const s = splitOvr('Stanford', 90);
  assert.ok(Math.abs(0.4 * s.off + 0.3 * s.pit + 0.3 * s.def - 90) <= 0.5);
  assert.ok(w.Stanford.off > w.Caltech.off + 30, 'Division I above Division III');
});

check('matches: 90 minutes and a tie in the regular season; overtime and penalties in the postseason', () => {
  const T = seedTeams('women'), A = T.Stanford, B = T['North Carolina'];
  let ties = 0, goals = 0, homeWins = 0;
  const N = 3000;
  for (let i = 0; i < N; i++) {
    const r = simulateGame(A, B, { type: 'regular' }, { seed: i + 1 });
    assert.equal(r.homeLine.length, 2);
    assert.equal(r.home.R, r.homeLine[0] + r.homeLine[1]);
    assert.ok(!r.pk);
    assert.ok(r.home.E >= r.home.R && r.home.H >= r.home.E, 'shots ≥ on goal ≥ goals');
    if (r.home.R === r.away.R) ties++;
    if (r.home.R > r.away.R) homeWins++;
    goals += r.home.R + r.away.R;
  }
  console.log(`  ${(100 * ties / N).toFixed(1)}% ties, ${(goals / N / 2).toFixed(2)} goals per team`);
  assert.ok(ties / N > 0.12 && ties / N < 0.35, 'about one match in five is a tie');
  assert.ok(goals / N / 2 > 1.1 && goals / N / 2 < 2.2, 'about 1.5 goals per team');
  let pks = 0, ots = 0;
  for (let i = 0; i < N; i++) {
    const r = simulateGame(A, B, { type: 'regional' }, { seed: i + 1 });
    assert.ok(r.homeLine.length >= 2 && r.homeLine.length <= 4);
    for (let k = 2; k < r.homeLine.length; k++) assert.ok(r.homeLine[k] + r.awayLine[k] <= 1, 'golden goal: at most one goal in an overtime');
    if (r.homeLine.length > 2) ots++;
    if (r.home.R === r.away.R) { assert.ok(r.pk && r.pk.home !== r.pk.away && r.homeLine.length === 4, 'level after two overtimes: penalty kicks decide it'); pks++; }
    else assert.ok(!r.pk);
  }
  assert.ok(ots > N * 0.1 && pks > N * 0.05, 'knockout matches go to overtime and penalties');
  // Better teams win more; the odds model adds up.
  const o = matchOdds(T.Stanford, T.Caltech, { type: 'regular' });
  assert.ok(Math.abs(o.win + o.tie + o.loss - 1) < 1e-9 && o.win > 0.85);
  const even = matchOdds(T.Stanford, T.Stanford, { type: 'regular', neutral: true });
  assert.ok(Math.abs(even.win - even.loss) < 0.01 && even.tie > 0.2);
  const est = winProbability(T.Stanford, T.Iowa, { type: 'regional' }), simd = simulatedWinRate(T.Stanford, T.Iowa, { type: 'regional' }, {}, 1500);
  assert.ok(Math.abs(est - simd) < 0.07, `knockout win chance ${est.toFixed(2)} vs simulated ${simd.toFixed(2)}`);
});

check('hand-entered scores get shots', () => {
  const L = newLeague(), s = currentSeason(L), g = reg(s)[0];
  const e = estimateHE(s, g, [2, 1], [0, 0]);
  assert.ok(e.home.E >= 3 && e.home.H >= e.home.E && e.away.H >= e.away.E);
});

check('schedule: two matches a week, Thursday and Sunday; a single round robin in conference', () => {
  for (const side of ['women', 'men']) {
    const L = newLeague({ side }), s = currentSeason(L), g = reg(s);
    assert.equal(s.regWeeks, DEFAULT_REG_WEEKS);
    assert.ok(g.every(x => ['Thu', 'Sun'].includes(x.day)), `${side}: Thursday and Sunday`);
    // Never two matches on one day; at most two a week.
    const day = new Set();
    for (const x of g) for (const t of [x.home, x.away]) { const k = `${t}|${x.week}|${x.day}`; assert.ok(!day.has(k), k); day.add(k); }
    const perWeek = count(g, (x, t) => true);
    const wk = {};
    for (const x of g) for (const t of [x.home, x.away]) wk[`${t}|${x.week}`] = (wk[`${t}|${x.week}`] || 0) + 1;
    assert.ok(Object.values(wk).every(k => k <= 2));
    // Season totals: about 18, never over the cap.
    const totals = Object.values(perWeek);
    console.log(`  ${side}: ${Math.min(...totals)}–${Math.max(...totals)} matches per team`);
    assert.ok(Math.min(...totals) >= 14 && Math.max(...totals) <= DEFAULT_MAX_MATCHES);
    // Conference play: everyone once, the same number for every member,
    // home and away balanced.
    const conf = count(g.filter(x => x.confGame)), home = count(g.filter(x => x.confGame), (x, t) => t === x.home);
    const sizes = {};
    for (const t of Object.values(s.teams)) sizes[t.conference] = (sizes[t.conference] || 0) + 1;
    for (const t of Object.values(s.teams)) {
      if (t.conference === INDEPENDENT) continue;
      assert.equal(conf[t.school], confTarget(sizes[t.conference]), `${t.school}: everyone once (twice in a conference of 6 or fewer)`);
      assert.ok(Math.abs(2 * (home[t.school] || 0) - conf[t.school]) <= 2, `${t.school} home/away`); // travel partners split their match: one off half at most
    }
    // Big conferences meet once; small ones twice, once at each school.
    const meets = {};
    for (const x of g.filter(x => x.confGame)) (meets[[x.home, x.away].sort().join('|')] ||= []).push(x.home);
    for (const [k, homes] of Object.entries(meets)) {
      const size = sizes[s.teams[k.split('|')[0]].conference];
      if (size <= 6) assert.ok(homes.length === 2 && homes[0] !== homes[1], `${k}: home and away`);
      else assert.equal(homes.length, 1, `${k}: once`);
    }
    // Non-conference matches never pair conference rivals, and a team with a
    // conference match in a week plays no non-conference match that week.
    assert.ok(g.every(x => x.confGame || s.teams[x.home].conference !== s.teams[x.away].conference));
    const confWeek = new Set(g.filter(x => x.confGame).flatMap(x => [`${x.home}|${x.week}`, `${x.away}|${x.week}`]));
    assert.equal(g.filter(x => !x.confGame && (confWeek.has(`${x.home}|${x.week}`) || confWeek.has(`${x.away}|${x.week}`))).length, 0);
    // Conference play ends on the last weekend.
    assert.ok(g.filter(x => x.confGame).some(x => x.week === s.regWeeks));
    assert.ok(g.filter(x => x.week === 1).every(x => !x.confGame));
  }
});

check('conference round robins are fair at every size', () => {
  const r = rng(7);
  for (let k = 3; k <= 16; k++) {
    const list = Array.from({ length: k }, (_, i) => `T${i}`);
    const rounds = confRounds(list, 22, r);
    const c = confSeriesCounts(rounds, list);
    assert.equal(new Set(Object.values(c)).size, 1, `${k} teams`);
    // An odd number of teams can't all play an odd number of matches.
    const want = (k * confTarget(k)) % 2 ? confTarget(k) - 1 : confTarget(k);
    assert.equal(Object.values(c)[0], want, `${k} teams play ${want}`);
  }
  assert.equal(confTarget(8), 7); assert.equal(confTarget(11), 10); assert.equal(confTarget(16), 11);
});

check('standings: 3 points a win, 1 a tie; ties count half in winning percentage', () => {
  const L = newLeague(), s = currentSeason(L);
  const confG = reg(s).filter(g => g.confGame && s.teams[g.home].conference === 'Ivy League').sort((a, b) => a.week - b.week || a.order - b.order);
  const [g1, g2] = confG.filter(g => g.home === confG[0].home || g.away === confG[0].home);
  const T = confG[0].home;
  applyResult(g1, { homeLine: [1, 0], awayLine: [1, 0], home: { R: 1, H: 9, E: 4 }, away: { R: 1, H: 8, E: 3 } }, 'manual');
  const other = g2.home === T ? 'home' : 'away';
  applyResult(g2, { homeLine: other === 'home' ? [2, 0] : [0, 0], awayLine: other === 'away' ? [2, 0] : [0, 0], home: { R: other === 'home' ? 2 : 0, H: 9, E: 5 }, away: { R: other === 'away' ? 2 : 0, H: 6, E: 2 } }, 'manual');
  assert.ok(isTie(g1) && winnerOf(g1) === null && resultFor(g1, T) === 'T');
  const recs = records(s);
  assert.equal(`${recs[T].w}-${recs[T].l}-${recs[T].t}`, '1-0-1');
  assert.equal(confPts(recs[T]), 4);
  const st = confStandings(s, 'Ivy League', recs, rpi(s));
  assert.equal(st[0].team, T);
  assert.equal(st[0].pts, 4);
});

check('postseason results: a match decided on penalty kicks is a tie in the records', () => {
  const g = { type: 'regional', home: 'A', away: 'B', homeR: 1, awayR: 1, pk: { home: 4, away: 5 }, final: true, homeLine: [1, 0, 0, 0], awayLine: [0, 1, 0, 0] };
  assert.equal(winnerOf(g), 'B');
  assert.equal(resultFor(g, 'A'), 'T');
  assert.equal(resultFor(g, 'B'), 'T');
});

check('a match is at the home team\'s field; week names', () => {
  const L = newLeague(), s = currentSeason(L);
  const g = reg(s).find(x => !x.neutral);
  assert.equal(gameVenue(s, g).stadium, s.teams[g.home].stadium);
  const W = postWeeks(s);
  assert.deepEqual(W, { conf: 11, regional: 12, regional2: 13, mcws: 14 });
  assert.equal(weekName(12, s), 'First Round');
  assert.equal(weekName(13, s), 'Second & Third Rounds');
  assert.equal(weekName(14, s), 'College Cup');
});

check('tournament format checks', () => {
  assert.equal(fieldSize(DEFAULT_NCAA), 32);
  assert.equal(fieldSize({ regionals: 4, perRegional: 6, wsSize: 4 }), 24);
  assert.deepEqual(ncaaProblems(DEFAULT_NCAA, 71), []);
  assert.ok(ncaaProblems({ regionals: 3, perRegional: 8, wsSize: 4 }, 71).length);
  assert.ok(ncaaProblems({ regionals: 4, perRegional: 8, wsSize: 4 }, 20).length);
});

// A whole women's season.
const league = newLeague();
const s = currentSeason(league);
simGames(s, undefined, { autoLock: true, max: 6000 });

check('women\'s season: conference tournaments, 32 teams in four regions of eight, the College Cup', () => {
  assert.equal(s.phase, 'complete');
  const R = reg(s);
  assert.ok(R.every(isFinal));
  const ties = R.filter(isTie).length;
  assert.ok(ties > R.length * 0.08 && ties < R.length * 0.35, 'ties happen');
  assert.ok(R.every(g => !g.pk && g.homeLine.length === 2), 'no overtime in the regular season');
  // Conference tournaments: single elimination, rested days, at the host.
  for (const ev of Object.values(s.post.confT)) {
    assert.equal(ev.kind, 'single');
    const gs = s.games.filter(g => g.event === ev.id);
    const day = new Set();
    for (const g of gs) for (const t of [g.home, g.away]) { const k = `${t}|${g.day}`; assert.ok(!day.has(k), 'one match a day'); day.add(k); }
    assert.ok(gs.every(g => g.home === ev.host || g.site === ev.host || g.neutral));
    assert.ok(ev.champion);
  }
  const sizes = Object.fromEntries(Object.values(s.post.confT).map(ev => [ev.conf, ev.size]));
  assert.equal(sizes['Big Ten'], 6); assert.equal(sizes['Ivy League'], 4);
  // The field.
  assert.equal(s.post.field.length, 32);
  assert.equal(s.post.regionals.length, 4);
  const W = postWeeks(s);
  for (const ev of s.post.regionals) {
    assert.equal(ev.seeds.length, 8);
    const gs = s.games.filter(g => g.event === ev.id);
    assert.equal(gs.length, 7);
    // The first round at the higher seed's field; the last two rounds at the top seed's field.
    for (const g of gs) {
      if (/First round/.test(g.label)) { assert.ok(!g.neutral && ev.seeds.indexOf(g.home) < ev.seeds.indexOf(g.away), 'the higher seed is at home'); continue; }
      assert.equal(gameVenue(s, g).host, ev.seeds[0], `${g.label}: at the top seed's field`);
      if (g.home === ev.seeds[0] || g.away === ev.seeds[0]) assert.ok(g.home === ev.seeds[0] && !g.neutral, 'the top seed is at home');
      else assert.ok(g.neutral && g.site === ev.seeds[0], 'neutral, hosted by the top seed');
    }
    assert.ok(gs.filter(g => /First round/.test(g.label)).every(g => g.week === W.regional));
    assert.ok(gs.filter(g => !/First round/.test(g.label)).every(g => g.week === W.regional2));
    assert.ok(gs.filter(g => /Quarterfinal/.test(g.label)).every(g => g.day === 'Sun'));
  }
  const cup = s.games.filter(g => g.type === 'mcws');
  assert.equal(cup.length, 3);
  assert.ok(cup.every(g => g.neutral && gameVenue(s, g).stadium === 'CPKC Stadium'));
  assert.ok(s.games.filter(g => g.type !== 'regular').every(g => g.homeR !== g.awayR || g.pk), 'every knockout match has a winner');
  assert.equal(postseasonFinish(s, s.post.champion), 'National champion');
  assert.equal(wsTeams(s).length, 4);
  for (const t of wsTeams(s)) if (t !== s.post.champion && t !== s.post.runnerUp) assert.equal(postseasonFinish(s, t), 'College Cup');
  const pr = postseasonRecord(s, s.post.champion);
  assert.equal(pr.ncaa.w + pr.ncaa.t, 5, "three region rounds and two College Cup matches");
  assert.ok(s.polls.final);
});

check('men\'s season: 24 teams in four regions of six, the top two seeds wait a round', () => {
  const M = newLeague({ side: 'men' }), ms = currentSeason(M);
  assert.equal(M.side, 'men');
  assert.equal(M.name, "AAU Men's Soccer");
  assert.deepEqual(ncaaConfig(ms), { regionals: 4, perRegional: 6, wsSize: 4, homeSites: true, topHostRounds: 2 });
  simGames(ms, undefined, { autoLock: true, max: 6000 });
  assert.equal(ms.phase, 'complete');
  assert.equal(ms.post.field.length, 24);
  const W = postWeeks(ms);
  for (const ev of ms.post.regionals) {
    const gs = ms.games.filter(g => g.event === ev.id);
    assert.equal(gs.length, 5);
    const first = gs.filter(g => g.week === W.regional).flatMap(g => [g.home, g.away]);
    assert.ok(!first.includes(ev.seeds[0]) && !first.includes(ev.seeds[1]), 'seeds 1 and 2 have byes');
    assert.equal(first.length, 4);
    for (const g of gs.filter(g => g.week === W.regional)) assert.ok(!g.neutral && ev.seeds.indexOf(g.home) < ev.seeds.indexOf(g.away), 'first round at the higher seed');
    for (const g of gs.filter(g => g.week === W.regional2)) assert.equal(gameVenue(ms, g).host, ev.seeds[0], 'the last two rounds at the top seed\'s field');
  }
  assert.ok(ms.games.filter(g => g.type === 'mcws').every(g => gameVenue(ms, g).stadium === 'WakeMed Soccer Park'));
  // The women's dynasty is untouched.
  assert.ok(!Object.keys(ms.teams).includes('Caltech') || seedTeams('men').Caltech);
  assert.equal(currentSeason(league).teams.Stanford.conference, 'Pacific-10 Conference');
});

check('clearing a knockout result removes the penalty kicks', () => {
  const g = s.games.find(x => x.pk);
  if (!g) return;
  const copy = { ...g };
  clearResult(copy);
  assert.ok(!copy.pk && !copy.final);
});

check('logos from the AAU Dynasty', () => {
  const L = newLeague(), s0 = currentSeason(L);
  assert.ok(s0.teams.Caltech.logoOverride.includes('Caltech_beavers'), 'new dynasties start with the AAU Dynasty logos');
  assert.ok(currentSeason(newLeague({ side: 'men' })).teams.Toronto.logoOverride.includes('Varsity_Blues'));
  delete L.logoSet; s0.teams.Caltech.logoOverride = null; s0.teams.NYU.logoOverride = 'https://example.com/mine.png';
  migrateLeague(L);
  assert.ok(s0.teams.Caltech.logoOverride.includes('Caltech_beavers'));
  assert.equal(s0.teams.NYU.logoOverride, 'https://example.com/mine.png');
  const backup = { schools: [{ id: 'tex', name: 'University of Texas at Austin', short: 'Texas', logo: 'data:image/png;base64,AAAA' }], conferences: { c1: { name: 'Ivy League', logo: 'https://e.com/ivy.png' } } };
  const got = applyAauLogos(L, readAauLogos(backup));
  assert.deepEqual(got, { teams: ['Texas'], conferences: ['Ivy League'] });
  assert.throws(() => readAauLogos({ seasons: {} }));
});

check('an unstarted saved dynasty picks up the commissioner\'s conferences', () => {
  const L = newLeague(), s0 = currentSeason(L);
  delete L.alignment;
  s0.teams.Stanford.conference = 'Big Ten';
  migrateLeague(L);
  assert.equal(L.alignment, ALIGNMENT);
  assert.equal(s0.teams.Stanford.conference, 'Pacific-10 Conference');
});

check('record book', () => {
  const B = recordBook(league);
  assert.ok(B.games.length > 600);
  assert.ok(B.games.some(g => g.tie));
  assert.ok(B.programs.some(x => x.titles === 1));
  assert.ok(B.programs.every(x => x.t != null));
});

check('offseason and the next season', () => {
  beginOffseason(league);
  assert.ok(Array.isArray(draftWarnings(league)));
  addConference(league, 'Pacific Coast', { abbr: 'PAC', color: '#123456' });
  for (const t of ['UCLA', 'USC', 'Stanford', 'California', 'Oregon', 'Washington', 'Arizona', 'Arizona State', 'Utah', 'Colorado']) league.draft.teams[t].conference = 'Pacific Coast';
  const s2 = startNextSeason(league);
  assert.equal(s2.year, 2031);
  const conf = count(reg(s2).filter(g => g.confGame && s2.teams[g.home].conference === 'Pacific Coast'));
  assert.equal(Object.keys(conf).length, 10);
  assert.ok(Object.values(conf).every(k => k === 9), 'the new conference plays everyone once');
  rebuildSchedule(s2, s);
  assert.ok(reg(s2).length > 0);
});

check('a saved league loads again', () => {
  const copy = JSON.parse(JSON.stringify(league));
  migrateLeague(copy);
  assert.equal(copy.currentYear, 2031);
});


console.log(`${n} checks ok in ${Date.now() - t0} ms`);

// ---- NPI ----
{
  const { npi, rating, records: recsOf } = await import('../js/standings.js');
  const { NPI_BY_SIDE } = await import('../js/league.js');
  for (const side of ['women', 'men']) {
    const lg = newLeague({ side }), s = currentSeason(lg);
    assert.equal(s.settings.index, 'npi', 'new leagues use the NPI');
    assert.deepEqual(s.settings.npi, NPI_BY_SIDE[side], `${side} has its own NPI dials`);
    simGames(s, g => g.type === 'regular', { max: 12000 });
    const n = npi(s), r = rating(s), recs = recsOf(s);
    const vals = Object.values(n).filter(x => x.games).map(x => x.npi);
    const mean = vals.reduce((a, b) => a + b, 0) / vals.length;
    assert.ok(Math.abs(mean - 50) < 4, `NPI averages near 50 (${mean.toFixed(2)})`);
    for (const [t, x] of Object.entries(n)) {
      if (!x.games) continue;
      assert.equal(r[t].rpi, x.npi, 'rating() is the NPI');
      // NPI wins: a game won on penalty kicks or a shootout is a tie there.
      assert.ok(x.adj.w >= Math.min(Math.ceil(s.settings.npi.minWins), x.adj.w + x.dropped), `${t} keeps its minimum wins`);
      assert.ok(x.adj.l <= recs[t].l && x.adj.l + x.adj.t + x.adj.w + x.dropped === x.games, 'only wins are dropped');
    }
    const old = JSON.parse(JSON.stringify(lg)); delete old.indexVersion; Object.assign(currentSeason(old).settings, { index: undefined, npi: undefined });
    migrateLeague(old);
    assert.equal(currentSeason(old).settings.index, 'npi');
    assert.deepEqual(currentSeason(old).settings.npi, NPI_BY_SIDE[side]);
  }
  console.log('NPI ok');
}

// ---- Regionals keep conference rivals apart in the first round ----
{
  const P = await import('../js/postseason.js');
  const lg = newLeague({ side: 'women' }), s = currentSeason(lg);
  simGames(s, g => g.type === 'regular' || g.type === 'conf', { max: 15000 });
  if (!s.post?.field) P.proposeField(s);
  const cfg = P.ncaaConfig(s);
  if (cfg.regionals) {
    const field = [...s.post.field].sort((a, b) => a.seed - b.seed);
    const plain = P.pods(field, cfg.regionals), fixed = P.pods(field, cfg.regionals, s);
    assert.ok(P.confClashes(fixed, s).length <= P.confClashes(plain, s).length, 'never more first-round rivals than the plain serpentine');
    assert.deepEqual(fixed.map(t => t[0]), plain.map(t => t[0]), 'the top line stays put');
    assert.deepEqual(fixed.flat().sort(), plain.flat().sort(), 'same teams');
    P.lockField(s);
    assert.deepEqual(s.post.regionals.map(ev => ev.seeds), fixed, 'the announced regionals match the preview');
  }
  console.log('conference matchups ok');
}

// A realignment from AAU Dynasty's Realignment page: moves, a school that
// plays this sport joining, a new conference with its logo; applied once.
{
  const store = {};
  globalThis.localStorage = { getItem: k => store[k] ?? null, setItem: (k, v) => (store[k] = String(v)), removeItem: k => delete store[k] };
  const R = await import('../js/realign.js');
  const { AAU_SCHOOLS: SCH, AAU_PROGRAMS: PROG } = await import('../js/aau-schools.js');
  const LG = await import('../js/league.js');
  const assert2 = (await import('node:assert/strict')).default;
  const d = LG.newLeague({ side: 'women' });
  d.draft = { year: d.currentYear + 1, teams: structuredClone(d.seasons[d.currentYear].teams), removed: {}, moves: [] };
  const T = d.draft.teams, names = Object.keys(T);
  const mover = names[0], joiner = Object.keys(PROG['women'] || {}).find(x => !T[x] && SCH[x]);
  const schools = Object.fromEntries(names.map(n => [n, T[n].conference]));
  schools[mover] = 'Greater South Conference';
  if (joiner) schools[joiner] = 'Greater South Conference';
  store['aau-realignment'] = JSON.stringify({ id: 't1', saved: new Date().toISOString(), schools, conferences: { 'Greater South Conference': { abbr: 'GSC', color: '#14284B', logo: 'img/conf/gsc.svg' } }, joins: joiner ? [joiner] : [], left: [], info: {} });
  const r = R.realignmentFor(d);
  assert2.equal(r.moves.length, 1); assert2.deepEqual(r.newConfs, ['Greater South Conference']);
  R.applyRealignment(d, r, new Set([mover, ...(joiner ? [joiner] : [])]));
  assert2.equal(T[mover].conference, 'Greater South Conference');
  assert2.equal(d.conferences['Greater South Conference'].logo, 'img/conf/gsc.svg');
  if (joiner) assert2.equal(T[joiner].conference, 'Greater South Conference');
  assert2.equal(R.realignmentFor(d), null, 'applied once');
  console.log('realignment ok' + (joiner ? ` (${joiner} joins)` : ''));
}

// Travel partners: in conferences of four or more, a team that plays two
// conference games away in a weekend plays its two hosts, who are partners;
// every team plays the same number of conference games; partners can be
// changed by hand and turned off.
{
  const assert3 = (await import('node:assert/strict')).default;
  const LG = await import('../js/league.js'), SCH = await import('../js/schedule.js'), PT = await import('../js/partners.js');
  for (const side of ['women', 'men']) {
    let s; try { s = LG.currentSeason(LG.newLeague({ side })); } catch { continue; }
    const games = SCH.generateSchedule(s, 21).filter(g => g.confGame);
    assert3.ok(s.partnerConfs.length > 0, `${side}: some conferences travel in pairs`);
    const byConf = {};
    for (const [t, x] of Object.entries(s.teams)) if (!x.conference.startsWith('Indep')) (byConf[x.conference] ||= []).push(t);
    for (const [c, list] of Object.entries(byConf)) {
      if (list.length < 4) continue;
      const p = PT.partnersOf(s, c, list), mate = {}, used = s.partnerConfs.includes(c);
      for (const [a, b] of p.pairs) { mate[a] = b; mate[b] = a; }
      const mine = games.filter(g => list.includes(g.home));
      const cnt = {}, trips = {};
      for (const g of mine) { for (const t of [g.home, g.away]) cnt[t] = (cnt[t] || 0) + 1; (trips[`${g.away}|${g.week}`] ||= []).push(g.home); }
      assert3.equal(new Set(Object.values(cnt)).size, 1, `${side} ${c}: even conference schedules`);
      // Never more than two conference weekends in a row away from home.
      if (used) for (const t of list) {
        const wk = {};
        for (const g of mine) if (g.home === t || g.away === t) (wk[g.week] ||= []).push(g.home === t);
        let run = 0, prev = null;
        for (const w of Object.keys(wk).map(Number).sort((x, y) => x - y)) {
          run = (prev != null && w - prev > 1) ? 0 : run; prev = w;
          run = wk[w].every(h => !h) ? run + 1 : 0;
          assert3.ok(run <= 2, `${side} ${c}: ${t} away three conference weekends in a row`);
        }
      }
      for (const [k, hosts] of Object.entries(trips)) if (used && hosts.length === 2) assert3.equal(mate[hosts[0]], hosts[1], `${side} ${c}: ${k} visits ${hosts.join(' and ')}, not a pair`);
    }
  }
  const s = LG.currentSeason(LG.newLeague({}));
  const c = Object.values(s.teams)[0].conference, list = Object.keys(s.teams).filter(t => s.teams[t].conference === c);
  const [a, b] = PT.partnersOf(s, c, list).pairs[0], [x] = PT.partnersOf(s, c, list).pairs[1];
  s.settings.partners = { [c]: [[a, x]] };
  assert3.ok(PT.partnersOf(s, c, list).pairs.some(q => q.includes(a) && q.includes(x)), 'a hand-set pair is kept');
  // Two schools set to travel alone: still an even conference schedule.
  s.settings.partners = {}; s.settings.partnerSolos = { [c]: [a, b] };
  assert3.deepEqual(PT.partnersOf(s, c, list).solos.slice(0, 2), [a, b]);
  {
    const g2 = SCH.generateSchedule(s, 5).filter(g => g.confGame && list.includes(g.home)), cnt = {};
    for (const g of g2) for (const t of [g.home, g.away]) cnt[t] = (cnt[t] || 0) + 1;
    assert3.equal(new Set(Object.values(cnt)).size, 1, 'even with two schools alone');
  }
  s.settings.partnersOff = { [c]: true };
  assert3.equal(PT.partnersOf(s, c, list), null, 'turned off');
  console.log('travel partners ok');
}

// Conference home and away (the owner's rule, Nov. 2026): no team plays more
// than two conference weekends in a row away, or three at home, this season
// or the next (when once-a-year pairs swap hosts).
{
  const LG = await import('../js/league.js');
  const SC = await import('../js/schedule.js');
  const { homeAwayRuns, MAX_AWAY, MAX_HOME } = await import('../js/homeaway.js');
  const assert3 = (await import('node:assert/strict')).default;
  for (const side of ['women', 'men']) {
    const s = LG.currentSeason(LG.newLeague({ side }));
    let prev = null, over = 0, teams = 0;
    for (let y = 0; y < 3; y++) {
      const games = SC.generateSchedule(s, 900 + y, prev);
      const runs = homeAwayRuns(games, s.teams);
      const bad = Object.entries(runs).filter(([, v]) => v.away > MAX_AWAY || v.home > MAX_HOME);
      if (!prev) assert3.equal(bad.length, 0, `${side}: ${bad.map(([t, v]) => `${t} ${v.away} away, ${v.home} home`).join('; ')}`);
      over += bad.length; teams += Object.keys(runs).length;
      // A pair that meets twice still plays once at each school.
      const hosts = {};
      for (const g of games) if (g.type === 'regular' && g.confGame && !g.neutral) { const k = [g.home, g.away].sort().join('|'); (hosts[k] ||= new Set()).add(g.home); }
      const twice = {};
      for (const g of games) if (g.type === 'regular' && g.confGame && !g.neutral) { const k = [g.home, g.away].sort().join('|'); (twice[k] ||= new Set()).add(g.week); }
      for (const [k, w] of Object.entries(twice)) if (w.size > 1) assert3.equal(hosts[k].size, 2, `${k} meets twice, once at each school`);
      prev = { games };
    }
    // With last year's hosts swapped, the rule holds for nearly every team.
    assert3.ok(over <= Math.ceil(teams * 0.02), `${side}: ${over} of ${teams} teams over the limit`);
  }
  console.log('conference home and away ok');
}

// Recruiting, the transfer portal, the coaching shortlist, past classes and
// the KPI (from MCS Dynasty, Nov. 2026).
{ const LG = await import('../js/league.js'), RC = await import('../js/recruiting.js'), ST = await import('../js/standings.js');
  const Lr = LG.newLeague(), y0 = Lr.currentYear, s0 = Lr.seasons[y0];
  const n0 = Object.keys(s0.teams).length;
  assert.ok(Object.values(s0.teams).every(t => t.units?.length === 4 && t.units.every(u => u.kind === 'class' && u.rank)), 'a new dynasty starts with four ranked classes on every team');
  assert.deepEqual(Object.values(s0.teams).map(t => t.units.find(u => u.year === y0).rank).sort((a, b) => a - b), Array.from({ length: n0 }, (_, i) => i + 1));
  LG.simGames(s0, undefined, { autoLock: true });
  assert.equal(s0.phase, 'complete');
  // The KPI: every game -1 to +1, averaged; a Rankings tab and a Settings option.
  const K = ST.kpi(s0);
  const played = Object.keys(s0.teams).filter(t => K[t].games);
  assert.ok(played.length === n0 && played.every(t => K[t].kpi >= -1 && K[t].kpi <= 1 && K[t].best >= K[t].worst));
  const top = played.find(t => K[t].rank === 1), bottom = played.find(t => K[t].rank === n0);
  assert.ok(K[top].kpi > 0.2 && K[bottom].kpi < 0, `KPI spreads teams out (${K[top].kpi.toFixed(3)} to ${K[bottom].kpi.toFixed(3)})`);
  const was = s0.settings.index;
  s0.settings.index = 'kpi';
  assert.equal(ST.indexName(s0), 'KPI');
  assert.equal(ST.rating(s0)[top].rank, 1);
  s0.settings.index = was;
  { const PS = await import('../js/postseason.js'); assert.equal(PS.committeeSheet(s0).stat[top].kpiRank, 1); assert.ok(PS.COMMITTEE_TIERS[1].items.some(([k]) => k === 'kpi'), 'the KPI is a Tier 2 criterion'); }
  // The offseason: classes, the portal and development on top.
  const d = LG.beginOffseason(Lr);
  assert.ok(d.plan && Object.keys(d.plan.classes).length === n0, 'every team signs a class');
  assert.ok(Object.values(d.teams).every(t => t.dev.recruit && Math.abs(t.dev.recruit.total) <= 30));
  const vac = Object.keys(d.teams).sort()[0];
  d.teams[vac].coachId = null;
  const sl = LG.coachShortlist(Lr, vac);
  assert.ok(sl.length >= 3 && sl.some(c => c.kind === 'unnamed'), 'an open job gets a shortlist');
  const cand = sl.find(c => c.kind === 'unnamed'), id = LG.hireUnnamed(Lr, vac, cand, 'Pat Example');
  assert.equal(d.teams[vac].coachId, id);
  assert.equal(LG.prestigeOf(Lr, LG.coachResumes(Lr), id), cand.prestige, 'an unnamed hire starts at their pedigree');
  const s1 = LG.startNextSeason(Lr);
  assert.ok(Object.values(s1.teams).every(t => t.units.some(u => u.year === y0 + 1 && u.kind === 'class') && t.units.every(u => RC.lastYear(u) >= y0 + 1)), 'the new class in, the seniors out');
  assert.ok(s1.recruiting?.classes && Array.isArray(s1.recruiting.portal));
  assert.ok(s1.recruiting.portal.every(e => e.reason && e.to), 'each season keeps its portal moves');
  // An older save gets its past classes, ranked, from the season before.
  const old = JSON.parse(JSON.stringify(Lr));
  for (const se of Object.values(old.seasons)) { delete se.recruiting; for (const t of Object.values(se.teams)) delete t.units; }
  delete old.recruitVersion;
  LG.migrateLeague(old);
  for (const se of Object.values(old.seasons)) assert.ok(Object.values(se.teams).every(t => t.units?.length >= 4) && se.recruiting?.past);
  const c1 = Object.values(old.seasons[y0 + 1].teams).map(t => t.units.find(u => u.year === y0 + 1));
  assert.ok(c1.every(u => u && !u.legacy && u.rank >= 1), 'later classes come from the season before');
  console.log(`  recruiting ok: KPI ${top} ${K[top].kpi.toFixed(3)}, ${d.plan.entries.filter(e => e.to).length} transfers`);
}

// Custom brackets from AAU Dynasty's bracket editor (the owner's ask, Dec. 2026):
// pool play to semifinals, and double elimination with an if-necessary game.
{ const LG = await import('../js/league.js'), PS = await import('../js/postseason.js'), CB = await import('../js/custom-bracket.js'), ST = await import('../js/standings.js');
  const L = LG.newLeague({ side: 'men' }), s = LG.currentSeason(L);
  const confs = [...new Set(Object.values(s.teams).map(t => t.conference))].map(c => [c, Object.values(s.teams).filter(t => t.conference === c).length]).sort((a, b) => b[1] - a[1]);
  const nPool = confs[0][1] >= 8 ? 8 : 6, nDe = Math.min(6, confs[1][1]);
  const pool = CB.finish({ ...CB.poolPlayTemplate({ teams: nPool, pools: 2, advance: 'semis' }), id: 'b-pool' }, 'Pool play');
  const de = CB.finish({ ...CB.doubleElimTemplate({ teams: nDe }), id: 'b-de' }, 'Double elimination');
  assert.equal(CB.validate(pool).errors.length + CB.validate(de).errors.length, 0);
  s.settings.customBrackets = { [pool.id]: pool, [de.id]: de };
  s.settings.confFormat ||= {};
  s.settings.confFormat[confs[0][0]] = 'custom:b-pool';
  s.settings.confFormat[confs[1][0]] = 'custom:b-de';
  LG.simGames(s, g => g.type === 'regular');
  const evP = s.post.confT[confs[0][0]], evD = s.post.confT[confs[1][0]];
  assert.equal(evP.kind, 'custom'); assert.equal(evP.seeds.length, nPool); assert.equal(evD.kind, 'custom'); assert.equal(evD.seeds.length, nDe);
  LG.simGames(s, g => g.type === 'conf');
  for (const ev of [evP, evD]) {
    assert.ok(ev.champion && ev.seeds.includes(ev.champion), `${ev.bracketName} crowns a champion`);
    assert.ok(PS.runnerUp(ev) && PS.runnerUp(ev) !== ev.champion, 'and a runner-up');
    const games = s.games.filter(g => g.event === ev.id);
    assert.ok(games.every(g => ST.isFinal(g)));
    for (const g of games) assert.equal(g.day, ev.nodes.find(n => n.key === g.node).day, 'games on the bracket\'s days');
  }
  const perPool = pool.pools.reduce((a, p) => a + p.seeds.length * (p.seeds.length - 1) / 2, 0);
  assert.equal(s.games.filter(g => g.event === evP.id && evP.nodes.find(n => n.key === g.node).pool).length, perPool, 'a round robin in each pool');
  const sf = s.games.find(g => g.event === evP.id && g.node === 'SF1');
  const stA = CB.poolStandings(evP, 'A'), stB = CB.poolStandings(evP, 'B');
  assert.deepEqual(new Set([sf.home, sf.away]), new Set([stA.teams[0].team, stB.teams[1].team]), 'A1 v B2');
  const ifn = s.games.find(g => g.event === evD.id && g.node === 'IF'), ch = s.games.find(g => g.event === evD.id && g.node === 'CH');
  assert.equal(!!ifn, ST.winnerOf(ch) !== evD.nodes.find(n => n.code === 'W-Final').winner, 'the if-necessary game only when needed');
  console.log('  custom brackets ok');
}

// Travel partners carry from year to year while a conference doesn't change
// (the owner's ask, Dec. 2026), and follow a renamed school or conference.
{ const LG = await import('../js/league.js'), P = await import('../js/partners.js');
  const L = LG.newLeague(), s = LG.currentSeason(L);
  const conf = Object.keys(s.settings.partnersKept || {}).find(c => (s.settings.partnersKept[c].pairs || []).length >= 2);
  assert.ok(conf, 'the schedule keeps the pairs it used');
  const list = Object.values(s.teams).filter(t => t.conference === conf).map(t => t.school);
  const before = JSON.stringify(P.partnersOf(s, conf, list).pairs);
  const next = LG.newSeason(s.year + 1, s.teams, s.settings);
  assert.equal(JSON.stringify(P.partnersOf(next, conf, list).pairs), before, 'the same pairs next season');
  const t0 = list[0], city = s.teams[t0].city;
  s.teams[t0].city = s.teams[list[list.length - 1]].city; // distances change, the kept pairs don't
  assert.equal(JSON.stringify(P.partnersOf(s, conf, list).pairs), before);
  s.teams[t0].city = city;
  const fewer = list.slice(1), p2 = P.partnersOf(s, conf, fewer); // a school leaves: paired again
  assert.ok(p2.pairs.flat().every(t => fewer.includes(t)) && p2.pairs.flat().length + p2.solos.length === fewer.length);
  LG.renameTeam(L, s, t0, `${t0} X`);
  LG.renameConference(L, conf, `${conf} Y`);
  assert.ok(s.settings.partnersKept[`${conf} Y`] && !s.settings.partnersKept[conf], 'kept pairs follow the conference');
  const list2 = list.map(t => (t === t0 ? `${t0} X` : t));
  assert.equal(JSON.stringify(P.partnersOf(s, `${conf} Y`, list2).pairs), before.replaceAll(JSON.stringify(t0), JSON.stringify(`${t0} X`)), 'and the renamed school');
  console.log('  travel partners carry over ok');
}

// Up to 16 teams a region (the owner's ask, Dec. 2026): a field of four
// regions plays through to a champion, no team twice in a day.
{ const LG = await import('../js/league.js'), D = await import('../js/data.js'), PS = await import('../js/postseason.js');
  assert.deepEqual(PS.ncaaProblems({ regionals: 4, perRegional: 16, wsSize: 4 }, 72), []);
  assert.ok(PS.ncaaProblems({ regionals: 4, perRegional: 17, wsSize: 4 }, 90).length);
  for (const per of [16, 11]) {
    const teams = D.seedTeams('women'), base = Object.values(teams);
    for (let i = 0; Object.keys(teams).length < 4 * per + 4; i++) { const t = base[i % base.length]; teams[`${t.school} B${i}`] = { ...JSON.parse(JSON.stringify(t)), school: `${t.school} B${i}`, coachId: null }; }
    const L = LG.newLeague({ side: 'women', teams }), s = LG.currentSeason(L);
    s.settings.ncaa = { ...(s.settings.ncaa || {}), regionals: 4, perRegional: per, wsSize: 4 };
    LG.simGames(s, () => true, { autoLock: true });
    assert.equal(s.phase, 'complete'); assert.equal(s.post.field.length, 4 * per);
    const reg = s.games.filter(g => g.type === 'regional');
    assert.equal(reg.length, 4 * (per - 1), `${per} a region: every round played`);
    const seen = new Set();
    for (const g of reg) for (const t of [g.home, g.away]) { const k = `${t}|${g.week}|${g.day}`; assert.ok(!seen.has(k), `${t} twice on week ${g.week} ${g.day}`); seen.add(k); }
  }
  console.log('  up to 16 a region ok');
}

// Regional hosts (the owner's rule, Dec. 2026): early rounds at the highest
// seed in each group, the last two rounds the week after at the highest seed
// left in the region.
{ const LG = await import('../js/league.js'), PS = await import('../js/postseason.js'), ST = await import('../js/standings.js');
  let renamed = 0;
  for (const per of [16, 12, 8]) {
    const L = LG.newLeague({ side: 'women' }), s = LG.currentSeason(L);
    s.settings.ncaa = { ...(s.settings.ncaa || {}), regionals: 4, perRegional: per, wsSize: 4 };
    LG.simGames(s, () => true, { autoLock: true });
    assert.equal(s.phase, 'complete');
    const W = PS.postWeeks(s), rounds = Math.ceil(Math.log2(per));
    for (const ev of s.post.regionals) {
      assert.ok(ev.podHosts, 'the rule is on for a new field');
      const games = s.games.filter(g => g.event === ev.id), seedOf = t => ev.seeds.indexOf(t);
      const round = g => +/^R(\d+)-/.exec(g.node)[1], last = Math.max(...games.map(round));
      const at = g => PS.gameVenue(s, g).host;
      const stage = games.filter(g => round(g) >= last - 1), early = games.filter(g => round(g) < last - 1);
      const entrants = [...new Set(stage.filter(g => round(g) === last - 1).flatMap(g => [g.home, g.away]))];
      const best = entrants.reduce((b, t) => (seedOf(t) < seedOf(b) ? t : b));
      for (const g of stage) { assert.equal(at(g), best, `${per}: last two rounds at the highest seed left`); assert.equal(g.week, W.regional2); }
      for (const g of early) {
        assert.equal(g.week, W.regional);
        const host = at(g);
        if (rounds === 3) assert.equal(host, seedOf(g.home) < seedOf(g.away) ? g.home : g.away, 'first round at the higher seed');
        else assert.ok(seedOf(host) <= Math.min(seedOf(g.home), seedOf(g.away)), `${per}: early rounds at the group's highest seed`);
      }
      // A region whose last two rounds moved after an upset is named for the new host, matches included.
      if (best !== ev.seeds[0]) { renamed++; assert.ok(ev.name.includes(best) || ev.name.includes(s.teams[best].city.split(',')[0]), `${ev.name} named for ${best}`); }
      for (const g of games) assert.ok(g.label.startsWith(`${ev.name} · `), `${g.label} carries ${ev.name}`);
      if (rounds === 4) { // four groups: each early match's host is the best seed of its group
        const hosts = new Set(early.map(at)); assert.ok(hosts.size <= 4, 'four group hosts');
      }
    }
  }
  console.log(`  regional hosts ok (${renamed} regions renamed after an upset)`);
}

// An upset on purpose: every region's top seed loses its first match, so
// the last two rounds move and the region is renamed.
{ const LG = await import('../js/league.js'), ST = await import('../js/standings.js');
  const L = LG.newLeague({ side: 'women' }), s = LG.currentSeason(L);
  LG.simGames(s, g => g.type !== 'regional', { autoLock: true }); // up to the regionals
  assert.ok(s.post.regionals?.length, 'the field is set');
  const tops = new Set(s.post.regionals.map(ev => ev.seeds[0])), lost = new Set();
  for (let guard = 0; guard < 2000; guard++) {
    LG.simGames(s, () => false);
    const g = s.games.filter(x => x.type === 'regional' && !ST.isFinal(x)).sort((a, b) => a.week - b.week || a.order - b.order || a.id - b.id)[0];
    if (!g) break;
    const top = [g.home, g.away].find(t => tops.has(t) && !lost.has(t));
    LG.applyResult(g, LG.simResult(s, g));
    if (top && ST.winnerOf(g) === top) { // turn the score around
      for (const [h, a] of [['homeR', 'awayR'], ['homeLine', 'awayLine'], ['homeH', 'awayH'], ['homeE', 'awayE']]) [g[h], g[a]] = [g[a], g[h]];
      if (g.pk) g.pk = { home: g.pk.away, away: g.pk.home };
    }
    if (top) lost.add(top);
  }
  LG.simGames(s, () => true, { autoLock: true });
  let moved = 0;
  for (const ev of s.post.regionals) {
    if (ev.stageHost === ev.seeds[0]) continue;
    moved++;
    assert.ok(ev.name.startsWith(ev.stageHost) || ev.name.startsWith(s.teams[ev.stageHost].city.split(",")[0]), `${ev.name} named for ${ev.stageHost}`);
    for (const g of s.games.filter(x => x.event === ev.id)) assert.ok(g.label.startsWith(`${ev.name} · `), g.label);
  }
  assert.equal(moved, s.post.regionals.length, 'every region moved');
  console.log(`  renamed after upsets ok (${s.post.regionals.map(e => e.name).join(', ')})`);
}

// Custom brackets with home fields, series and re-seeding (the owner's ask,
// Dec. 2026): first round at the higher seed's field, re-seeded best-of-three
// semifinals, then the final at the host site.
{ const LG = await import('../js/league.js'), CB = await import('../js/custom-bracket.js'), ST = await import('../js/standings.js');
  const L = LG.newLeague({ side: 'women' }), s = LG.currentSeason(L);
  const confs = [...new Set(Object.values(s.teams).map(t => t.conference))].map(c => [c, Object.values(s.teams).filter(t => t.conference === c).length]).sort((a, b) => b[1] - a[1]);
  const conf = confs[0][0], n = Math.min(8, confs[0][1]);
  const br = CB.finish({ ...CB.singleElimTemplate({ teams: n, reseed: true, best: [1, 3, 1], sites: ['home'] }), id: 'b-ser' }, 'Series');
  assert.deepEqual(CB.validate(br).errors, []);
  s.settings.customBrackets = { [br.id]: br }; s.settings.confFormat = { ...(s.settings.confFormat || {}), [conf]: 'custom:b-ser' };
  LG.simGames(s, g => g.type === 'regular');
  LG.simGames(s, g => g.type === 'conf');
  const ev = s.post.confT[conf], games = s.games.filter(g => g.event === ev.id), seedOf = t => ev.seeds.indexOf(t);
  assert.ok(ev.champion, 'a champion');
  const r1 = games.filter(g => /^R1-/.test(g.node));
  for (const g of r1) assert.ok(!g.neutral && seedOf(g.home) < seedOf(g.away), 'first round at the higher seed\'s field');
  const sf = games.filter(g => /^R2-/.test(g.node));
  for (const k of [...new Set(ev.nodes.filter(x => x.series).map(x => x.series))]) {
    const sg = games.filter(g => ev.nodes.find(x => x.key === g.node)?.series === k), w = {};
    sg.forEach(g => (w[ST.winnerOf(g)] = (w[ST.winnerOf(g)] || 0) + 1));
    assert.equal(Math.max(...Object.values(w)), 2, `${k}: best of three`);
    assert.equal(sg.length, Object.keys(w).length === 1 ? 2 : 3, `${k}: game 3 only after a split`);
  }
  if (n === 8 && sf.length) {
    const left = r1.map(g => ST.winnerOf(g)).sort((a, b) => seedOf(a) - seedOf(b));
    const g1 = sf.find(g => g.node === 'R2-1-G1');
    assert.deepEqual([g1.home, g1.away].sort((a, b) => seedOf(a) - seedOf(b)), [left[0], left[3]], 're-seeded: best left v worst left');
  }
  console.log('  custom brackets with series, re-seeding and home fields ok');
}

// Teams with the same poll points share a rank (the owner's ask, Dec. 2026).
{ const P = await import('../js/polls.js');
  const poll = { ranks: [['A', 100], ['B', 90], ['C', 90], ['D', 80], ['E', 80], ['F', 80], ['G', 70]].map(([team, pts]) => ({ team, pts })) };
  assert.deepEqual(P.pollTies(poll.ranks).map(P.tieLabel), ['1', 'T-2', 'T-2', 'T-4', 'T-4', 'T-4', '7']);
  assert.deepEqual(P.pollRankMap(poll), { A: 1, B: 2, C: 2, D: 4, E: 4, F: 4, G: 7 });
  console.log('  tied poll ranks ok');
}
