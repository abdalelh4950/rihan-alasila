(async () => {
let animated = '', S = null, P = null, viewKey = '', alloc = [], prevPhase = null, kicked = false, uid = null;
let joinN = 0, betN = 0, myName = '', pendingBet = null, hostHere = false;
const app = $('#app');
const LS = k => { try { return localStorage.getItem(k); } catch (e) { return null; } };
const LSset = (k, v) => { try { localStorage.setItem(k, v); } catch (e) {} };
$('#mute').onclick = () => { Sound.on = !Sound.on; $('#mute').textContent = Sound.on ? '🔊' : '🔇'; };
const fatal = (t, d) => { viewKey = 'fatal'; app.innerHTML = `<div class="big-msg card" style="margin-top:6vh"><h2></h2><p class="mute"></p></div>`; app.querySelector('h2').textContent = t; app.querySelector('p').textContent = d || ''; };

const [db, room, user] = await Promise.all([claude.use('db'), claude.use('room'), claude.use('user')]);
if (!ROOM) return fatal('الرابط ناقص', 'افتح الرابط كامل زي ما وصلك من الهوست.');
if (!db || !user) return fatal('تعذر الاتصال', 'تأكد من الإنترنت وحدّث الصفحة.');
if (!room) return fatal('تعذر الاتصال', 'تأكد من الإنترنت وحدّث الصفحة.');
uid = await user.id();
room.presence({ uid });
myName = LS('rihan:'+uid+':name') || '';

function showJoin(msg) {
  viewKey = 'join';
  app.innerHTML = `<section class="card" style="max-width:460px;margin:8vh auto 0">
    <h1>رهان الأسئلة</h1><p class="mute">اكتب اسمك وادخل اللعبة</p>
    <form id="jf"><label for="nm">اسمك</label><input id="nm" maxlength="24" autocomplete="nickname" required>
    <button class="btn gold big" style="width:100%;margin-top:14px">دخول اللعبة</button></form>
    <p class="small" style="color:var(--bad)" id="jmsg"></p></section>`;
  $('#nm').value = myName;
  if (msg) $('#jmsg').textContent = msg;
  $('#jf').onsubmit = e => { e.preventDefault(); Sound.init(); join($('#nm').value); };
}
function join(name) {
  name = String(name || '').trim().slice(0, 24);
  if (!name) return;
  if (!hostHere) toast('الهوست مو متصل الحين، بتدخل أول ما يفتح الصفحة', 1);
  myName = name; LSset('rihan:'+uid+':name', name);
  joinN++;
  room.presence({ name, nj: joinN });
  viewKey = 'joining';
  app.innerHTML = '<div class="big-msg"><h3>جاري الدخول...</h3><div class="wait-dots"><span></span><span></span><span></span></div></div>';
}

room.onPeers(ch => {
  hostHere = ch.peers.some(p => !p.isMe && p.presence && p.presence.host);
  const hb = $('#hostOff');
  if (hb) hb.classList.toggle('hide', hostHere || !P || P.phase === 'ended');
});

function viewFromPub(pub) {
  const board = pub.board || [];
  const me = board.find(p => p.id === uid);
  if (!me) return null;
  const q = pub.question;
  const showQ = q && ['question', 'locked', 'reveal'].includes(pub.phase);
  const answered = (pub.answered || []).includes(uid);
  let myBet = null;
  if (showQ) {
    if (pub.bets && pub.bets[uid]) myBet = pub.bets[uid];
    else if (answered) { try { myBet = JSON.parse(LS('rihan:'+uid+':bet:' + q.qid + ':' + q.number) || 'null'); } catch (e) {} if (!myBet) myBet = q.options.map(() => 0); }
  }
  return {
    ...pub, me, playersCount: board.length, activeCount: board.filter(p => p.status === 'active').length,
    question: showQ ? q : null, myBet,
    myResult: pub.phase === 'reveal' && pub.results ? pub.results[uid] || null : null,
    canAnswer: pub.phase === 'question' && !pub.paused && me.status === 'active' && !answered,
    dist: pub.phase === 'reveal' ? pub.dist : null,
    board: pub.showBoard || pub.phase === 'ended' ? board : null,
  };
}

function onPub(pub) {
  P = pub;
  const err = (pub.errors || {})[uid];
  if (err && err.code === 'kicked') {
    kicked = true; room.presence({ name: null, bet: null });
    $('#top').classList.add('hide');
    return fatal('تم إخراجك من الغرفة', 'أخرجك الهوست من هذه اللعبة.');
  }
  if (pendingBet) {
    if ((pub.answered || []).includes(uid)) { pendingBet.res({ ok: true }); pendingBet = null; }
    else if (err && err.code === 'bet' && err.k === pendingBet.k) { pendingBet.res({ error: err.msg }); pendingBet = null; }
  }
  const st = viewFromPub(pub);
  if (!st) {
    $('#top').classList.add('hide');
    if (err && err.code === 'join' && err.k === myName + ':' + joinN) return showJoin(err.msg);
    if (viewKey === 'joining') return;
    return showJoin();
  }
  if (pub.phase === 'question' && prevPhase !== 'question' && prevPhase !== null) Sound.question();
  if (pub.phase === 'locked' && prevPhase === 'question') Sound.timeup();
  S = st;
  $('#top').classList.remove('hide');
  $('#meName').textContent = st.me.name;
  $('#meChip').innerHTML = chip(st.me.status);
  countTo($('#meScore'), st.me.score);
  render();
  if (st.phase === 'reveal' && prevPhase !== 'reveal' && prevPhase !== null && st.myResult) {
    const r = st.myResult;
    if (r.out) Sound.out(); else if (r.kept > 0 || r.lost === 0) Sound.correct(); else Sound.wrong();
    if (r.bonus) Sound.bonus();
  }
  if (st.phase === 'ended' && prevPhase !== 'ended' && prevPhase !== null) { Sound.win(); confetti(); }
  prevPhase = st.phase;
}

function sendBet(a) {
  const q = S.question;
  betN++;
  const k = q.qid + ':' + q.number;
  LSset('rihan:'+uid+':bet:' + k, JSON.stringify(a));
  room.presence({ bet: { k, a, n: betN } });
  return new Promise(res => {
    pendingBet = { k: k + ':' + betN, res };
    setTimeout(() => { if (pendingBet && pendingBet.res === res) { pendingBet = null; res({ error: hostHere ? 'ما وصل رد من الهوست، حاول مرة ثانية' : 'الهوست غير متصل الحين' }); } }, 9000);
  });
}

let loaded = false;
const loadTimer = setTimeout(() => { if (!loaded) fatal('الهوست لم يفتح اللعبة بعد', 'انتظر الهوست يفتح الصفحة عنده، وبتشتغل عندك تلقائياً.'); }, 10000);
db.doc('live/state').onSnapshot(s => {
  if (!s.exists) { if (!(s.metadata && s.metadata.fromCache)) { loaded = true; clearTimeout(loadTimer); fatal('الهوست لم يفتح اللعبة بعد', 'انتظر الهوست يفتح الصفحة عنده، وبتشتغل عندك تلقائياً.'); } return; }
  loaded = true; clearTimeout(loadTimer);
  if (viewKey === 'fatal' && !kicked) viewKey = '';
  if (!kicked) onPub(s.data());
}, e => fatal('تعذر قراءة اللعبة', 'حدّث الصفحة وحاول مرة ثانية.'));


function key() {
  const q = S.question;
  return [S.phase, q && q.qid, q && q.number, S.canAnswer, !!S.myBet, S.paused, S.showBoard, S.me.status, S.phase === 'ended' ? S.board?.length : ''].join('|');
}

function render() {
  const k = key();
  if (k === viewKey) return patch();
  viewKey = k;
  const p = S.phase;
  if (p === 'lobby') return lobby();
  if (p === 'ended') return ended();
  if (p === 'ready') return ready();
  if (p === 'question' && S.canAnswer) return betting();
  return questionView();
}

function patch() {
  const a = $('#answered'); if (a && S.question) a.textContent = `${S.question.answered} من ${S.question.eligible} أكدوا إجاباتهم`;
  const pc = $('#pcount'); if (pc) pc.textContent = S.playersCount;
}

function lobby() {
  app.innerHTML = `<section class="big-msg card" style="margin-top:6vh">
    <h2>أنت داخل، ${esc(S.me.name)}</h2>
    <p class="mute">بانتظار الهوست لبدء اللعبة</p>
    <div class="wait-dots" style="margin:20px 0"><span></span><span></span><span></span></div>
    <p>عدد المتسابقين: <b id="pcount">${S.playersCount}</b></p>
    <p class="small mute">رصيد البداية ${S.startScore} نقطة. وزّعها على الإجابات، والنقاط على الإجابات الخاطئة تضيع.</p>
    ${S.limitEnabled ? `<p class="small mute">لكل متسابق ${S.limitCount} مشاركات فقط.</p>` : ''}
  </section>`;
}

function statusNote() {
  const st = S.me.status;
  if (st === 'out') return `<div class="card big-msg"><div class="outbig">OUT</div><p>خلصت نقاطك وخرجت من اللعبة. تقدر تتابع النتائج.</p></div>`;
  if (st === 'exhausted') return `<div class="card big-msg"><h2>استنفدت مشاركاتك</h2><p class="mute">شاركت في ${S.me.participations} أسئلة، وهو الحد المسموح. تابع اللعبة وشوف النتائج.</p></div>`;
  return '';
}

function ready() {
  app.innerHTML = `${statusNote()}<section class="big-msg"><h2>${S.asked ? 'استعد للسؤال التالي' : 'بدأت اللعبة! استعد'}</h2>
    <div class="wait-dots" style="margin:18px 0"><span></span><span></span><span></span></div>
    <p class="mute">ترتيبك الحالي: <b>${S.me.rank}</b> من ${S.playersCount}</p></section>
    ${S.board ? `<section class="card"><h3>الترتيب</h3>${boardTable(S.board, S.me.id)}</section>` : ''}`;
}

function qHeader() {
  const q = S.question;
  const count = S.endMode === 'count' ? ` من ${S.questionCount}` : '';
  return `<div class="row" style="margin-top:10px">
    <div class="grow"><div class="small mute">السؤال ${q.number}${count}${q.multi ? ` · <b style="color:var(--gold)">${q.correctCount} إجابات صحيحة</b>` : ''}</div>
    <div class="qtext"></div></div>
    ${S.phase === 'question' ? '<div class="timer" id="timer"><b></b></div>' : ''}</div>`;
}
function fillQText() { const t = app.querySelector('.qtext'); if (t) t.textContent = S.question.text; }

function betting() {
  const q = S.question;
  const dk = 'draft:' + room + ':' + q.qid + ':' + q.number;
  try { alloc = JSON.parse(sessionStorage.getItem(dk) || 'null'); } catch (e) { alloc = null; }
  if (!Array.isArray(alloc) || alloc.length !== q.options.length) alloc = q.options.map(() => 0);
  const bal = S.me.score;
  const step = bal >= 200 ? 10 : bal >= 40 ? 5 : 1;
  app.innerHTML = `${qHeader()}
    ${q.multi && S.bonusEnabled ? `<p class="small" style="color:var(--gold);margin-top:-6px">لو غطّيت كل الإجابات الصحيحة تاخذ بونص ${S.bonusMode === 'min' ? 'يساوي أقل مبلغ وضعته على إجابة صحيحة' : S.bonusMode === 'fixed' ? S.bonusValue + ' نقطة' : S.bonusValue + '% من نقاطك على الإجابات الصحيحة'}</p>` : ''}
    <div class="opts">${q.options.map((o, i) => `<div class="opt" style="--c:var(--o${i})">
      <div class="row"><span class="lt">${LETTERS[i]}</span><span class="tx grow" data-o="${i}"></span></div>
      <div class="stake"><button class="btn" data-m="${i}" aria-label="أنقص">−</button>
      <input type="number" inputmode="numeric" min="0" max="${bal}" id="s${i}" value="${alloc[i]}" aria-label="نقاط الخيار ${LETTERS[i]}">
      <button class="btn" data-p="${i}" aria-label="زد">+</button></div>
      <div class="quick"><button class="btn sm" data-all="${i}">الكل</button><button class="btn sm" data-half="${i}">النصف</button><button class="btn sm" data-z="${i}">صفر</button></div>
    </div>`).join('')}</div>
    <div class="foot"><div class="row"><div class="grow"><div class="left" id="left"></div><div class="small mute" id="answered"></div></div>
    <button class="btn gold big" id="confirm">تأكيد الإجابة</button></div></div>`;
  fillQText();
  app.querySelectorAll('[data-o]').forEach(el => el.textContent = q.options[el.dataset.o]);
  const sum = () => alloc.reduce((a, b) => a + b, 0);
  const sync = () => {
    alloc.forEach((v, i) => { const inp = $('#s' + i); if (document.activeElement !== inp) inp.value = v; });
    const s = sum(), left = bal - s;
    const L = $('#left');
    L.textContent = left >= 0 ? `وزّعت ${s} من ${bal} · المتبقي ${left}` : `تجاوزت رصيدك بـ ${-left} نقطة`;
    L.classList.toggle('over', left < 0);
    $('#confirm').disabled = s <= 0 || left < 0;
    try { sessionStorage.setItem(dk, JSON.stringify(alloc)); } catch (e) {}
  };
  const set = (i, v) => { v = Math.max(0, Math.round(Number(v) || 0)); const others = sum() - alloc[i]; alloc[i] = Math.min(v, bal - others); sync(); };
  app.querySelector('.opts').addEventListener('click', e => {
    const d = e.target.dataset;
    if (d.p) set(+d.p, alloc[d.p] + step);
    if (d.m) set(+d.m, alloc[d.m] - step);
    if (d.all) set(+d.all, bal);
    if (d.half) set(+d.half, Math.floor(bal / 2));
    if (d.z) set(+d.z, 0);
  });
  app.querySelectorAll('input[type=number]').forEach((inp, i) => {
    inp.addEventListener('input', () => { const v = Math.max(0, Math.round(Number(inp.value) || 0)); alloc[i] = v; sync(); });
    inp.addEventListener('blur', () => set(i, alloc[i]));
  });
  $('#confirm').onclick = async () => {
    const s = sum();
    const ok = await confirmBox('تأكيد الإجابة', `بتراهن بـ ${s} نقطة${bal - s ? ` ويبقى ${bal - s} خارج الرهان` : ''}. ما تقدر تعدّل بعد التأكيد.`, 'أكّد');
    if (!ok) return;
    $('#confirm').disabled = true;
    const r = await sendBet(alloc.slice());
    if (r.error) { toast(r.error, 1); $('#confirm').disabled = false; return; }
    sessionStorage.removeItem(dk);
    toast('تم تأكيد إجابتك');
  };
  sync(); patch();
}

function optionsReadOnly(showMine) {
  const q = S.question, rv = q.revealed && q.correct;
  const dist = S.dist, totalPts = dist ? dist.points.reduce((a, b) => a + b, 0) || 1 : 1;
  return `<div class="opts">${q.options.map((o, i) => {
    const isC = rv && q.correct.includes(i);
    const cls = rv ? (isC ? 'correct' : 'wrong') : '';
    const mine = S.myBet ? S.myBet[i] : 0;
    return `<div class="opt ${cls}" style="--c:var(--o${i})">${rv ? `<span class="mark">${isC ? '✓' : '✗'}</span>` : ''}
      <div class="row"><span class="lt">${LETTERS[i]}</span><span class="tx grow" data-o="${i}"></span></div>
      ${showMine && S.myBet ? `<div style="margin-top:8px">رهانك: <b style="font-size:20px">${mine}</b></div>` : ''}
      ${dist ? `<div class="bars small mute" style="--c:var(--o${i})">${Math.round(dist.points[i] / totalPts * 100)}% من النقاط · ${dist.people[i]} متسابق<div class="b"><i style="width:${dist.points[i] / totalPts * 100}%"></i></div></div>` : ''}
    </div>`;
  }).join('')}</div>`;
}

function resultCard() {
  const r = S.myResult;
  if (!r) return S.me.status === 'active' || S.myBet ? `<div class="card result"><h3>ما شاركت في هذا السؤال</h3><p class="mute">رصيدك ما تغيّر.</p></div>` : '';
  const d = r.after - r.before;
  return `<div class="card result">
    ${r.out ? '<div class="outbig">OUT</div>' : `<h2>${d > 0 ? 'ممتاز!' : d === 0 ? 'سلِمت' : r.kept > 0 ? 'نجوت بجزء' : 'خسارة'}</h2>`}
    <div class="score" id="rscore" data-v="${r.before}">${r.before}</div>
    <div class="delta ${d >= 0 ? 'up' : 'down'}">${d >= 0 ? '+' : ''}${d}</div>
    <div class="grid3"><div><span class="small mute">على الصحيح</span><b style="color:var(--ok)">${r.kept}</b></div>
    <div><span class="small mute">خسرت</span><b style="color:var(--bad)">${r.lost}</b></div>
    <div><span class="small mute">بونص</span><b style="color:var(--gold)">${r.bonus ? '+' + r.bonus : 0}</b></div></div>
  </div>`;
}

function questionView() {
  const q = S.question;
  if (!q) return ready();
  let msg = '';
  if (S.phase === 'question') {
    if (S.paused) msg = '<div class="card big-msg"><h2>⏸ اللعبة متوقفة مؤقتاً</h2></div>';
    else if (S.myBet) msg = '<div class="card big-msg"><h3>تم تأكيد إجابتك ✓</h3><p class="mute" id="answered"></p></div>';
  } else if (S.phase === 'locked') msg = '<div class="card big-msg"><h3>انتهى الوقت</h3><p class="mute">بانتظار إعلان الإجابة الصحيحة...</p></div>';
  const note = S.myBet ? '' : statusNote();
  app.innerHTML = `${S.phase === 'reveal' ? resultCard() : note}${qHeader()}${msg}${optionsReadOnly(true)}
    ${S.board ? `<section class="card" style="margin-top:16px"><h3>الترتيب</h3>${boardTable(S.board, S.me.id)}</section>` : ''}`;
  fillQText();
  app.querySelectorAll('[data-o]').forEach(el => el.textContent = q.options[el.dataset.o]);
  const rs = $('#rscore');
  if (rs) { const ak = q.qid + ':' + q.number; if (animated === ak) { rs.textContent = S.myResult.after; rs.dataset.v = S.myResult.after; } else { animated = ak; setTimeout(() => countTo(rs, S.myResult.after), 400); } }
  patch();
}

function ended() {
  const b = S.board || [];
  const w = b.find(p => p.id === S.winnerId) || b[0];
  app.innerHTML = `<section class="big-msg"><p class="mute">${esc(END_REASONS[S.endReason] || 'انتهت الجولة')}</p>
    <h1>الفائز: <span style="color:var(--gold)" id="wn"></span></h1>${podium(b)}
    <h3>مركزك: ${S.me.rank} من ${b.length} · رصيدك النهائي ${S.me.score}</h3></section>
    <section class="card">${boardTable(b, S.me.id)}</section>`;
  $('#wn').textContent = w ? w.name : '-';
}

setInterval(() => { if (S && S.phase === 'question' && S.question) renderTimer($('#timer'), S.question, S.paused); }, 200);
})();
