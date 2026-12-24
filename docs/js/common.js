/* Shared helpers: escaping, toasts, sounds, animated numbers, confetti, clock sync */
const $ = (s, el = document) => el.querySelector(s);
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const LETTERS = ['أ', 'ب', 'ج', 'د', 'هـ', 'و'];
const STATUS = { active: 'نشط', out: 'OUT', exhausted: 'استنفد مشاركاته' };
const chip = s => `<span class="chip ${s}">${STATUS[s] || s}</span>`;

function toast(msg, err) {
  document.querySelectorAll('.toast').forEach(t => t.remove());
  const t = document.createElement('div');
  t.className = 'toast' + (err ? ' err' : '');
  t.textContent = msg;
  document.body.appendChild(t);
  setTimeout(() => t.remove(), 3200);
}

function confirmBox(title, text, okLabel = 'تأكيد') {
  return new Promise(res => {
    const m = document.createElement('div');
    m.className = 'modal';
    m.innerHTML = `<div class="card"><h3></h3><p class="mute"></p><div class="row" style="justify-content:flex-end">
      <button class="btn" data-a="0">إلغاء</button><button class="btn gold" data-a="1"></button></div></div>`;
    m.querySelector('h3').textContent = title;
    m.querySelector('p').textContent = text;
    m.querySelector('[data-a="1"]').textContent = okLabel;
    m.addEventListener('click', e => {
      const a = e.target.dataset.a;
      if (a !== undefined || e.target === m) { m.remove(); res(a === '1'); }
    });
    document.body.appendChild(m);
    m.querySelector('[data-a="1"]').focus();
  });
}

/* clock offset so every device shows the same countdown */
let clockOffset = 0;
const syncClock = serverNow => { if (serverNow) clockOffset = serverNow - Date.now(); };
const now = () => Date.now() + clockOffset;

/* animated number */
function countTo(el, to) {
  const from = Number(el.dataset.v ?? to);
  el.dataset.v = to;
  if (from === to || matchMedia('(prefers-reduced-motion: reduce)').matches) { el.textContent = to; return; }
  const t0 = performance.now(), dur = 900;
  const step = t => {
    const k = Math.min(1, (t - t0) / dur), e = 1 - Math.pow(1 - k, 3);
    el.textContent = Math.round(from + (to - from) * e);
    if (k < 1 && el.dataset.v == to) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

/* sounds (Web Audio, no files needed) */
const Sound = {
  ctx: null, on: true,
  init() { try { this.ctx = this.ctx || new (window.AudioContext || window.webkitAudioContext)(); this.ctx.resume(); } catch (e) {} },
  tone(f, t = 0, d = .15, type = 'sine', v = .18) {
    if (!this.on || !this.ctx) return;
    const c = this.ctx, o = c.createOscillator(), g = c.createGain(), s = c.currentTime + t;
    o.type = type; o.frequency.setValueAtTime(f, s);
    g.gain.setValueAtTime(v, s); g.gain.exponentialRampToValueAtTime(.001, s + d);
    o.connect(g).connect(c.destination); o.start(s); o.stop(s + d + .02);
  },
  tick() { this.tone(880, 0, .06, 'square', .06); },
  question() { [523, 659, 784].forEach((f, i) => this.tone(f, i * .09, .18, 'triangle')); },
  timeup() { this.tone(440, 0, .25, 'sawtooth', .1); this.tone(330, .2, .35, 'sawtooth', .1); },
  correct() { [523, 659, 784, 1047].forEach((f, i) => this.tone(f, i * .08, .25, 'triangle')); },
  wrong() { this.tone(196, 0, .35, 'sawtooth', .14); this.tone(147, .18, .45, 'sawtooth', .14); },
  bonus() { [1047, 1319, 1568, 2093].forEach((f, i) => this.tone(f, .45 + i * .06, .2, 'sine', .12)); },
  out() { [392, 330, 262, 196].forEach((f, i) => this.tone(f, i * .15, .3, 'square', .08)); },
  join() { this.tone(988, 0, .1, 'sine', .1); this.tone(1319, .08, .14, 'sine', .1); },
  win() { [523, 523, 523, 659, 784, 659, 784, 1047].forEach((f, i) => this.tone(f, i * .13, .22, 'triangle', .16)); },
};
document.addEventListener('pointerdown', () => Sound.init(), { once: true });

/* confetti */
function confetti(ms = 3500) {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  let cv = $('#confetti');
  if (!cv) { cv = document.createElement('canvas'); cv.id = 'confetti'; document.body.appendChild(cv); }
  const x = cv.getContext('2d'); cv.width = innerWidth; cv.height = innerHeight;
  const cols = ['#ffc83d', '#ff7a45', '#3aa0ff', '#a06bff', '#19c3b1', '#ff5fa2', '#2fd67f'];
  const ps = Array.from({ length: 160 }, () => ({ x: Math.random() * cv.width, y: -20 - Math.random() * cv.height * .5,
    vx: (Math.random() - .5) * 3, vy: 2 + Math.random() * 4, r: Math.random() * 6, a: Math.random() * 6, c: cols[Math.random() * cols.length | 0] }));
  const t0 = performance.now();
  (function f(t) {
    x.clearRect(0, 0, cv.width, cv.height);
    ps.forEach(p => { p.x += p.vx; p.y += p.vy; p.a += .1; x.save(); x.translate(p.x, p.y); x.rotate(p.a);
      x.fillStyle = p.c; x.fillRect(-4, -2, 8 + p.r, 5); x.restore(); });
    if (t - t0 < ms) requestAnimationFrame(f); else x.clearRect(0, 0, cv.width, cv.height);
  })(t0);
}

function copyText(text) {
  (navigator.clipboard ? navigator.clipboard.writeText(text) : Promise.reject())
    .then(() => toast('تم النسخ'))
    .catch(() => { const t = document.createElement('textarea'); t.value = text; document.body.appendChild(t); t.select();
      try { document.execCommand('copy'); toast('تم النسخ'); } catch (e) { toast('انسخ الرابط يدوياً', 1); } t.remove(); });
}

function emitAsync(socket, ev, data) {
  return new Promise(res => socket.timeout(8000).emit(ev, data, (err, r) => res(err ? { error: 'انقطع الاتصال، حاول مرة أخرى' } : r)));
}

/* timer ring */
function renderTimer(el, q, paused) {
  if (!el || !q) return;
  const left = paused ? q.remainingMs : Math.max(0, q.endsAt - now());
  const s = Math.ceil(left / 1000);
  el.style.setProperty('--p', Math.max(0, Math.min(1, left / q.totalMs)));
  el.classList.toggle('low', s <= 5 && !paused && left > 0);
  const b = el.querySelector('b');
  const txt = paused ? '❚❚' : String(s);
  if (b.textContent !== txt) { b.textContent = txt; if (!paused && s <= 5 && s > 0 && el.dataset.tick !== String(s)) { el.dataset.tick = s; Sound.tick(); } }
}

function boardTable(rows, meId) {
  return `<div class="scroll"><table><thead><tr><th>#</th><th>الاسم</th><th class="num">الرصيد</th><th class="num">شارك</th>
  <th class="num">صح</th><th class="num">خطأ</th><th>الحالة</th></tr></thead><tbody>${rows.map(p => `
  <tr class="${p.status === 'out' ? 'isout' : ''} ${p.id === meId ? 'me' : ''}"><td>${p.rank}</td><td><b>${esc(p.name)}</b></td>
  <td class="num"><b>${p.score}</b></td><td class="num">${p.participations}</td><td class="num">${p.correct}</td><td class="num">${p.wrong}</td>
  <td>${chip(p.status)}</td></tr>`).join('')}</tbody></table></div>`;
}

function podium(rows) {
  const top = rows.slice(0, 3);
  const order = [1, 0, 2].filter(i => top[i]);
  return `<div class="podium">${order.map(i => `<div class="pod p${i + 1}"><div class="nm">${esc(top[i].name)}</div>
    <div class="sc">${top[i].score} نقطة</div><div class="bar">${i + 1}</div></div>`).join('')}</div>`;
}

const END_REASONS = { count: 'اكتمل عدد الأسئلة', allOut: 'خرج جميع المتسابقين', exhausted: 'استنفد الجميع مشاركاتهم',
  last: 'بقي متسابق واحد فقط', manual: 'أنهى الهوست الجولة' };
