(function () {
'use strict';
const isNode = typeof module !== 'undefined' && typeof require !== 'undefined';
const { scoreBet, sanitizeAlloc } = isNode ? require('./scoring') : window.Scoring;
const randBytes = n => isNode ? [...require('crypto').randomBytes(n)] : [...crypto.getRandomValues(new Uint8Array(n))];
const hex = n => randBytes(n).map(b => b.toString(16).padStart(2, '0')).join('');

const ALPHA = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const token = () => hex(18);
const roomCode = () => Array.from(randBytes(6), b => ALPHA[b % ALPHA.length]).join('');
const MAX_PLAYERS = 300;

const DEFAULTS = Object.freeze({
  startScore: 100,
  numOptions: 4,
  maxCorrect: 2,
  defaultTime: 30,
  bonusEnabled: true,
  bonusMode: 'min',        // min | fixed | percent
  bonusValue: 20,
  limitEnabled: false,
  limitCount: 3,
  endMode: 'count',        // count | allOut | manual
  questionCount: 10,
  lastStanding: true,
  allowRevive: true,
  reviveScore: 100,
  autoReveal: false,
  lateJoin: true,
  autoBoard: false,        // show leaderboard to players automatically after each reveal
});

function clampInt(v, lo, hi, def) {
  const n = Math.round(Number(v));
  if (!Number.isFinite(n)) return def;
  return Math.min(hi, Math.max(lo, n));
}

function createRoom(existingIds = new Set()) {
  let id;
  do { id = roomCode(); } while (existingIds.has(id));
  const now = Date.now();
  return {
    id, hostKey: token(), createdAt: now, updatedAt: now,
    settings: { ...DEFAULTS },
    questions: [],
    players: {},
    phase: 'lobby',          // lobby | ready | question | locked | reveal | ended
    paused: false,
    current: null,
    used: [],
    asked: 0,
    showBoard: false,
    finish: null,            // {reason, at} pending automatic end
    endedAt: null,
    endReason: null,
    winnerId: null,
  };
}

/* ---------- helpers ---------- */
function status(room, p) {
  if (p.out) return 'out';
  if (room.settings.limitEnabled && p.participations >= room.settings.limitCount) return 'exhausted';
  return 'active';
}
function playersArr(room) { return Object.values(room.players); }
function ranking(room) {
  return playersArr(room).sort((a, b) =>
    b.score - a.score || b.correct - a.correct || a.wrong - b.wrong || a.joinedAt - b.joinedAt);
}
function findQ(room, qid) { return room.questions.find(q => q.id === qid); }
function qTime(room, q) { return (q.time || room.settings.defaultTime) * 1000; }

/* ---------- settings & questions ---------- */
function updateSettings(room, patch) {
  if (!patch || typeof patch !== 'object') return { error: 'بيانات غير صالحة' };
  const s = { ...room.settings };
  const ints = {
    startScore: [1, 1000000], numOptions: [2, 6], maxCorrect: [1, 5], defaultTime: [5, 600],
    bonusValue: [0, 1000000], limitCount: [1, 1000], questionCount: [1, 500], reviveScore: [1, 1000000],
  };
  for (const [k, [lo, hi]] of Object.entries(ints)) if (k in patch) s[k] = clampInt(patch[k], lo, hi, s[k]);
  for (const k of ['bonusEnabled', 'limitEnabled', 'lastStanding', 'allowRevive', 'autoReveal', 'lateJoin', 'autoBoard'])
    if (k in patch) s[k] = !!patch[k];
  if (['min', 'fixed', 'percent'].includes(patch.bonusMode)) s.bonusMode = patch.bonusMode;
  if (['count', 'allOut', 'manual'].includes(patch.endMode)) s.endMode = patch.endMode;
  s.maxCorrect = Math.min(s.maxCorrect, s.numOptions - 1);
  // start score can only change before the game starts; apply it to everyone in the lobby
  if (room.phase !== 'lobby') s.startScore = room.settings.startScore;
  else if (s.startScore !== room.settings.startScore) playersArr(room).forEach(p => { p.score = s.startScore; });
  room.settings = s;
  return { ok: true };
}

function validateQuestion(room, q) {
  if (!q || typeof q !== 'object') return { error: 'بيانات السؤال غير صالحة' };
  const text = String(q.text || '').trim().slice(0, 400);
  if (!text) return { error: 'اكتب نص السؤال' };
  if (!Array.isArray(q.options)) return { error: 'الخيارات غير صالحة' };
  const options = q.options.map(o => String(o || '').trim().slice(0, 160));
  if (options.length < 2 || options.length > 6) return { error: 'عدد الخيارات يجب أن يكون بين 2 و6' };
  if (options.some(o => !o)) return { error: 'املأ جميع الخيارات' };
  const correct = [...new Set((q.correct || []).map(Number))].filter(i => Number.isInteger(i) && i >= 0 && i < options.length).sort();
  if (!correct.length) return { error: 'حدد إجابة صحيحة واحدة على الأقل' };
  if (correct.length > room.settings.maxCorrect) return { error: `الحد الأعلى للإجابات الصحيحة ${room.settings.maxCorrect}` };
  if (correct.length >= options.length) return { error: 'يجب أن يبقى خيار خاطئ واحد على الأقل' };
  const time = q.time === null || q.time === '' || q.time === undefined ? null : clampInt(q.time, 5, 600, null);
  return { q: { text, options, correct, time } };
}

function addQuestion(room, data) {
  if (room.questions.length >= 500) return { error: 'وصلت للحد الأعلى للأسئلة' };
  const v = validateQuestion(room, data);
  if (v.error) return v;
  const q = { id: hex(5), ...v.q };
  room.questions.push(q);
  return { ok: true, id: q.id };
}
function editQuestion(room, data) {
  const q = findQ(room, data && data.id);
  if (!q) return { error: 'السؤال غير موجود' };
  if (room.current && room.current.qid === q.id && room.phase !== 'ended') return { error: 'لا يمكن تعديل السؤال المعروض الآن' };
  const v = validateQuestion(room, data);
  if (v.error) return v;
  Object.assign(q, v.q);
  return { ok: true };
}
function deleteQuestion(room, id) {
  if (room.current && room.current.qid === id && ['question', 'locked'].includes(room.phase)) return { error: 'لا يمكن حذف السؤال المعروض الآن' };
  const i = room.questions.findIndex(q => q.id === id);
  if (i < 0) return { error: 'السؤال غير موجود' };
  room.questions.splice(i, 1);
  return { ok: true };
}
function moveQuestion(room, id, dir) {
  const i = room.questions.findIndex(q => q.id === id);
  const j = i + (dir < 0 ? -1 : 1);
  if (i < 0 || j < 0 || j >= room.questions.length) return { ok: true };
  [room.questions[i], room.questions[j]] = [room.questions[j], room.questions[i]];
  return { ok: true };
}

/* ---------- players ---------- */
function joinPlayer(room, name, tok, fixedId) {
  if (tok) {
    const p = playersArr(room).find(x => x.token === tok);
    if (p) return { player: p, resumed: true };
  }
  name = String(name || '').replace(/\s+/g, ' ').trim().slice(0, 24);
  if (!name) return { error: 'اكتب اسمك' };
  if (room.phase === 'ended') return { error: 'انتهت هذه الجولة' };
  if (room.phase !== 'lobby' && !room.settings.lateJoin) return { error: 'بدأت اللعبة ولا يسمح الهوست بالدخول المتأخر' };
  if (playersArr(room).length >= MAX_PLAYERS) return { error: 'الغرفة ممتلئة' };
  if (playersArr(room).some(p => p.name.toLowerCase() === name.toLowerCase())) return { error: 'هذا الاسم مستخدم، اختر اسماً آخر' };
  const p = {
    id: fixedId || hex(5), token: token(), name, joinedAt: Date.now(),
    score: room.settings.startScore, participations: 0, correct: 0, wrong: 0, bonusTotal: 0,
    out: false, history: [],
  };
  room.players[p.id] = p;
  return { player: p };
}
function kick(room, pid) {
  if (!room.players[pid]) return { error: 'المتسابق غير موجود' };
  delete room.players[pid];
  if (room.current) {
    delete room.current.bets[pid];
    room.current.eligible = room.current.eligible.filter(x => x !== pid);
  }
  return { ok: true };
}
function revive(room, pid) {
  const p = room.players[pid];
  if (!p) return { error: 'المتسابق غير موجود' };
  if (!room.settings.allowRevive) return { error: 'إعادة المتسابقين معطلة في الإعدادات' };
  if (!p.out) return { error: 'المتسابق ليس خارج اللعبة' };
  if (room.phase === 'ended') return { error: 'انتهت الجولة' };
  p.out = false;
  p.score = room.settings.reviveScore;
  p.revived = (p.revived || 0) + 1;
  if (room.finish) room.finish = null; // a revive can cancel a pending automatic end
  return { ok: true };
}

/* ---------- flow ---------- */
function startGame(room) {
  if (room.phase !== 'lobby') return { error: 'اللعبة بدأت بالفعل' };
  if (!room.questions.length) return { error: 'أضف سؤالاً واحداً على الأقل' };
  room.phase = 'ready';
  room.asked = 0; room.used = []; room.current = null; room.showBoard = false;
  playersArr(room).forEach(p => { p.score = room.settings.startScore; });
  return { ok: true };
}

function nextQuestion(room, qid, now = Date.now()) {
  if (!['ready', 'reveal'].includes(room.phase)) return { error: 'لا يمكن عرض سؤال جديد الآن' };
  if (room.finish) return { error: 'الجولة انتهت، اعرض النتائج النهائية' };
  if (room.settings.endMode === 'count' && room.asked >= room.settings.questionCount) return { error: 'وصلت لعدد الأسئلة المحدد' };
  const q = qid ? findQ(room, qid) : room.questions.find(x => !room.used.includes(x.id));
  if (!q) return { error: 'لا توجد أسئلة متبقية، أضف أسئلة أو أنهِ الجولة' };
  const eligible = playersArr(room).filter(p => status(room, p) === 'active').map(p => p.id);
  const ms = qTime(room, q);
  room.current = {
    qid: q.id, number: room.asked + 1, startedAt: now, endsAt: now + ms, totalMs: ms,
    remainingMs: null, bets: {}, results: null, eligible,
  };
  if (!room.used.includes(q.id)) room.used.push(q.id);
  room.phase = 'question';
  room.paused = false;
  room.showBoard = false;
  return { ok: true, ms };
}

function submitBet(room, pid, alloc, now = Date.now()) {
  const p = room.players[pid];
  if (!p) return { error: 'لست مسجلاً في الغرفة' };
  if (room.phase !== 'question' || !room.current) return { error: 'لا يوجد سؤال مفتوح' };
  if (room.paused) return { error: 'اللعبة متوقفة مؤقتاً' };
  if (now > room.current.endsAt + 500) return { error: 'انتهى الوقت' };
  const st = status(room, p);
  if (st === 'out') return { error: 'أنت خارج اللعبة (OUT)' };
  if (st === 'exhausted') return { error: 'استنفدت عدد مشاركاتك' };
  if (!room.current.eligible.includes(pid)) {
    // late joiner or revived mid-question: allow if active
    room.current.eligible.push(pid);
  }
  if (room.current.bets[pid]) return { error: 'تم تأكيد إجابتك مسبقاً ولا يمكن تعديلها' };
  const q = findQ(room, room.current.qid);
  const a = sanitizeAlloc(alloc, q.options.length);
  if (!a) return { error: 'توزيع النقاط غير صالح' };
  const total = a.reduce((x, y) => x + y, 0);
  if (total <= 0) return { error: 'ضع نقاطاً على خيار واحد على الأقل' };
  if (total > p.score) return { error: 'مجموع النقاط أكبر من رصيدك' };
  room.current.bets[pid] = { alloc: a, at: now };
  return { ok: true };
}

function allAnswered(room) {
  const c = room.current;
  if (!c) return false;
  const active = c.eligible.filter(id => room.players[id] && status(room, room.players[id]) === 'active');
  return active.length > 0 && active.every(id => c.bets[id]);
}

function lockQuestion(room) {
  if (room.phase !== 'question') return { error: 'لا يوجد سؤال مفتوح' };
  room.phase = 'locked';
  room.paused = false;
  room.current.lockedAt = Date.now();
  return { ok: true };
}

function pause(room, now = Date.now()) {
  if (room.phase !== 'question' || room.paused) return { error: 'لا يمكن الإيقاف الآن' };
  room.paused = true;
  room.current.remainingMs = Math.max(0, room.current.endsAt - now);
  return { ok: true };
}
function resume(room, now = Date.now()) {
  if (room.phase !== 'question' || !room.paused) return { error: 'اللعبة ليست متوقفة' };
  room.paused = false;
  room.current.endsAt = now + room.current.remainingMs;
  const ms = room.current.remainingMs;
  room.current.remainingMs = null;
  return { ok: true, ms };
}

function reveal(room) {
  if (room.phase === 'question') lockQuestion(room);
  if (room.phase !== 'locked') return { error: 'لا يوجد سؤال لإعلان إجابته' };
  const c = room.current;
  const q = findQ(room, c.qid);
  c.results = {};
  for (const [pid, bet] of Object.entries(c.bets)) {
    const p = room.players[pid];
    if (!p) continue;
    const r = scoreBet(p.score, bet.alloc, q.correct, room.settings);
    p.score = r.after;
    p.participations += 1;
    if (r.correct) p.correct += 1; else p.wrong += 1;
    p.bonusTotal += r.bonus;
    if (p.score <= 0) { p.score = 0; p.out = true; r.out = true; }
    p.history.push({ n: c.number, qid: q.id, alloc: bet.alloc, ...r });
    c.results[pid] = r;
  }
  c.snapshot = { text: q.text, options: q.options.slice(), correct: q.correct.slice() };
  room.asked += 1;
  room.phase = 'reveal';
  room.showBoard = !!room.settings.autoBoard;
  room.finish = finishCheck(room);
  return { ok: true, finish: room.finish };
}

function finishCheck(room) {
  const s = room.settings;
  const ps = playersArr(room);
  if (!ps.length) return null;
  const notOut = ps.filter(p => !p.out);
  const active = ps.filter(p => status(room, p) === 'active');
  if (s.lastStanding && ps.length >= 2 && notOut.length === 1)
    return { reason: 'last', winnerId: notOut[0].id };
  if (notOut.length === 0) return { reason: 'allOut' };
  if (active.length === 0) return { reason: s.limitEnabled ? 'exhausted' : 'allOut' };
  if (s.endMode === 'count' && room.asked >= s.questionCount) return { reason: 'count' };
  return null;
}

function endGame(room, reason = 'manual') {
  if (room.phase === 'ended') return { error: 'الجولة منتهية بالفعل' };
  if (room.phase === 'question' || room.phase === 'locked') {
    // close the open question without scoring
    room.current.cancelled = true;
  }
  room.phase = 'ended';
  room.paused = false;
  room.endedAt = Date.now();
  room.endReason = (room.finish && room.finish.reason) || reason;
  const top = ranking(room)[0];
  room.winnerId = (room.finish && room.finish.winnerId) || (top && top.id) || null;
  room.finish = null;
  room.showBoard = true;
  return { ok: true };
}

function resetGame(room) {
  room.phase = 'lobby'; room.paused = false; room.current = null; room.used = []; room.asked = 0;
  room.showBoard = false; room.finish = null; room.endedAt = null; room.endReason = null; room.winnerId = null;
  playersArr(room).forEach(p => Object.assign(p, {
    score: room.settings.startScore, participations: 0, correct: 0, wrong: 0, bonusTotal: 0, out: false, history: [], revived: 0,
  }));
  return { ok: true };
}

/* ---------- views ---------- */
function publicPlayer(room, p, rank) {
  return {
    id: p.id, name: p.name, score: p.score, participations: p.participations, correct: p.correct,
    wrong: p.wrong, bonusTotal: p.bonusTotal, status: status(room, p), rank, revived: p.revived || 0,
  };
}
function board(room) { return ranking(room).map((p, i) => publicPlayer(room, p, i + 1)); }

function distribution(room) {
  const c = room.current;
  if (!c) return null;
  const q = findQ(room, c.qid) || c.snapshot;
  const n = (c.snapshot || q).options.length;
  const pts = Array(n).fill(0), people = Array(n).fill(0);
  for (const b of Object.values(c.bets)) b.alloc.forEach((v, i) => { pts[i] += v; if (v > 0) people[i] += 1; });
  return { points: pts, people };
}

function questionPublic(room, includeAnswer) {
  const c = room.current;
  if (!c) return null;
  const q = c.snapshot || findQ(room, c.qid);
  if (!q) return null;
  const revealed = room.phase === 'reveal' || (room.phase === 'ended' && c.results);
  return {
    qid: c.qid, number: c.number, text: q.text, options: q.options,
    multi: q.correct.length > 1, correctCount: q.correct.length,
    correct: includeAnswer || revealed ? q.correct : null,
    endsAt: c.endsAt, totalMs: c.totalMs, remainingMs: c.remainingMs,
    answered: Object.keys(c.bets).length, eligible: c.eligible.length,
    revealed: !!revealed,
  };
}

function common(room) {
  const s = room.settings;
  return {
    id: room.id, phase: room.phase, paused: room.paused, asked: room.asked, showBoard: room.showBoard,
    totalQuestions: room.questions.length,
    endMode: s.endMode, questionCount: s.questionCount, startScore: s.startScore,
    limitEnabled: s.limitEnabled, limitCount: s.limitCount,
    bonusEnabled: s.bonusEnabled, bonusMode: s.bonusMode, bonusValue: s.bonusValue,
    finish: room.finish, endReason: room.endReason, winnerId: room.winnerId,
    serverNow: Date.now(),
  };
}

function hostView(room, online = {}) {
  const c = room.current;
  return {
    ...common(room),
    settings: room.settings,
    questions: room.questions,
    used: room.used,
    board: board(room).map(p => ({ ...p, online: !!online[p.id] })),
    question: questionPublic(room, true),
    bets: c ? c.bets : {},
    results: c ? c.results : null,
    dist: c ? distribution(room) : null,
    remainingQuestions: room.questions.filter(q => !room.used.includes(q.id)).length,
  };
}

function playerView(room, pid) {
  const p = room.players[pid];
  if (!p) return null;
  const rk = ranking(room);
  const rank = rk.findIndex(x => x.id === pid) + 1;
  const c = room.current;
  const showQ = c && ['question', 'locked', 'reveal'].includes(room.phase);
  const revealed = room.phase === 'reveal';
  return {
    ...common(room),
    me: { ...publicPlayer(room, p, rank), history: p.history.slice(-50) },
    playersCount: rk.length,
    activeCount: rk.filter(x => status(room, x) === 'active').length,
    question: showQ ? questionPublic(room, false) : null,
    myBet: showQ && c.bets[pid] ? c.bets[pid].alloc : null,
    myResult: revealed && c.results ? c.results[pid] || null : null,
    canAnswer: room.phase === 'question' && !room.paused && status(room, p) === 'active' && !(c && c.bets[pid]),
    dist: revealed ? distribution(room) : null,
    board: room.showBoard || room.phase === 'ended' ? board(room) : null,
  };
}

const GameAPI = {
  DEFAULTS, createRoom, status, ranking, updateSettings, addQuestion, editQuestion, deleteQuestion,
  moveQuestion, joinPlayer, kick, revive, startGame, nextQuestion, submitBet, allAnswered, lockQuestion,
  pause, resume, reveal, finishCheck, endGame, resetGame, hostView, playerView, board,
};
if (isNode) module.exports = GameAPI; else window.Game = GameAPI;

})();
