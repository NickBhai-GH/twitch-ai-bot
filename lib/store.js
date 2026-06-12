'use strict';

// Tiny JSON persistence with atomic writes. Each "collection" is one file in data/.
// Files are human-readable so you can hand-edit commands/timers/filters if you want.

const fs = require('fs');
const path = require('path');

const DIR = path.join(__dirname, '..', 'data');
fs.mkdirSync(DIR, { recursive: true });

function file(name) {
  return path.join(DIR, name + '.json');
}

function load(name, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file(name), 'utf8'));
  } catch {
    return fallback;
  }
}

// Atomic: write to a temp file then rename, so a crash mid-write can't corrupt data.
function save(name, data) {
  const tmp = file(name) + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  fs.renameSync(tmp, file(name));
}

module.exports = { load, save, DIR };
