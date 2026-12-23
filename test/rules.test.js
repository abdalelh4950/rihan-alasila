'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { scoreBet, sanitizeAlloc } = require('../src/scoring');
const G = require('../src/game');

const S = { bonusEnabled: true, bonusMode: 'min', bonusValue: 20 };

test('spec example: 50 on correct + 50 on wrong => 50', () => {
  const r = scoreBet(100, [50, 50, 0, 0], [0], S);
  assert.equal(r.after, 50); assert.equal(r.lost, 50); assert.equal(r.bonus, 0);
});

test('spec example: 50/30/20/0 with A correct keeps 50', () => {
  assert.equal(scoreBet(100, [50, 30, 20, 0], [0], S).after, 50);
});

test('spec bonus example: 60 + 30 correct, 10 wrong => 120', () => {
  const r = scoreBet(100, [60, 30, 10, 0], [0, 1], S);
  assert.deepEqual([r.kept, r.lost, r.bonus, r.after], [90, 10, 30, 120]);
  assert.equal(r.hitAll, true);
});

test('only one of two correct answers: keep points, no bonus', () => {
  const r = scoreBet(100, [70, 0, 30, 0], [0, 1], S);
  assert.deepEqual([r.bonus, r.after], [0, 70]);
});

test('bonus disabled', () => {
  assert.equal(scoreBet(100, [60, 30, 10, 0], [0, 1], { ...S, bonusEnabled: false }).after, 90);
});

test('bonus fixed and percent modes', () => {
  assert.equal(scoreBet(100, [60, 30, 10, 0], [0, 1], { bonusEnabled: true, bonusMode: 'fixed', bonusValue: 25 }).after, 115);
  assert.equal(scoreBet(100, [60, 30, 10, 0], [0, 1], { bonusEnabled: true, bonusMode: 'percent', bonusValue: 50 }).after, 135);
});

test('unallocated points stay in the balance', () => {
  assert.equal(scoreBet(100, [0, 40, 0, 0], [0], S).after, 60);
});

test('all on wrong => 0', () => {
  assert.equal(scoreBet(100, [0, 100, 0, 0], [0], S).after, 0);
});

test('alloc validation', () => {
  assert.equal(sanitizeAlloc([1, 2, 3], 4), null);
  assert.equal(sanitizeAlloc([1, -2, 3, 0], 4), null);
  assert.equal(sanitizeAlloc([1.5, 2, 3, 0], 4), null);
  assert.deepEqual(sanitizeAlloc(['5', 2, 3, 0], 4), [5, 2, 3, 0]);
});

function setup(n = 3, patch = {}) {
  const room = G.createRoom();
  G.updateSettings(room, patch);
  for (let i = 0; i < 8; i++) G.addQuestion(room, { text: 'Q' + i, options: ['a', 'b', 'c', 'd'], correct: i % 2 ? [0, 1] : [0] });
  const ps = [];
  for (let i = 0; i < n; i++) ps.push(G.joinPlayer(room, 'P' + i).player);
  assert.equal(G.startGame(room).ok, true);
  return { room, ps };
}
const play = (room, bets) => {
  assert.equal(G.nextQuestion(room).ok, true);
  for (const [p, a] of bets) { const r = G.submitBet(room, p.id, a); assert.equal(r.ok, true, r.error); }
  return G.reveal(room);
};

test('bets cannot exceed balance, cannot be changed, need points', () => {
  const { room, ps } = setup(2);
  G.nextQuestion(room);
  assert.ok(G.submitBet(room, ps[0].id, [60, 50, 0, 0]).error);
  assert.ok(G.submitBet(room, ps[0].id, [0, 0, 0, 0]).error);
  assert.ok(G.submitBet(room, ps[0].id, [10, 0, 0]).error);
  assert.equal(G.submitBet(room, ps[0].id, [60, 40, 0, 0]).ok, true);
  assert.ok(G.submitBet(room, ps[0].id, [100, 0, 0, 0]).error);
});

test('OUT at zero, excluded from next question, revive works', () => {
  const { room, ps } = setup(3, { lastStanding: false });
  play(room, [[ps[0], [0, 100, 0, 0]], [ps[1], [100, 0, 0, 0]], [ps[2], [50, 0, 0, 0]]]);
  assert.equal(ps[0].score, 0); assert.equal(ps[0].out, true);
  assert.equal(G.status(room, ps[0]), 'out');
  G.nextQuestion(room);
  assert.ok(G.submitBet(room, ps[0].id, [1, 0, 0, 0]).error);
  G.reveal(room);
  const v = G.playerView(room, ps[0].id);
  assert.equal(v.me.status, 'out');
  assert.ok(v.board === null || v.board.some(p => p.id === ps[0].id));
  assert.equal(G.revive(room, ps[0].id).ok, true);
  assert.equal(ps[0].score, room.settings.reviveScore);
  assert.equal(G.status(room, ps[0]), 'active');
});

test('revive can be disabled', () => {
  const { room, ps } = setup(3, { allowRevive: false, lastStanding: false });
  play(room, [[ps[0], [0, 100, 0, 0]]]);
  assert.ok(G.revive(room, ps[0].id).error);
});

test('participation limit', () => {
  const { room, ps } = setup(2, { limitEnabled: true, limitCount: 2, endMode: 'manual' });
  play(room, [[ps[0], [10, 0, 0, 0]]]);
  play(room, [[ps[0], [10, 0, 0, 0]]]);
  assert.equal(G.status(room, ps[0]), 'exhausted');
  G.nextQuestion(room);
  assert.match(G.submitBet(room, ps[0].id, [10, 0, 0, 0]).error, /استنفدت/);
  assert.equal(G.submitBet(room, ps[1].id, [10, 0, 0, 0]).ok, true);
  assert.equal(G.playerView(room, ps[0].id).canAnswer, false);
});

test('a question without a bet does not consume a participation', () => {
  const { room, ps } = setup(2, { limitEnabled: true, limitCount: 1 });
  play(room, [[ps[1], [10, 0, 0, 0]]]);
  assert.equal(ps[0].participations, 0);
  assert.equal(G.status(room, ps[0]), 'active');
});

test('last player standing ends the game and wins', () => {
  const { room, ps } = setup(3);
  const r = play(room, [[ps[0], [0, 100, 0, 0]], [ps[1], [0, 0, 100, 0]], [ps[2], [10, 0, 0, 0]]]);
  assert.deepEqual(r.finish, { reason: 'last', winnerId: ps[2].id });
  G.endGame(room);
  assert.equal(room.phase, 'ended'); assert.equal(room.winnerId, ps[2].id);
});

test('fixed question count ends the round', () => {
  const { room, ps } = setup(2, { endMode: 'count', questionCount: 2 });
  assert.equal(play(room, [[ps[0], [10, 0, 0, 0]]]).finish, null);
  assert.equal(play(room, [[ps[0], [10, 0, 0, 0]]]).finish.reason, 'count');
});

test('allOut mode ends when everybody is out', () => {
  const { room, ps } = setup(2, { endMode: 'allOut', lastStanding: false });
  const r = play(room, [[ps[0], [0, 100, 0, 0]], [ps[1], [0, 100, 0, 0]]]);
  assert.equal(r.finish.reason, 'allOut');
});

test('answers hidden from players until reveal; host sees them', () => {
  const { room, ps } = setup(2);
  G.nextQuestion(room);
  G.submitBet(room, ps[0].id, [10, 0, 0, 0]);
  const pv = G.playerView(room, ps[1].id);
  assert.equal(pv.question.correct, null);
  assert.equal(pv.dist, null);
  assert.equal(JSON.stringify(pv).includes(ps[0].token), false);
  assert.equal('bets' in pv, false);
  assert.deepEqual(G.hostView(room).question.correct, [0]);
  G.reveal(room);
  assert.deepEqual(G.playerView(room, ps[1].id).question.correct, [0]);
});

test('pause / resume keeps remaining time', () => {
  const { room } = setup(1);
  G.nextQuestion(room, null, 1000);
  G.pause(room, 11000);
  assert.equal(room.current.remainingMs, 20000);
  assert.ok(G.submitBet(room, Object.keys(room.players)[0], [1, 0, 0, 0]).error);
  G.resume(room, 50000);
  assert.equal(room.current.endsAt, 70000);
});

test('duplicate names rejected, token resumes the same player', () => {
  const room = G.createRoom();
  const a = G.joinPlayer(room, 'سارة').player;
  assert.ok(G.joinPlayer(room, 'سارة').error);
  assert.equal(G.joinPlayer(room, '', a.token).player.id, a.id);
});
