'use strict';
// Simple durable JSON database: every room is saved to disk (atomic write, debounced).
// Rooms survive page refreshes, dropped connections and server restarts (as long as the disk persists).
const fs = require('fs');
const path = require('path');

const DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
const FILE = path.join(DIR, 'rooms.json');
const MAX_AGE = 1000 * 60 * 60 * 24 * 14; // drop rooms idle for 14 days

function load() {
  const rooms = new Map();
  try {
    const raw = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    const now = Date.now();
    for (const r of raw) if (now - (r.updatedAt || r.createdAt) < MAX_AGE) rooms.set(r.id, r);
  } catch (e) {
    if (e.code !== 'ENOENT') console.error('store: could not read', e.message);
  }
  return rooms;
}

let timer = null;
function save(rooms, immediate = false) {
  const write = () => {
    timer = null;
    try {
      fs.mkdirSync(DIR, { recursive: true });
      const tmp = FILE + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify([...rooms.values()]));
      fs.renameSync(tmp, FILE);
    } catch (e) { console.error('store: could not write', e.message); }
  };
  if (immediate) { if (timer) clearTimeout(timer); return write(); }
  if (!timer) timer = setTimeout(write, 400);
}

module.exports = { load, save, FILE };
