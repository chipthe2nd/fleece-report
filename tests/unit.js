// Unit tests for audit findings #3, #6, #8. Zero dependencies.
//   node --test tests/unit.js
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const F = require('../site/fetch.js');
const S = require('../site/scoring.js');

// ---------------------------------------------------------------- #3
test('#3 dedupeTrades keeps distinct pick-only and FAAB-only trades in the same week', () => {
  const pickA = {
    id: 'pA', week: 4, created: 100, adds: null, drops: null, faab: [],
    picks: [{ season: '2025', round: 1, roster_id: 3, previous_owner_id: 3, owner_id: 5 }],
  };
  const pickB = {
    id: 'pB', week: 4, created: 200, adds: null, drops: null, faab: [],
    picks: [{ season: '2025', round: 2, roster_id: 6, previous_owner_id: 6, owner_id: 7 }],
  };
  const faabA = {
    id: 'fA', week: 4, created: 300, adds: null, drops: null, picks: [],
    faab: [{ sender: 1, receiver: 2, amount: 10 }],
  };
  const faabB = {
    id: 'fB', week: 4, created: 400, adds: null, drops: null, picks: [],
    faab: [{ sender: 8, receiver: 9, amount: 25 }],
  };
  const { trades, dropped } = F.dedupeTrades([pickA, pickB, faabA, faabB]);
  assert.deepEqual(dropped, []);
  assert.deepEqual(trades.map((t) => t.id).sort(), ['fA', 'fB', 'pA', 'pB']);
});

test('#3 dedupeTrades still collapses a true duplicate (same picks, same FAAB)', () => {
  const base = {
    week: 4, adds: { 10: 2 }, drops: { 10: 1 },
    faab: [{ sender: 2, receiver: 1, amount: 5 }],
    picks: [{ season: '2025', round: 1, roster_id: 2, previous_owner_id: 2, owner_id: 1 }],
  };
  const { trades, dropped } = F.dedupeTrades([
    { ...base, id: 'old', created: 1 },
    { ...base, id: 'new', created: 2 },
  ]);
  assert.deepEqual(trades.map((t) => t.id), ['new']);
  assert.deepEqual(dropped, ['old']);
});

// ---------------------------------------------------------------- #8
function pickOnlyDataset(pick, extra) {
  const maxWeek = 4;
  const pts = {}, played = {}, pos = {}, ownership = {};
  // A handful of rostered QBs so baselines and the pick curve fallback exist.
  for (let i = 1; i <= 6; i++) {
    const pid = `q${i}`;
    pos[pid] = 'QB';
    pts[pid] = {}; played[pid] = {};
    for (let w = 1; w <= maxWeek; w++) { pts[pid][w] = 10 + i; played[pid][w] = true; }
    ownership[pid] = [[((i - 1) % 2) + 1, 1, maxWeek, 'season']];
  }
  return {
    meta: {
      maxWeek, playoffWeekStart: 15, numTeams: 2, season: '2024',
      rosterPositions: ['QB', 'BN'], waiverBudget: 100,
    },
    pts, played, pos, ownership,
    trades: [{ id: 't1', week: 2, created: 1, assets: [], released: [], faab: [], picks: [pick] }],
    matchups: [], draftPicks: [], rosterOwner: { 1: 'u1', 2: 'u2' }, bracketAlive: {},
    ...(extra || {}),
  };
}

test('#8 analyze: pick with from=null falls back to original and stays zero-sum', () => {
  const ds = pickOnlyDataset({ season: '2025', round: 1, original: 2, from: null, to: 1 });
  const an = S.analyze(ds);
  const t = an.trades.find((x) => x.id === 't1');
  assert.ok(t, 'trade t1 graded');
  const byRid = Object.fromEntries(t.sides.map((s) => [s.rosterId, s]));
  assert.ok(byRid[1] && byRid[2], 'both rosters appear as sides');
  assert.ok(byRid[1].net > 0, 'receiver gains');
  const sum = t.sides.reduce((a, s) => a + s.net, 0);
  assert.ok(Math.abs(sum) < 1e-9, `net sums to 0, got ${sum}`);
  // The resolved sender is stored as `from`, so the sender's card lists it.
  assert.equal(t.picks[0].from, 2);
  assert.equal(byRid[2].picksSent.length, 1);
  assert.equal(byRid[2].picksSent[0].from, 2);
  assert.equal(byRid[1].picks.length, 1);
});

test('#8 analyze: pick whose fallback sender equals receiver is not scored', () => {
  const ds = pickOnlyDataset({ season: '2025', round: 1, original: 1, from: undefined, to: 1 });
  const an = S.analyze(ds);
  const t = an.trades.find((x) => x.id === 't1');
  const sum = (t ? t.sides : []).reduce((a, s) => a + s.net, 0);
  assert.ok(Math.abs(sum) < 1e-9, `net sums to 0, got ${sum}`);
  for (const s of t ? t.sides : []) assert.equal(s.net, 0);
});

// ---------------------------------------------------------------- #6
test('#6 buildOwnership: Week 0 offseason trade emits no inverted span', () => {
  const txs = [{
    id: 'x', type: 'trade', status: 'complete', created: 1, week: 0,
    adds: { p1: 2 }, drops: { p1: 1 },
  }];
  const own = F.buildOwnership(txs, { 2: ['p1'] }, 17);
  for (const s of own.p1 || []) {
    assert.ok(s[1] <= s[2], `inverted span ${JSON.stringify(s)}`);
  }
  assert.ok(!(own.p1 || []).some((s) => s[0] === 1 && s[1] === 1 && s[2] === 0),
    'no [1, 1, 0] span for the sending roster');
  assert.ok((own.p1 || []).some((s) => s[0] === 2 && s[2] === 17), 'receiver holds through season');
});

test('#6 heldWeeks / playerDetail: Week 0 adds no phantom week or missed game', () => {
  const maxWeek = 3;
  const ownership = { p1: [[2, 0, maxWeek, 'season']] };
  const weeks = S.heldWeeks(ownership, 'p1', 2, 0, maxWeek);
  assert.deepEqual(weeks, [1, 2, 3]);
  assert.ok(!weeks.includes(0));

  const pts = { p1: { 1: 20, 2: 20, 3: 20 } };
  const played = { p1: { 1: true, 2: true, 3: true } };
  const base = {};
  for (let w = 1; w <= maxWeek; w++) base[`${w}|QB`] = 10;
  const ctx = {
    ownership, pts, played, pos: { p1: 'QB' }, base, maxWeek, playoffStart: 15,
    startedBy: {}, bracketAlive: {}, trades: [], season: '2024',
  };
  const d = S.playerDetail('p1', 2, 0, ctx);
  assert.equal(d.missed, 0);
  assert.equal(d.weeks, 3);
  assert.equal(d.played, 3);
});

// ---------------------------------------------------------------- #2
test('#2 buildOwnership records how each window started', () => {
  const txs = [
    { type: 'trade', status: 'complete', created: 1, week: 3, adds: { p1: 2 }, drops: { p1: 1 } },
    { type: 'waiver', status: 'complete', created: 2, week: 4, adds: { p2: 3 }, drops: null },
    { type: 'free_agent', status: 'complete', created: 3, week: 5, adds: { p3: 4 }, drops: null },
  ];
  const own = F.buildOwnership(txs, { 2: ['p1'], 3: ['p2'], 4: ['p3'], 5: ['p4'] }, 17);
  assert.deepEqual(own.p1, [[1, 1, 3, 'trade', 'initial'], [2, 3, 17, 'season', 'trade']]);
  assert.deepEqual(own.p2, [[3, 4, 17, 'season', 'waiver']]);
  assert.deepEqual(own.p3, [[4, 5, 17, 'season', 'free_agent']]);
  assert.deepEqual(own.p4, [[5, 1, 17, 'season', 'initial']]);
});

// A small QB world: baseline 10 every week, playoffs out of range.
function qbCtx(maxWeek, players) {
  const pts = {}, played = {}, pos = {}, base = {};
  for (let w = 1; w <= maxWeek; w++) base[`${w}|QB`] = 10;
  for (const [pid, perWeek] of Object.entries(players)) {
    pos[pid] = 'QB'; pts[pid] = {}; played[pid] = {};
    for (let w = 1; w <= maxWeek; w++) { pts[pid][w] = perWeek; played[pid][w] = true; }
  }
  return { pts, played, pos, base, maxWeek, playoffStart: 99, startedBy: {}, bracketAlive: {}, season: '2024' };
}

test('#2 faabAnchor ignores traded-in windows; only waiver/FA pickups count', () => {
  const ctx = qbCtx(10, { star: 40, pickup: 15 });
  ctx.ownership = {
    star: [[1, 1, 4, 'trade', 'initial'], [2, 5, 10, 'season', 'trade']],
    pickup: [[3, 5, 10, 'season', 'waiver']],
  };
  // pickup: (15 - 10) x 6 weeks = 30. The traded star must not count.
  assert.equal(S.faabAnchor(ctx), 30);
});

// ---------------------------------------------------------------- #7
function chainCtx(nextTrade) {
  const ctx = qbCtx(10, { p1: 11, p2: 30 });
  ctx.ownership = {
    p1: [[1, 1, 3, 'trade', 'initial'], [2, 3, 3, 'trade', 'trade'], [3, 3, 10, 'season', 'trade']],
    p2: [[3, 1, 3, 'trade', 'initial'], [2, 3, 10, 'season', 'trade']],
  };
  ctx.trades = [
    { id: 'T1', week: 3, created: 100, assets: [{ pid: 'p1', from: 1, to: 2 }], picks: [], faab: [] },
    nextTrade,
  ];
  ctx.faabAnchor = 40; ctx.waiverBudget = 100; ctx.numTeams = 10;
  ctx.pickCurve = S.fitPickCurve([], ctx);
  ctx.pickIndex = { picks: [], slotToRoster: null };
  return ctx;
}

test('#7 chainedValue follows a same-week flip by created timestamp', () => {
  const ctx = chainCtx({ id: 'T2', week: 3, created: 200,
    assets: [{ pid: 'p1', from: 2, to: 3 }, { pid: 'p2', from: 3, to: 2 }], picks: [], faab: [] });
  // direct: p1 held week 3 only = 1. Downstream: p2 held 3..10 = 20 x 8 = 160.
  assert.equal(S.chainedValue('p1', 2, 3, ctx, 0, 100), 1 + 160);
});

test('#7 chainedValue picks the EARLIEST later trade by created', () => {
  const later = { id: 'T3', week: 3, created: 300,
    assets: [{ pid: 'p1', from: 2, to: 3 }], picks: [], faab: [{ sender: 3, receiver: 2, amount: 100 }] };
  const ctx = chainCtx({ id: 'T2', week: 3, created: 200,
    assets: [{ pid: 'p1', from: 2, to: 3 }], picks: [], faab: [{ sender: 3, receiver: 2, amount: 50 }] });
  ctx.trades.push(later);
  // T2 (created 200) comes first: $50 of a $100 budget x anchor 40 = 20.
  assert.equal(S.chainedValue('p1', 2, 3, ctx, 0, 100), 1 + 20);
});

test('#7 chainedValue counts picks received in the flip', () => {
  const ctx = chainCtx({ id: 'T2', week: 3, created: 200,
    assets: [{ pid: 'p1', from: 2, to: 3 }], faab: [],
    picks: [{ season: '2099', round: 1, original: 3, from: 3, to: 2 }] });
  assert.ok(S.chainedValue('p1', 2, 3, ctx, 0, 100) > 1, 'future pick adds value downstream');
});

// ---------------------------------------------------------------- #1
const samePick = { season: '2024', round: 1, original: 2, from: 2, to: 1 };
const findPick = (an) => an.trades.find((x) => x.id === 't1').picks[0];

test('#1 same-season pick resolves to the receiver\'s actual selection, not the round midpoint', () => {
  const ds = pickOnlyDataset(samePick, {
    draftPicks: [
      { round: 1, pickNo: 1, draftSlot: 1, pid: 'q6', rosterId: 2 },
      { round: 1, pickNo: 2, draftSlot: 2, pid: 'q5', rosterId: 1 },
    ],
  });
  const d = findPick(S.analyze(ds));
  assert.equal(d.resolved, true);
  assert.equal(d.pid, 'q5');
});

test('#1 receiver with two picks in the round: slot_to_roster_id picks the original owner\'s slot', () => {
  const ds = pickOnlyDataset(samePick, {
    draft: { slotToRoster: { 1: 1, 2: 2 } },
    draftPicks: [
      { round: 1, pickNo: 1, draftSlot: 1, pid: 'q6', rosterId: 1 },
      { round: 1, pickNo: 2, draftSlot: 2, pid: 'q5', rosterId: 1 },
    ],
  });
  const d = findPick(S.analyze(ds));
  assert.equal(d.resolved, true);
  assert.equal(d.pid, 'q5');
});

test('#1 no exact match falls back to the discounted curve, unresolved', () => {
  const ds = pickOnlyDataset(samePick, {
    draftPicks: [{ round: 1, pickNo: 1, draftSlot: 1, pid: 'q6', rosterId: 2 }],
  });
  const d = findPick(S.analyze(ds));
  assert.equal(d.resolved, false);
  assert.equal(d.pid, null);
  assert.ok(d.value > 0);
});

test('#1 two candidates and no slot map stays unresolved', () => {
  const ds = pickOnlyDataset(samePick, {
    draftPicks: [
      { round: 1, pickNo: 1, draftSlot: 1, pid: 'q6', rosterId: 1 },
      { round: 1, pickNo: 2, draftSlot: 2, pid: 'q5', rosterId: 1 },
    ],
  });
  assert.equal(findPick(S.analyze(ds)).resolved, false);
});
