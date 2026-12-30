// The notes of each conversation as a file, so that the notes of an earlier call can be opened again
// without asking the model once more. Pure Node.
'use strict';
const fs = require('fs');
const path = require('path');

const KEEP = ['id', 'title', 'number', 'startedAt', 'summary', 'tasks', 'nextTask', 'updatedAt', 'finished'];
const fileOf = (dir, id) => path.join(dir, `${String(id).replace(/[^\w.-]+/g, '_').slice(0, 120)}.json`);

function createStore(dir) {
  return {
    // The notes kept for a conversation, or null.
    load(id) {
      try {
        const n = JSON.parse(fs.readFileSync(fileOf(dir, id), 'utf8'));
        return n && n.id === id && Array.isArray(n.summary) && Array.isArray(n.tasks) ? n : null;
      } catch { return null; }
    },
    save(n) {
      if (!n.updatedAt) return;  // nothing written yet
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(fileOf(dir, n.id), JSON.stringify(Object.fromEntries(KEEP.map(k => [k, n[k]])), null, 2));
    },
    remove(id) { fs.rmSync(fileOf(dir, id), { force: true }); },
  };
}

module.exports = { createStore };
