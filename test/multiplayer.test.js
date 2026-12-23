'use strict';
// End-to-end: real server + many socket clients at the same time.
const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('os');
const fs = require('fs');
const path = require('path');
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'quiz-'));
process.env.AUTO_END_DELAY = '300';
const { io: connect } = require('socket.io-client');
const { server, rooms } = require('../server');

let base;
const wait = ms => new Promise(r => setTimeout(r, ms));
const emit = (s, ev, d) => new Promise(r => s.emit(ev, d, r));
function client() {
  const s = connect(base, { transports: ['websocket'], forceNew: true });
  s.last = null;
  s.on('state', st => { s.last = st; });
  return new Promise(r => s.on('connect', () => r(s)));
}
const until = async (fn, ms = 3000) => { const t = Date.now(); while (!fn()) { if (Date.now() - t > ms) throw new Error('timeout'); await wait(20); } };

test.before(() => new Promise(r => server.listen(0, () => { base = 'http://localhost:' + server.address().port; r(); })));
test.after(() => { server.close(); setTimeout(() => process.exit(0), 50); });

test('full game with 12 simultaneous players', async () => {
  const res = await fetch(base + '/api/rooms', { method: 'POST' }).then(r => r.json());
  assert.match(res.id, /^[A-Z0-9]{6}$/);

  // wrong host key refused
  const bad = await client();
  assert.ok((await emit(bad, 'host:join', { room: res.id, key: 'nope' })).error);
  bad.close();

  const host = await client();
  assert.equal((await emit(host, 'host:join', { room: res.id, key: res.key })).ok, true);
  const act = (type, payload) => emit(host, 'host:act', { type, payload });
  assert.equal((await act('settings', { questionCount: 3, endMode: 'count', defaultTime: 20 })).ok, true);
  assert.equal((await act('addQuestions', [
    { text: 'Q1', options: ['a', 'b', 'c', 'd'], correct: [0] },
    { text: 'Q2', options: ['a', 'b', 'c', 'd'], correct: [1, 2] },
    { text: 'Q3', options: ['a', 'b', 'c', 'd'], correct: [3], time: 5 },
  ])).added, 3);

  // 12 players join at once
  const players = await Promise.all(Array.from({ length: 12 }, () => client()));
  const joins = await Promise.all(players.map((p, i) => emit(p, 'player:join', { room: res.id, name: 'لاعب ' + (i + 1) })));
  joins.forEach(j => assert.equal(j.ok, true, j.error));
  await until(() => host.last && host.last.board.length === 12);

  // a player cannot use host actions
  assert.ok((await emit(players[0], 'host:act', { type: 'reveal' })).error);

  assert.equal((await act('start')).ok, true);
  assert.equal((await act('next')).ok, true);
  await until(() => players.every(p => p.last && p.last.phase === 'question'));
  assert.equal(players[0].last.question.correct, null, 'answer must be hidden');

  // cheating attempts
  assert.ok((await emit(players[0], 'player:bet', { alloc: [500, 0, 0, 0] })).error);
  await wait(320);
  assert.ok((await emit(players[0], 'player:bet', { alloc: [-50, 150, 0, 0] })).error);
  await wait(320);

  // everybody bets simultaneously: odd players all-in on wrong answer => OUT
  const bets = await Promise.all(players.map((p, i) => emit(p, 'player:bet', { alloc: i % 2 ? [0, 100, 0, 0] : [60, 40, 0, 0] })));
  bets.forEach(b => assert.equal(b.ok, true, b.error));
  await wait(320);
  assert.ok((await emit(players[0], 'player:bet', { alloc: [100, 0, 0, 0] })).error, 'cannot change after confirm');
  // all answered -> question locks automatically
  await until(() => host.last.phase === 'locked');
  assert.equal((await act('reveal')).ok, true);
  await until(() => players.every(p => p.last.phase === 'reveal'));
  assert.equal(players[0].last.me.score, 60);
  assert.equal(players[1].last.me.score, 0);
  assert.equal(players[1].last.me.status, 'out');
  assert.equal(players[1].last.myResult.out, true);

  // reconnect with token restores the same player and score
  const tok = joins[0].token;
  players[0].close();
  const again = await client();
  const rj = await emit(again, 'player:join', { room: res.id, token: tok });
  assert.equal(rj.pid, joins[0].pid);
  await until(() => again.last);
  assert.equal(again.last.me.score, 60);
  players[0] = again;

  // Q2: double answer + bonus; OUT player is blocked
  assert.equal((await act('next')).ok, true);
  await until(() => players.every(p => p.last.phase === 'question'));
  assert.equal(players[1].last.canAnswer, false);
  assert.match((await emit(players[1], 'player:bet', { alloc: [0, 10, 0, 0] })).error, /OUT/);
  assert.equal((await emit(players[0], 'player:bet', { alloc: [0, 30, 20, 10] })).ok, true); // 50 correct, 10 wrong, bonus 20
  // host revives an OUT player mid-game
  assert.equal((await act('revive', { id: joins[1].pid })).ok, true);
  await act('lock');
  await act('reveal');
  await until(() => players[0].last.phase === 'reveal');
  assert.equal(players[0].last.myResult.bonus, 20);
  assert.equal(players[0].last.me.score, 70);
  assert.equal(players[1].last.me.status, 'active');

  // Q3: timer of 5s runs out by itself
  assert.equal((await act('next')).ok, true);
  await until(() => host.last.phase === 'locked', 7000);
  await act('reveal');
  // third question reached the configured count -> automatic final screen
  await until(() => players.every(p => p.last.phase === 'ended'), 3000);
  const fin = players[0].last;
  assert.equal(fin.endReason, 'count');
  assert.equal(fin.board.length, 12);
  assert.ok(fin.winnerId);

  // persistence: data is on disk
  await wait(600);
  const saved = JSON.parse(fs.readFileSync(path.join(process.env.DATA_DIR, 'rooms.json'), 'utf8'));
  assert.equal(saved.find(r => r.id === res.id).phase, 'ended');
  players.concat(host).forEach(s => s.close());
});
