(async () => {
let S = null, ctrlKey = '', qKey = '', editing = null, sfDirty = false, prev = {};
const setConn = (cls, t) => { $('#conn').className = 'chip ' + cls; $('#conn').textContent = t; };
$('#mute').onclick = () => { Sound.on = !Sound.on; $('#mute').textContent = Sound.on ? '🔊' : '🔇'; };
document.querySelectorAll('[data-tab]').forEach(b => b.onclick = () => {
  document.querySelectorAll('[data-tab]').forEach(x => x.classList.toggle('on', x === b));
  ['game', 'questions', 'settings'].forEach(t => $('#tab-' + t).classList.toggle('hide', t !== b.dataset.tab));
});

/* ================= host engine: this page is the game server ================= */
const [db, room, user] = await Promise.all([claude.use('db'), claude.use('room'), claude.use('user')]);
if (!db || !user) { document.querySelector('main').innerHTML = '<div class="card big-msg"><h2>تعذر الوصول لقاعدة البيانات</h2><p class="mute">تأكد إنك مسجل دخول في Claude ثم حدّث الصفحة.</p></div>'; return; }
if (!room || !room.isHost) { document.querySelector('main').innerHTML = '<div class="card big-msg"><h2>هذا المتصفح مو الهوست لهذي الغرفة</h2><p class="mute">افتح رابط الهوست من نفس الجهاز والمتصفح اللي سويت منه الغرفة، أو سوّ غرفة جديدة.</p><a class="btn gold" href="./">غرفة جديدة</a></div>'; return; }
const hid = await user.id();
const privRef = db.doc('data/users/' + hid + '/game');
const pubRef = db.doc('live/state');
let R = null, banned = [], online = {}, errors = {};
const processed = {};
for (let tries = 0; !R; tries++) {
  try {
    const s = await privRef.get();
    if (s.exists) { const d = JSON.parse(JSON.stringify(s.data())); R = fixRoom(d.room); banned = Array.isArray(d.banned) ? d.banned : Object.values(d.banned || {}); }
    else if (!(s.metadata && s.metadata.fromCache) || tries > 2) R = Game.createRoom();
    else await new Promise(r => setTimeout(r, 1500));
  } catch (e) {
    setConn('out', 'خطأ في التحميل');
    await new Promise(r => setTimeout(r, 3000));
  }
}
R.id = ROOM;
$('#code').textContent = R.id;

const clean = o => JSON.parse(JSON.stringify(o));
function publicState() {
  const hv = Game.hostView(R, online);
  const q = hv.question;
  const revealed = !!(q && q.revealed);
  if (q && !revealed) q.correct = null;
  const c = R.current;
  return clean({
    v: 2, id: R.id, phase: hv.phase, paused: hv.paused, asked: hv.asked, showBoard: hv.showBoard,
    endMode: hv.endMode, questionCount: hv.questionCount, startScore: hv.startScore,
    limitEnabled: hv.limitEnabled, limitCount: hv.limitCount, bonusEnabled: hv.bonusEnabled, bonusMode: hv.bonusMode, bonusValue: hv.bonusValue,
    finish: hv.finish, endReason: hv.endReason, winnerId: hv.winnerId,
    board: hv.board, question: q || null,
    answered: c ? Object.keys(c.bets) : [],
    results: revealed ? hv.results : null,
    bets: revealed && c ? Object.fromEntries(Object.entries(c.bets).map(([k, v]) => [k, v.alloc])) : null,
    dist: revealed ? hv.dist : null,
    errors, hostNow: Date.now(),
  });
}
function stored() {
  const r = clean(R);
  Object.values(r.players).forEach(p => { p.history = (p.history || []).slice(-30); });
  return { room: r, banned };
}
let writing = false, dirty = false, ft = null;
async function flush() {
  if (writing) { dirty = true; return; }
  writing = true; dirty = false;
  try { await pubRef.set(publicState()); await privRef.set(stored()); setConn('active', 'متصل · ' + Object.keys(online).length + ' متصل الآن'); }
  catch (e) { console.error(e); setConn('out', 'تعذر الحفظ'); dirty = true; }
  writing = false;
  if (dirty) setTimeout(flush, 600);
}
function broadcast() {
  R.updatedAt = Date.now();
  S = Game.hostView(R, online);
  S.settings = R.settings;
  $('#qc').textContent = S.questions.length;
  renderCtrl(); renderLive(); renderBoard(); renderQuestions(); fillSettings();
  prev = S;
  if (!ft) ft = setTimeout(() => { ft = null; flush(); }, 250);
}
function fx(name) {
  if (name === 'join') Sound.join();
  if (name === 'question') Sound.question();
  if (name === 'timeup') Sound.timeup();
  if (name === 'reveal') Sound.correct();
  if (name === 'end') { Sound.win(); confetti(); }
}

/* timers */
let qTimer = null, endTimer = null;
function clearQTimer() { clearTimeout(qTimer); qTimer = null; }
function armQTimer() {
  clearQTimer();
  if (R.phase !== 'question' || R.paused || !R.current) return;
  qTimer = setTimeout(onTimeUp, Math.max(0, R.current.endsAt - Date.now()) + 150);
}
function onTimeUp() {
  qTimer = null;
  if (R.phase !== 'question' || R.paused) return;
  Game.lockQuestion(R); fx('timeup');
  if (R.settings.autoReveal) doReveal(); else broadcast();
}
function doReveal() {
  const r = Game.reveal(R);
  if (r.error) return r;
  clearQTimer(); fx('reveal'); scheduleEnd(); broadcast();
  return r;
}
function scheduleEnd() {
  clearTimeout(endTimer);
  if (!R.finish) return;
  endTimer = setTimeout(() => { if (R.finish && R.phase === 'reveal') { Game.endGame(R, R.finish.reason); fx('end'); broadcast(); } }, 6000);
}
const betKey = () => R.current ? R.current.qid + ':' + R.current.number : '';

const HOST_ACTIONS = {
  settings: p => Game.updateSettings(R, p),
  addQuestion: p => Game.addQuestion(R, p),
  addQuestions: p => {
    if (!Array.isArray(p)) return { error: 'بيانات غير صالحة' };
    let n = 0; const errs = [];
    for (const q of p.slice(0, 200)) { const x = Game.addQuestion(R, q); if (x.ok) n++; else errs.push(x.error); }
    return n ? { ok: true, added: n, errors: errs } : { error: errs[0] || 'لم تتم إضافة أي سؤال' };
  },
  editQuestion: p => Game.editQuestion(R, p),
  deleteQuestion: p => Game.deleteQuestion(R, p && p.id),
  moveQuestion: p => Game.moveQuestion(R, p && p.id, p && p.dir),
  start: () => Game.startGame(R),
  next: p => { const x = Game.nextQuestion(R, p && p.qid); if (x.ok) { errors = {}; armQTimer(); fx('question'); } return x; },
  pause: () => { const x = Game.pause(R); if (x.ok) clearQTimer(); return x; },
  resume: () => { const x = Game.resume(R); if (x.ok) armQTimer(); return x; },
  lock: () => { const x = Game.lockQuestion(R); if (x.ok) { clearQTimer(); fx('timeup'); if (R.settings.autoReveal) return doReveal(); } return x; },
  reveal: () => doReveal(),
  board: p => { R.showBoard = !!(p && p.show); return { ok: true }; },
  end: () => { clearQTimer(); clearTimeout(endTimer); const x = Game.endGame(R, 'manual'); if (x.ok) fx('end'); return x; },
  reset: () => { clearQTimer(); clearTimeout(endTimer); errors = {}; return Game.resetGame(R); },
  clearPlayers: () => { clearQTimer(); clearTimeout(endTimer); Game.resetGame(R); R.players = {}; banned = []; errors = {}; for (const k in processed) delete processed[k]; return { ok: true }; },
  revive: p => { const x = Game.revive(R, p && p.id); if (x.ok) clearTimeout(endTimer); return x; },
  kick: p => { const id = p && p.id; const x = Game.kick(R, id); if (x.ok) { banned.push(id); errors[id] = { code: 'kicked' }; } return x; },
};
const act = async (type, payload) => {
  let x;
  try { x = HOST_ACTIONS[type](payload) || { ok: true }; } catch (e) { console.error(e); x = { error: 'حدث خطأ غير متوقع' }; }
  if (x.error) toast(x.error, 1);
  broadcast();
  return x;
};

/* players talk to the host through room presence: {uid, name, nj, bet:{k, a, n}} */
function onPeers(ch) {
  let changed = false;
  const on = {};
  for (const p of ch.peers) {
    if (p.kind !== 'viewer' || p.isMe) continue;
    const pr = p.presence || {};
    const uid = p.by || (typeof pr.uid === 'string' ? pr.uid.slice(0, 80) : null);
    if (!uid) continue;
    if (typeof pr.name === 'string' && pr.name.trim() && !R.players[uid]) {
      const k = pr.name + ':' + (pr.nj || 0);
      if (banned.includes(uid)) { if (!errors[uid]) { errors[uid] = { code: 'kicked' }; changed = true; } }
      else if (processed['j' + uid] !== k) {
        processed['j' + uid] = k;
        const x = Game.joinPlayer(R, pr.name, null, uid);
        if (x.error) errors[uid] = { code: 'join', msg: x.error, k };
        else { delete errors[uid]; fx('join'); toast('دخل ' + x.player.name); }
        changed = true;
      }
    }
    if (R.players[uid] && pr.on !== false) on[uid] = 1;
    const b = pr.bet;
    if (b && R.players[uid] && R.current && b.k === betKey()) {
      const k = b.k + ':' + (b.n || 0);
      if (processed['b' + uid] !== k) {
        processed['b' + uid] = k;
        const x = Game.submitBet(R, uid, b.a);
        if (x.error) errors[uid] = { code: 'bet', msg: x.error, k };
        else {
          delete errors[uid];
          if (Game.allAnswered(R)) { Game.lockQuestion(R); clearQTimer(); fx('timeup'); if (R.settings.autoReveal) { doReveal(); return; } }
        }
        changed = true;
      }
    }
  }
  if (JSON.stringify(on) !== JSON.stringify(online)) { online = on; changed = true; }
  if (changed) broadcast();
}
if (room) {
  room.presence({ host: true, uid: hid });
  room.onPeers(onPeers, e => setConn('out', 'انقطع الاتصال المباشر'));
  room.onConnection(c => { if (!c) setConn('off', 'إعادة اتصال...'); else setConn('active', 'متصل'); });
} else setConn('out', 'الاتصال المباشر غير متاح');

// resume an interrupted question after reload
if (R.phase === 'question' && !R.paused) { if (R.current.endsAt <= Date.now()) Game.lockQuestion(R); else armQTimer(); }
if (R.phase === 'reveal' && R.finish) scheduleEnd();

/* ---------- control panel ---------- */
function endLabel() {
  if (S.endMode === 'count') return `السؤال ${S.asked} من ${S.questionCount}`;
  if (S.endMode === 'allOut') return `${S.asked} أسئلة · تنتهي بخروج الجميع`;
  return `${S.asked} أسئلة · إنهاء يدوي`;
}
function renderCtrl() {
  const q = S.question;
  const k = [S.phase, S.paused, q && q.qid, q && q.number, S.showBoard, !!S.finish, S.questions.length, S.remainingQuestions, S.board.length > 0].join('|');
  if (k === ctrlKey) return patchCtrl();
  ctrlKey = k;
  const el = $('#ctrl');
  const pick = () => {
    const rest = S.questions.filter(x => !S.used.includes(x.id));
    return `<select id="pickQ" style="max-width:340px"><option value="">التالي بالترتيب${rest[0] ? ': ' + esc(rest[0].text.slice(0, 40)) : ''}</option>
      ${S.questions.map((x, i) => `<option value="${x.id}">${i + 1}. ${esc(x.text.slice(0, 50))}${S.used.includes(x.id) ? ' (عُرض)' : ''}</option>`).join('')}</select>`;
  };
  const endBtn = '<button class="btn bad" data-a="end">إنهاء الجولة</button>';
  let h = '';
  switch (S.phase) {
    case 'lobby':
      h = `<h2>شاشة الانتظار</h2><p class="mute">شارك رابط المتسابقين. كل من يدخل يظهر في لوحة النتائج.</p>
        <div class="row" style="margin:14px 0"><div class="stat"><b id="pn">${S.board.length}</b>متسابق</div><div class="stat"><b>${S.questions.length}</b>سؤال</div>
        <div class="stat"><b>${S.startScore}</b>رصيد البداية</div></div>
        ${S.questions.length ? '' : '<p style="color:var(--warn)">أضف أسئلة من تبويب "الأسئلة" قبل البدء، أو اضغط "أضف أسئلة تجريبية".</p>'}
        <button class="btn gold big" data-a="start" ${S.questions.length ? '' : 'disabled'}>ابدأ اللعبة</button>`;
      break;
    case 'ready':
      h = `<div class="row"><h2 class="grow">جاهز للسؤال ${S.asked + 1}</h2><span class="mute">${endLabel()}</span></div>
        <div class="row" style="margin-top:14px">${pick()}<button class="btn gold big" data-a="next">اعرض السؤال</button></div>
        <div class="row" style="margin-top:14px"><button class="btn" data-a="board">${S.showBoard ? 'إخفاء الترتيب عن المتسابقين' : 'اعرض الترتيب للمتسابقين'}</button>${endBtn}</div>`;
      break;
    case 'question':
    case 'locked':
      h = `<div class="row"><div class="grow"><div class="small mute">${endLabel().replace(/^السؤال \d+/, 'السؤال ' + q.number)}${q.multi ? ' · متعدد الإجابات' : ''}</div><div class="qtext" id="qt"></div></div>
        ${S.phase === 'question' ? '<div class="timer" id="timer"><b></b></div>' : '<span class="chip exhausted">مغلق</span>'}</div>
        <div class="opts" style="margin-top:14px">${q.options.map((o, i) => `<div class="opt ${q.correct.includes(i) ? '' : ''}" style="--c:var(--o${i})"><div class="row"><span class="lt">${LETTERS[i]}</span><span class="tx grow" data-o="${i}"></span>${q.correct.includes(i) ? '<span class="chip active">صحيح</span>' : ''}</div>
          <div class="small mute" style="margin-top:6px">نقاط: <b id="dp${i}">0</b> · متسابقين: <b id="dn${i}">0</b></div></div>`).join('')}</div>
        <p class="mute" id="ans" style="margin:12px 0 0"></p>
        <div class="row" style="margin-top:12px">
          ${S.phase === 'question' ? (S.paused ? '<button class="btn gold" data-a="resume">استئناف</button>' : '<button class="btn" data-a="pause">إيقاف مؤقت</button>') + '<button class="btn" data-a="lock">إغلاق السؤال الآن</button>' : ''}
          <button class="btn ok big" data-a="reveal">أعلن الإجابة الصحيحة</button>${endBtn}</div>`;
      break;
    case 'reveal':
      h = `<div class="row"><div class="grow"><div class="small mute">${endLabel()}</div><div class="qtext" id="qt"></div></div></div>
        <div class="opts" style="margin-top:14px">${q.options.map((o, i) => `<div class="opt ${q.correct.includes(i) ? 'correct' : 'wrong'}" style="--c:var(--o${i})"><span class="mark">${q.correct.includes(i) ? '✓' : '✗'}</span>
          <div class="row"><span class="lt">${LETTERS[i]}</span><span class="tx grow" data-o="${i}"></span></div>
          <div class="small mute" style="margin-top:6px">نقاط: <b id="dp${i}">0</b> · متسابقين: <b id="dn${i}">0</b></div></div>`).join('')}</div>
        ${S.finish ? `<div class="card" style="margin-top:14px;border-color:var(--gold)"><b>${esc(END_REASONS[S.finish.reason])}.</b> تُعرض النتائج النهائية تلقائياً بعد ثوانٍ.
          <button class="btn gold sm" data-a="end">اعرضها الآن</button></div>` : `
        <div class="row" style="margin-top:14px">${pick()}<button class="btn gold big" data-a="next" ${S.remainingQuestions || 1 ? '' : 'disabled'}>السؤال التالي</button></div>`}
        <div class="row" style="margin-top:12px"><button class="btn" data-a="board">${S.showBoard ? 'إخفاء الترتيب عن المتسابقين' : 'اعرض الترتيب للمتسابقين'}</button>${S.finish ? '' : endBtn}</div>`;
      break;
    case 'ended': {
      const w = S.board.find(p => p.id === S.winnerId) || S.board[0];
      h = `<div class="big-msg"><p class="mute">${esc(END_REASONS[S.endReason] || 'انتهت الجولة')} · ${S.asked} أسئلة</p>
        <h1>الفائز: <span style="color:var(--gold)" id="wn"></span></h1>${podium(S.board)}</div>
        <div class="row"><button class="btn gold" data-a="reset">جولة جديدة بنفس الأسئلة والمتسابقين</button><button class="btn" data-a="clearPlayers">مسح المتسابقين والبدء من الصفر</button></div>`;
      setTimeout(() => { const e = $('#wn'); if (e) e.textContent = w ? w.name : '-'; });
      break;
    }
  }
  el.innerHTML = h;
  const qt = $('#qt'); if (qt && q) qt.textContent = q.text;
  el.querySelectorAll('[data-o]').forEach(x => x.textContent = q.options[x.dataset.o]);
  patchCtrl();
}
function patchCtrl() {
  const q = S.question;
  if (S.dist) S.dist.points.forEach((v, i) => { const a = $('#dp' + i), b = $('#dn' + i); if (a) a.textContent = v; if (b) b.textContent = S.dist.people[i]; });
  const ans = $('#ans'); if (ans && q) ans.textContent = `أكّد ${q.answered} من ${q.eligible} متسابق نشط`;
  const pn = $('#pn'); if (pn) pn.textContent = S.board.length;
}
$('#ctrl').addEventListener('click', async e => {
  const a = e.target.dataset.a; if (!a) return;
  Sound.init();
  if (a === 'end' && !S.finish && !(await confirmBox('إنهاء الجولة', 'بتنتهي الجولة الآن وتظهر النتائج النهائية للجميع.', 'أنهِ الجولة'))) return;
  if (a === 'clearPlayers' && !(await confirmBox('مسح المتسابقين', 'بينحذف كل المتسابقين وتبدأ غرفة فاضية بنفس الأسئلة والإعدادات.', 'امسح'))) return;
  if (a === 'reset' && !(await confirmBox('جولة جديدة', 'بترجع أرصدة جميع المتسابقين لرصيد البداية.', 'ابدأ من جديد'))) return;
  e.target.disabled = true;
  const payload = a === 'next' ? { qid: ($('#pickQ') || {}).value || null } : a === 'board' ? { show: !S.showBoard } : undefined;
  await act(a, payload);
  e.target.disabled = false;
});

/* ---------- live tables (bets / results) ---------- */
function renderLive() {
  const q = S.question, el = $('#live');
  if (!q || !['question', 'locked', 'reveal'].includes(S.phase)) { el.innerHTML = ''; return; }
  const names = Object.fromEntries(S.board.map(p => [p.id, p]));
  if (S.phase === 'reveal' && S.results) {
    const rows = Object.entries(S.results).map(([pid, r]) => ({ p: names[pid], r, bet: S.bets[pid] })).filter(x => x.p)
      .sort((a, b) => b.r.after - a.r.after);
    el.innerHTML = `<div class="card"><h3>نتيجة السؤال ${q.number}</h3><div class="scroll"><table><thead><tr><th>المتسابق</th>
      ${q.options.map((o, i) => `<th class="num">${LETTERS[i]}</th>`).join('')}<th class="num">قبل</th><th class="num">خسر</th><th class="num">بونص</th><th class="num">بعد</th></tr></thead>
      <tbody>${rows.map(({ p, r, bet }) => `<tr><td><b>${esc(p.name)}</b> ${r.out ? chip('out') : ''}</td>
      ${bet.alloc.map((v, i) => `<td class="num ${v ? '' : 'bet0'}" style="${v && q.correct.includes(i) ? 'color:var(--ok);font-weight:700' : v ? 'color:var(--bad)' : ''}">${v}</td>`).join('')}
      <td class="num">${r.before}</td><td class="num" style="color:var(--bad)">${r.lost ? '−' + r.lost : 0}</td><td class="num" style="color:var(--gold)">${r.bonus ? '+' + r.bonus : 0}</td>
      <td class="num"><b>${r.after}</b></td></tr>`).join('') || `<tr><td colspan="${q.options.length + 5}" class="mute">لم يشارك أحد في هذا السؤال</td></tr>`}</tbody></table></div></div>`;
    return;
  }
  const elig = S.board.filter(p => p.status === 'active' || S.bets[p.id]);
  el.innerHTML = `<div class="card"><h3>توزيع النقاط مباشرة</h3><p class="small mute">يظهر لك فقط. المتسابقون لا يرون رهانات غيرهم.</p><div class="scroll"><table><thead><tr><th>المتسابق</th>
    ${q.options.map((o, i) => `<th class="num">${LETTERS[i]}</th>`).join('')}<th class="num">المجموع</th><th>الحالة</th></tr></thead>
    <tbody>${elig.map(p => { const b = S.bets[p.id]; return `<tr><td><span class="dot ${p.online ? 'on' : ''}"></span> <b>${esc(p.name)}</b> <span class="small mute">(${p.score})</span></td>
    ${q.options.map((o, i) => `<td class="num ${b && b.alloc[i] ? '' : 'bet0'}">${b ? b.alloc[i] : '·'}</td>`).join('')}
    <td class="num">${b ? b.alloc.reduce((x, y) => x + y, 0) : '·'}</td><td>${b ? '<span class="chip active">أكّد ✓</span>' : '<span class="chip off">ينتظر</span>'}</td></tr>`; }).join('')}</tbody></table></div></div>`;
}

/* ---------- board ---------- */
function renderBoard() {
  const b = S.board;
  const active = b.filter(p => p.status === 'active').length, out = b.filter(p => p.status === 'out').length;
  $('#counts').textContent = `${b.length} متسابق · ${active} نشط · ${out} OUT`;
  if (!b.length) { $('#board').innerHTML = '<p class="mute">بانتظار دخول المتسابقين...</p>'; return; }
  $('#board').innerHTML = `<div class="scroll"><table><thead><tr><th>#</th><th>الاسم</th><th class="num">الرصيد</th><th class="num">شارك</th><th class="num">صح</th><th class="num">خطأ</th><th>الحالة</th><th></th></tr></thead>
    <tbody>${b.map(p => `<tr class="${p.status === 'out' ? 'isout' : ''}"><td>${p.rank}</td><td><span class="dot ${p.online ? 'on' : ''}" title="${p.online ? 'متصل' : 'غير متصل'}"></span> <b>${esc(p.name)}</b></td>
    <td class="num"><b class="sc" data-id="${p.id}">${p.score}</b></td><td class="num">${p.participations}${S.limitEnabled ? '/' + S.limitCount : ''}</td><td class="num">${p.correct}</td><td class="num">${p.wrong}</td>
    <td>${chip(p.status)}</td><td style="white-space:nowrap">${p.status === 'out' && S.settings.allowRevive && S.phase !== 'ended' ? `<button class="btn sm ok" data-revive="${p.id}">إعادة</button>` : ''}
    <button class="btn sm" data-kick="${p.id}" title="إخراج من الغرفة">✕</button></td></tr>`).join('')}</tbody></table></div>`;
  // animate changed scores
  const old = Object.fromEntries((prev.board || []).map(p => [p.id, p.score]));
  $('#board').querySelectorAll('.sc').forEach(el => { if (old[el.dataset.id] !== undefined) { el.dataset.v = old[el.dataset.id]; countTo(el, Number(el.textContent)); } });
}
$('#board').addEventListener('click', async e => {
  const r = e.target.dataset.revive, k = e.target.dataset.kick;
  if (r) { const x = await act('revive', { id: r }); if (x.ok) toast('تمت إعادة المتسابق'); }
  if (k) { const p = S.board.find(x => x.id === k); if (await confirmBox('إخراج متسابق', `بيتم حذف ${p ? p.name : ''} من الغرفة نهائياً.`, 'أخرجه')) act('kick', { id: k }); }
});

/* ---------- questions ---------- */
function optCount() { return editing ? editing.options.length : S.settings.numOptions; }
function drawOptInputs(values = [], correct = []) {
  const n = optCount();
  $('#optsIn').innerHTML = Array.from({ length: n }, (_, i) => `<div class="optin"><span class="lt" style="background:var(--o${i})">${LETTERS[i]}</span>
    <input id="o${i}" maxlength="160" placeholder="الخيار ${LETTERS[i]}" required><label><input type="checkbox" id="c${i}"> صحيح</label></div>`).join('');
  for (let i = 0; i < n; i++) { $('#o' + i).value = values[i] || ''; $('#c' + i).checked = correct.includes(i); }
  $('#corrHint').textContent = `اختر من 1 إلى ${S.settings.maxCorrect} إجابات صحيحة. الوقت الافتراضي ${S.settings.defaultTime} ثانية إذا تركت خانة الوقت فارغة.`;
}
function resetForm() {
  editing = null; $('#qf').reset(); $('#qfTitle').textContent = 'سؤال جديد'; $('#qsave').textContent = 'إضافة السؤال'; $('#qcancel').classList.add('hide'); drawOptInputs();
}
$('#qcancel').onclick = resetForm;
$('#qf').onsubmit = async e => {
  e.preventDefault();
  const n = optCount();
  const data = { text: $('#qtext').value, options: [], correct: [], time: $('#qtime').value || null };
  for (let i = 0; i < n; i++) { data.options.push($('#o' + i).value); if ($('#c' + i).checked) data.correct.push(i); }
  if (!data.correct.length) return toast('حدد الإجابة الصحيحة', 1);
  const r = editing ? await act('editQuestion', { ...data, id: editing.id }) : await act('addQuestion', data);
  if (r.ok) { toast(editing ? 'تم تعديل السؤال' : 'تمت إضافة السؤال'); resetForm(); $('#qtext').focus(); }
};
function renderQuestions() {
  const k = JSON.stringify([S.questions, S.used, S.settings.numOptions, S.settings.maxCorrect, S.settings.defaultTime]);
  if (k === qKey) return;
  const first = !qKey; qKey = k;
  if (first || (!editing && !$('#qtext').value)) drawOptInputs(
    Array.from({ length: optCount() }, (_, i) => ($('#o' + i) || {}).value), Array.from({ length: optCount() }, (_, i) => i).filter(i => ($('#c' + i) || {}).checked));
  $('#qlist').innerHTML = S.questions.length ? S.questions.map((q, i) => `<div class="qitem ${S.used.includes(q.id) ? 'used' : ''}"><span class="n">${i + 1}</span>
    <div class="grow"><div class="t" data-qt="${i}"></div><div class="ol">${q.options.map((o, j) => `<span class="${q.correct.includes(j) ? 'c' : ''}" data-qo="${i}-${j}"></span>`).join('')}</div>
    <div class="small mute">${q.time || S.settings.defaultTime} ثانية${q.correct.length > 1 ? ' · ' + q.correct.length + ' إجابات صحيحة' : ''}</div></div>
    <div class="row" style="gap:4px"><button class="btn sm" data-up="${q.id}" aria-label="لأعلى">↑</button><button class="btn sm" data-down="${q.id}" aria-label="لأسفل">↓</button>
    <button class="btn sm" data-edit="${q.id}">تعديل</button><button class="btn sm bad" data-del="${q.id}">حذف</button></div></div>`).join('')
    : '<p class="mute">لا توجد أسئلة بعد.</p>';
  S.questions.forEach((q, i) => { $(`[data-qt="${i}"]`).textContent = q.text; q.options.forEach((o, j) => { $(`[data-qo="${i}-${j}"]`).textContent = LETTERS[j] + ') ' + o; }); });
}
$('#qlist').addEventListener('click', async e => {
  const d = e.target.dataset;
  if (d.up) act('moveQuestion', { id: d.up, dir: -1 });
  if (d.down) act('moveQuestion', { id: d.down, dir: 1 });
  if (d.del && await confirmBox('حذف السؤال', 'بيتم حذف السؤال نهائياً.', 'احذف')) act('deleteQuestion', { id: d.del });
  if (d.edit) {
    const q = S.questions.find(x => x.id === d.edit); if (!q) return;
    editing = q; $('#qtext').value = q.text; $('#qtime').value = q.time || '';
    drawOptInputs(q.options, q.correct);
    $('#qfTitle').textContent = 'تعديل السؤال'; $('#qsave').textContent = 'حفظ التعديل'; $('#qcancel').classList.remove('hide');
    $('#qf').scrollIntoView({ behavior: 'smooth' });
  }
});
const SAMPLE = [
  { text: 'ما عاصمة أستراليا؟', options: ['سيدني', 'كانبرا', 'ملبورن', 'بيرث'], correct: [1] },
  { text: 'أي من هذه الكواكب كواكب غازية؟ (إجابتان)', options: ['المشتري', 'المريخ', 'زحل', 'الزهرة'], correct: [0, 2] },
  { text: 'كم عدد أضلاع الشكل السداسي؟', options: ['5', '6', '7', '8'], correct: [1] },
  { text: 'أي من هذه الدول تقع في قارة أفريقيا؟ (إجابتان)', options: ['المغرب', 'الأردن', 'كينيا', 'عُمان'], correct: [0, 2] },
  { text: 'ما الغاز الأكثر وفرة في الغلاف الجوي للأرض؟', options: ['الأكسجين', 'النيتروجين', 'ثاني أكسيد الكربون', 'الأرغون'], correct: [1] },
  { text: 'في أي سنة هبط الإنسان على سطح القمر أول مرة؟', options: ['1965', '1969', '1972', '1975'], correct: [1] },
];
$('#sample').onclick = async () => {
  const list = SAMPLE.filter(q => q.correct.length <= S.settings.maxCorrect);
  const r = await act('addQuestions', list); if (r.ok) toast(`تمت إضافة ${r.added} أسئلة`);
};
$('#importBtn').onclick = () => {
  const m = document.createElement('div'); m.className = 'modal';
  m.innerHTML = `<div class="card" style="max-width:640px"><h3>استيراد أسئلة</h3><p class="small mute">الصق مصفوفة JSON بهذا الشكل:
    [{"text":"السؤال","options":["أ","ب","ج","د"],"correct":[0],"time":30}] (رقم الإجابة الصحيحة يبدأ من 0)</p>
    <textarea rows="8" style="direction:ltr"></textarea><div class="row" style="justify-content:flex-end;margin-top:10px"><button class="btn" data-x>إلغاء</button><button class="btn gold" data-ok>استيراد</button></div></div>`;
  m.onclick = async e => {
    if (e.target === m || e.target.dataset.x !== undefined) return m.remove();
    if (e.target.dataset.ok !== undefined) {
      let arr; try { arr = JSON.parse(m.querySelector('textarea').value); } catch (err) { return toast('صيغة JSON غير صحيحة', 1); }
      const r = await act('addQuestions', arr); if (r.ok) { toast(`تمت إضافة ${r.added} أسئلة${r.errors.length ? ` وتجاهل ${r.errors.length}` : ''}`); m.remove(); }
    }
  };
  document.body.appendChild(m);
};

/* ---------- settings ---------- */
const NUM = ['startScore', 'defaultTime', 'numOptions', 'maxCorrect', 'bonusValue', 'limitCount', 'questionCount', 'reviveScore'];
const SEL = ['bonusMode', 'endMode'];
const BOOL = ['bonusEnabled', 'limitEnabled', 'lastStanding', 'allowRevive', 'autoReveal', 'autoBoard', 'lateJoin'];
$('#presets').innerHTML = [5, 10, 15, 20].map(n => `<button type="button" class="btn sm" data-n="${n}">${n} أسئلة</button>`).join('') + '<span class="small mute" style="align-self:center">أو اكتب عدداً مخصصاً</span>';
$('#presets').onclick = e => { if (e.target.dataset.n) { $('#questionCount').value = e.target.dataset.n; $('#endMode').value = 'count'; sfDirty = true; syncSf(); } };
$('#sf').addEventListener('input', () => { sfDirty = true; syncSf(); });
function syncSf() {
  $('#questionCount').disabled = $('#endMode').value !== 'count';
  $('#bonusValue').disabled = !$('#bonusEnabled').checked || $('#bonusMode').value === 'min';
  $('#bonusMode').disabled = !$('#bonusEnabled').checked;
  $('#limitCount').disabled = !$('#limitEnabled').checked;
  $('#reviveScore').disabled = !$('#allowRevive').checked;
  $('#startScore').disabled = S && S.phase !== 'lobby';
  $('#sfNote').textContent = S && S.phase !== 'lobby' ? 'رصيد البداية يتغير فقط قبل بدء اللعبة.' : (sfDirty ? 'تغييرات غير محفوظة' : '');
}
function fillSettings() {
  if (sfDirty) return syncSf();
  const s = S.settings;
  NUM.concat(SEL).forEach(k => { $('#' + k).value = s[k]; });
  BOOL.forEach(k => { $('#' + k).checked = !!s[k]; });
  syncSf();
}
$('#sf').onsubmit = async e => {
  e.preventDefault();
  const p = {};
  NUM.forEach(k => p[k] = Number($('#' + k).value));
  SEL.forEach(k => p[k] = $('#' + k).value);
  BOOL.forEach(k => p[k] = $('#' + k).checked);
  const r = await act('settings', p);
  if (r.ok) { sfDirty = false; toast('تم حفظ الإعدادات'); fillSettings(); if (!editing) drawOptInputs(); }
};

setInterval(() => { if (S && S.phase === 'question' && S.question) renderTimer($('#timer'), S.question, S.paused); }, 200);

broadcast();
})();
