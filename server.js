'use strict';
const path = require('path');
const crypto = require('crypto');
const http = require('http');
const express = require('express');
const { Server } = require('socket.io');
const QR = require('qrcode');
const G = require('./src/game');
const store = require('./src/store');

const PORT = process.env.PORT || 3000;
const AUTO_END_DELAY = Number(process.env.AUTO_END_DELAY || 6000);

const app = express();
app.set('trust proxy', 1);
app.use(express.json({ limit: '50kb' }));
const server = http.createServer(app);
const io = new Server(server, { pingInterval: 10000, pingTimeout: 8000, maxHttpBufferSize: 1e5 });

const rooms = store.load();
const online = new Map();      // roomId -> { pid: connectionCount }
const timers = new Map();      // roomId -> question timeout
const endTimers = new Map();   // roomId -> automatic end timeout
const persist = () => store.save(rooms);

const safeEq = (a, b) => {
  const x = Buffer.from(String(a || '')), y = Buffer.from(String(b || ''));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};
const onlineOf = id => online.get(id) || {};

/* ---------- broadcasting (coalesced) ---------- */
const pending = new Map();
function broadcast(room) {
  room.updatedAt = Date.now();
  persist();
  if (pending.has(room.id)) return;
  pending.set(room.id, setTimeout(() => {
    pending.delete(room.id);
    io.to('h:' + room.id).emit('state', G.hostView(room, onlineOf(room.id)));
    for (const pid of Object.keys(room.players)) io.to(`p:${room.id}:${pid}`).emit('state', G.playerView(room, pid));
  }, 60));
}
function fx(room, name, data) { io.to('r:' + room.id).emit('fx', { name, ...data }); }

/* ---------- timers ---------- */
function clearQTimer(id) { clearTimeout(timers.get(id)); timers.delete(id); }
function armQTimer(room) {
  clearQTimer(room.id);
  if (room.phase !== 'question' || room.paused || !room.current) return;
  const ms = Math.max(0, room.current.endsAt - Date.now());
  timers.set(room.id, setTimeout(() => onTimeUp(room.id), ms + 150));
}
function onTimeUp(id) {
  timers.delete(id);
  const room = rooms.get(id);
  if (!room || room.phase !== 'question' || room.paused) return;
  G.lockQuestion(room);
  fx(room, 'timeup');
  if (room.settings.autoReveal) doReveal(room); else broadcast(room);
}
function doReveal(room) {
  const r = G.reveal(room);
  if (r.error) return r;
  clearQTimer(room.id);
  fx(room, 'reveal');
  scheduleEnd(room);
  broadcast(room);
  return r;
}
function scheduleEnd(room) {
  clearTimeout(endTimers.get(room.id));
  if (!room.finish) return;
  endTimers.set(room.id, setTimeout(() => {
    endTimers.delete(room.id);
    if (room.finish && room.phase === 'reveal') { G.endGame(room, room.finish.reason); fx(room, 'end'); broadcast(room); }
  }, AUTO_END_DELAY));
}
// re-arm timers for rooms restored from disk
for (const room of rooms.values()) {
  if (room.phase === 'question' && !room.paused) armQTimer(room);
  if (room.phase === 'reveal' && room.finish) scheduleEnd(room);
}

/* ---------- HTTP ---------- */
const createHits = new Map();
app.post('/api/rooms', (req, res) => {
  const ip = req.ip || 'x';
  const now = Date.now();
  const hits = (createHits.get(ip) || []).filter(t => now - t < 3600e3);
  if (hits.length >= 30) return res.status(429).json({ error: 'محاولات كثيرة، حاول لاحقاً' });
  hits.push(now); createHits.set(ip, hits);
  const room = G.createRoom(new Set(rooms.keys()));
  rooms.set(room.id, room);
  store.save(rooms, true);
  res.json({ id: room.id, key: room.hostKey });
});
app.get('/api/rooms/:id', (req, res) => {
  const room = rooms.get(String(req.params.id).toUpperCase());
  if (!room) return res.status(404).json({ error: 'الغرفة غير موجودة' });
  res.json({ id: room.id, phase: room.phase, players: Object.keys(room.players).length });
});
app.get('/api/qr', async (req, res) => {
  const text = String(req.query.t || '').slice(0, 300);
  if (!/^https?:\/\//.test(text)) return res.status(400).end();
  const svg = await QR.toString(text, { type: 'svg', margin: 1, color: { dark: '#14112b', light: '#ffffff' } });
  res.type('image/svg+xml').set('Cache-Control', 'public, max-age=86400').send(svg);
});
app.get('/healthz', (req, res) => res.json({ ok: true, rooms: rooms.size }));

const pub = path.join(__dirname, 'public');
app.use(express.static(pub, { extensions: ['html'], maxAge: '1h' }));
app.get('/host/:id', (req, res) => res.sendFile(path.join(pub, 'host.html')));
app.get('/play/:id', (req, res) => res.sendFile(path.join(pub, 'play.html')));
app.get(/^\/([A-Za-z0-9]{6})$/, (req, res) => res.redirect('/play/' + req.params[0].toUpperCase()));

/* ---------- sockets ---------- */
const HOST_ACTIONS = {
  settings: (r, p) => G.updateSettings(r, p),
  addQuestion: (r, p) => G.addQuestion(r, p),
  addQuestions: (r, p) => {
    if (!Array.isArray(p)) return { error: 'بيانات غير صالحة' };
    let n = 0; const errs = [];
    for (const q of p.slice(0, 200)) { const x = G.addQuestion(r, q); if (x.ok) n++; else errs.push(x.error); }
    return n ? { ok: true, added: n, errors: errs } : { error: errs[0] || 'لم تتم إضافة أي سؤال' };
  },
  editQuestion: (r, p) => G.editQuestion(r, p),
  deleteQuestion: (r, p) => G.deleteQuestion(r, p && p.id),
  moveQuestion: (r, p) => G.moveQuestion(r, p && p.id, p && p.dir),
  start: r => G.startGame(r),
  next: (r, p) => { const x = G.nextQuestion(r, p && p.qid); if (x.ok) { armQTimer(r); fx(r, 'question'); } return x; },
  pause: r => { const x = G.pause(r); if (x.ok) clearQTimer(r.id); return x; },
  resume: r => { const x = G.resume(r); if (x.ok) armQTimer(r); return x; },
  lock: r => { const x = G.lockQuestion(r); if (x.ok) { clearQTimer(r.id); fx(r, 'timeup'); if (r.settings.autoReveal) return doReveal(r); } return x; },
  reveal: r => doReveal(r),
  board: (r, p) => { r.showBoard = !!(p && p.show); return { ok: true }; },
  end: r => { clearQTimer(r.id); clearTimeout(endTimers.get(r.id)); const x = G.endGame(r, 'manual'); if (x.ok) fx(r, 'end'); return x; },
  reset: r => { clearQTimer(r.id); clearTimeout(endTimers.get(r.id)); return G.resetGame(r); },
  revive: (r, p) => { const x = G.revive(r, p && p.id); if (x.ok) clearTimeout(endTimers.get(r.id)); return x; },
  kick: (r, p) => {
    const pid = p && p.id;
    const x = G.kick(r, pid);
    if (x.ok) io.to(`p:${r.id}:${pid}`).emit('kicked');
    return x;
  },
};

function bump(roomId, pid, d) {
  const m = online.get(roomId) || {};
  m[pid] = Math.max(0, (m[pid] || 0) + d);
  if (!m[pid]) delete m[pid];
  online.set(roomId, m);
}

io.on('connection', socket => {
  const reply = (cb, v) => { if (typeof cb === 'function') cb(v); };
  let lastBet = 0;

  socket.on('host:join', (d, cb) => {
    const room = rooms.get(String(d && d.room || '').toUpperCase());
    if (!room || !safeEq(room.hostKey, d.key)) return reply(cb, { error: 'رابط الهوست غير صالح أو الغرفة غير موجودة' });
    socket.data = { role: 'host', room: room.id };
    socket.join('h:' + room.id); socket.join('r:' + room.id);
    reply(cb, { ok: true });
    socket.emit('state', G.hostView(room, onlineOf(room.id)));
  });

  socket.on('player:join', (d, cb) => {
    const room = rooms.get(String(d && d.room || '').toUpperCase());
    if (!room) return reply(cb, { error: 'الغرفة غير موجودة، تأكد من الرابط' });
    if (socket.data && socket.data.role) return reply(cb, { error: 'متصل بالفعل' });
    const x = G.joinPlayer(room, d.name, d.token);
    if (x.error) return reply(cb, x);
    const p = x.player;
    socket.data = { role: 'player', room: room.id, pid: p.id };
    socket.join('r:' + room.id); socket.join(`p:${room.id}:${p.id}`);
    bump(room.id, p.id, 1);
    reply(cb, { ok: true, pid: p.id, token: p.token, name: p.name, resumed: !!x.resumed });
    if (!x.resumed) fx(room, 'join', { who: p.name });
    socket.emit('state', G.playerView(room, p.id));
    broadcast(room);
  });

  socket.on('host:act', (d, cb) => {
    const sd = socket.data || {};
    if (sd.role !== 'host') return reply(cb, { error: 'غير مصرح' });
    const room = rooms.get(sd.room);
    const fn = d && HOST_ACTIONS[d.type];
    if (!room || !fn) return reply(cb, { error: 'إجراء غير معروف' });
    let x;
    try { x = fn(room, d.payload); } catch (e) { console.error(e); x = { error: 'حدث خطأ غير متوقع' }; }
    reply(cb, x || { ok: true });
    broadcast(room);
  });

  socket.on('player:bet', (d, cb) => {
    const sd = socket.data || {};
    if (sd.role !== 'player') return reply(cb, { error: 'غير مصرح' });
    const now = Date.now();
    if (now - lastBet < 300) return reply(cb, { error: 'انتظر لحظة' });
    lastBet = now;
    const room = rooms.get(sd.room);
    if (!room) return reply(cb, { error: 'الغرفة غير موجودة' });
    const x = G.submitBet(room, sd.pid, d && d.alloc);
    reply(cb, x);
    if (x.ok) {
      // close early once every active player has confirmed
      if (G.allAnswered(room)) { G.lockQuestion(room); clearQTimer(room.id); fx(room, 'timeup');
        if (room.settings.autoReveal) { doReveal(room); return; } }
      broadcast(room);
    }
  });

  socket.on('disconnect', () => {
    const sd = socket.data || {};
    if (sd.role === 'player') {
      bump(sd.room, sd.pid, -1);
      const room = rooms.get(sd.room);
      if (room) broadcast(room);
    }
  });
});

function shutdown() { store.save(rooms, true); process.exit(0); }
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

if (require.main === module) server.listen(PORT, () => console.log(`Quiz server on http://localhost:${PORT}`));
module.exports = { server, rooms };
