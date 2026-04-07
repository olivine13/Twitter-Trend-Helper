const fs = require('fs');
const path = require('path');

function normalizeMode(mode) {
  return mode === 'release' ? 'release' : 'debug';
}

function getBaseDir(mode) {
  const m = normalizeMode(mode);
  return path.join(__dirname, '..', '..', 'data', m);
}

function ensureDir(mode) {
  const baseDir = getBaseDir(mode);
  if (!fs.existsSync(baseDir)) {
    fs.mkdirSync(baseDir, { recursive: true });
  }
}

function saveCollection(date, kolData, mode = 'debug') {
  ensureDir(mode);
  const baseDir = getBaseDir(mode);
  const d = date || new Date().toISOString().slice(0, 10);
  const file = path.join(baseDir, `collection-${d}.json`);
  const payload = {
    date: d,
    mode: normalizeMode(mode),
    collectedAt: new Date().toISOString(),
    kolData: Array.isArray(kolData) ? kolData : []
  };
  fs.writeFileSync(file, JSON.stringify(payload, null, 2), 'utf8');
  return file;
}

function loadCollection(date, mode = 'debug') {
  const baseDir = getBaseDir(mode);
  const d = date || new Date().toISOString().slice(0, 10);
  const file = path.join(baseDir, `collection-${d}.json`);
  if (!fs.existsSync(file)) return null;
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

module.exports = { saveCollection, loadCollection };
