/* Firebase bridge: gives host.js / play.js the same small API (db, room, user)
   they use, backed by Firebase Realtime Database + anonymous auth. */
(function () {
  const ROOM = (location.hash.slice(1) || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  window.ROOM = ROOM;
  let readyP = null;
  function ready() {
    if (readyP) return readyP;
    readyP = new Promise((resolve, reject) => {
      if (!window.FIREBASE_CONFIG || !window.firebase) return reject(new Error('config'));
      if (!firebase.apps.length) {
        firebase.initializeApp(window.FIREBASE_CONFIG);
        if (window.FB_EMU) { firebase.auth().useEmulator('http://127.0.0.1:9099', { disableWarnings: true }); firebase.database().useEmulator('127.0.0.1', 9000); }
      }
      const auth = firebase.auth();
      const un = auth.onAuthStateChanged(u => {
        if (u) { un(); resolve(u.uid); }
        else auth.signInAnonymously().catch(reject);
      });
    });
    return readyP;
  }
  window.fbReady = ready;

  // normalise data that Firebase drops (empty arrays/objects) or turns into objects
  const arr = v => Array.isArray(v) ? v : v && typeof v === 'object' ? Object.values(v) : [];
  function fixRoom(R) {
    R.players = R.players || {};
    R.questions = arr(R.questions).map(q => ({ ...q, options: arr(q.options), correct: arr(q.correct) }));
    R.used = arr(R.used);
    if (R.current) {
      R.current.bets = R.current.bets || {};
      for (const b of Object.values(R.current.bets)) b.alloc = arr(b.alloc);
      R.current.eligible = arr(R.current.eligible);
      if (R.current.results === undefined) R.current.results = null;
      if (R.current.snapshot) { R.current.snapshot.options = arr(R.current.snapshot.options); R.current.snapshot.correct = arr(R.current.snapshot.correct); }
    }
    for (const p of Object.values(R.players)) { p.history = arr(p.history); }
    ['finish', 'endedAt', 'endReason', 'winnerId', 'current'].forEach(k => { if (R[k] === undefined) R[k] = null; });
    return R;
  }
  function fixPub(P) {
    P.board = arr(P.board);
    P.answered = arr(P.answered);
    P.errors = P.errors || {};
    if (P.question) { P.question.options = arr(P.question.options); if (P.question.correct) P.question.correct = arr(P.question.correct); }
    if (P.bets) for (const k in P.bets) P.bets[k] = arr(P.bets[k]);
    if (P.dist) { P.dist.points = arr(P.dist.points); P.dist.people = arr(P.dist.people); }
    ['finish', 'question', 'results', 'bets', 'dist', 'winnerId', 'endReason'].forEach(k => { if (P[k] === undefined) P[k] = null; });
    return P;
  }
  window.fixRoom = fixRoom;

  const snap = (v, path) => ({ exists: v !== null && v !== undefined, data: () => path === 'pub' ? fixPub(v) : v, metadata: { fromCache: false } });

  async function makeDb() {
    await ready();
    const base = firebase.database().ref('rooms/' + ROOM);
    const map = p => p === 'live/state' ? 'pub' : p.startsWith('data/users/') ? 'priv' : p.replace(/\//g, '_');
    return {
      doc(path) {
        const key = map(path), ref = base.child(key);
        return {
          async get() { const s = await ref.get(); return snap(s.val(), key); },
          async set(d) { if (key === 'pub') d = { ...d, online: true }; await ref.set(d); },
          onSnapshot(fn, onErr) { const h = s => fn(snap(s.val(), key)); ref.on('value', h, onErr); return () => ref.off('value', h); },
        };
      },
    };
  }

  async function makeRoom() {
    const uid = await ready();
    const db = firebase.database();
    const base = db.ref('rooms/' + ROOM);
    const meta = (await base.child('meta').get()).val();
    const isHost = !!(meta && meta.host === uid);
    const conn = db.ref('.info/connected');
    let mine = {};
    if (isHost) base.child('pub/online').onDisconnect().set(false);
    const inbox = base.child('inbox/' + uid);
    return {
      async presence(patch) {
        if (isHost) return;
        mine = { ...mine, ...patch };
        const up = { on: true };
        for (const k in patch) up[k] = patch[k] === undefined ? null : patch[k];
        await inbox.update(up);
      },
      onPeers(fn, onErr) {
        if (isHost) {
          // every player's inbox entry is their "presence"
          const h = s => {
            const v = s.val() || {};
            const peers = Object.entries(v).map(([id, p]) => ({ peer: id, by: id, isMe: false, kind: 'viewer', guest: false, presence: p || {} }));
            fn({ peers, joined: [], left: [], updated: [] });
          };
          base.child('inbox').on('value', h, onErr);
          return () => base.child('inbox').off('value', h);
        }
        const h = s => fn({ peers: s.val() === true ? [{ isMe: false, presence: { host: true } }] : [], joined: [], left: [], updated: [] });
        base.child('pub/online').on('value', h);
        return () => base.child('pub/online').off('value', h);
      },
      onConnection(fn) {
        const h = s => {
          const c = s.val() === true;
          if (c && !isHost) { inbox.onDisconnect().update({ on: false }); if (Object.keys(mine).length) inbox.update({ on: true }); }
          if (c && isHost) { base.child('pub/online').onDisconnect().set(false); }
          fn(c);
        };
        conn.on('value', h);
        return () => conn.off('value', h);
      },
      isHost,
    };
  }

  const cache = {};
  window.claude = {
    use(name) {
      if (cache[name]) return cache[name];
      const p = name === 'db' ? makeDb() : name === 'room' ? makeRoom()
        : name === 'user' ? ready().then(uid => ({ id: async () => uid, canEdit: async () => false })) : Promise.resolve(null);
      cache[name] = p.catch(e => { console.error(e); return null; });
      return cache[name];
    },
  };

  // create a brand-new room owned by this browser
  window.createRoom = async function () {
    const uid = await ready();
    const A = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
    for (let i = 0; i < 6; i++) {
      const code = Array.from(crypto.getRandomValues(new Uint8Array(6)), b => A[b % A.length]).join('');
      const ref = firebase.database().ref('rooms/' + code + '/meta');
      try { await ref.set({ host: uid, at: Date.now() }); return code; } catch (e) { /* taken: try another */ }
    }
    throw new Error('تعذر إنشاء الغرفة');
  };
})();
