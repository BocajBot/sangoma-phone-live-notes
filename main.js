// Live Notes: a plugin for the unofficial Sangoma Phone builds (sangoma-phone-linux, plugin API 6).
// During a call, a small panel in the top right corner of the window keeps a summary of the
// conversation so far and a list of the requests made in it, each with the details given about it.
// The notes are written by a language model from the transcript that the Call Transcription plugin
// publishes, and are brought up to date while nobody is speaking.
'use strict';
const { createClient, target, missing } = require('./lib/llm');
const notes = require('./lib/notes');

const SOURCE = 'transcription';   // the plugin whose transcript the notes are written from
const MAX_WAIT = 20000;           // someone talks on without a pause: update after this long anyway
const AFTER_ERROR = 20000;        // a failed request is not repeated sooner than this
const WIDTH = 340, COLLAPSED = 46, TALLEST = 640;

let api, client, overlay, timer = null;
let current = null;       // the notes on show: of the call in progress, or of the last one until closed
let busy = false;         // a request to the model is out
let speaking = false, quietSince = 0;
let freshAt = 0;          // when the oldest sentence not yet in the notes arrived
let askedAt = 0, waitUntil = 0;
let closed = false, collapsed = false, height = 160;
const now = () => Date.now();
const settings = () => api.settings.get();

const view = () => {
  const s = settings(), n = current;
  return {
    missing: missing(s), sourceOn: api.pluginInfo ? api.pluginInfo(SOURCE).running : true, busy, collapsed,
    notes: n && { id: n.id, title: n.title, number: n.number, live: n.live, test: n.test, summary: n.summary, tasks: n.tasks, updatedAt: n.updatedAt, error: n.error, lines: n.lines.length, behind: n.lines.length - n.taken },
  };
};
const push = () => api.send('state', view());
const place = () => overlay && overlay.resize({ width: WIDTH, height: collapsed ? COLLAPSED : Math.min(TALLEST, Math.max(COLLAPSED, height)), top: settings().top, right: settings().right });
function show() { closed = false; place(); overlay.show(); push(); }

// Is it time to bring the notes up to date? Then do it.
function tick() {
  const n = current, t = n && target(settings());
  if (!n || busy || !t || now() < waitUntil) return;
  const last = !n.live && !n.finished && n.lines.length > 0;   // the call is over: once more, from the whole transcript
  if (!last && n.lines.length <= n.taken) return;
  if (n.live) {
    if (now() - askedAt < settings().gap * 1000) return;
    const quiet = !speaking && now() - quietSince >= settings().quiet * 1000;
    if (!quiet && now() - freshAt < MAX_WAIT) return;
  }
  busy = true;
  askedAt = now();
  const taken = n.lines.length;
  push();
  client.ask(t, notes.messages(n, { whole: last }), { think: !!settings().think }).then(text => {
    notes.apply(n, notes.parse(text), { taken, now: now() });
    if (last) n.finished = true;
  }).catch(e => {
    n.error = e.message;
    waitUntil = now() + AFTER_ERROR;
    if (last) n.finished = true;  // the notes made during the call stand
    api.log('notes not updated:', e.message);
  }).finally(() => {
    busy = false;
    freshAt = n.lines.length > n.taken ? now() : 0;
    push();
  });
}

function onConversation(c) {
  if (!c || !c.id || (c.test && !settings().tests)) return;
  if (!current || current.id !== c.id) {
    if (!c.live) return;  // the end of a call these notes never saw begin
    current = notes.create(c);
    waitUntil = 0; freshAt = 0;
    if (settings().autoShow) show(); else closed = true;
  }
  const n = current, lines = Array.isArray(c.lines) ? c.lines : [];
  if (lines.length > n.lines.length && !freshAt) freshAt = now();
  Object.assign(n, { title: c.display || '', number: c.number || '', live: !!c.live, test: !!c.test, lines });
  n.taken = Math.min(n.taken, lines.length);  // a transcript that got shorter (deleted) is read again from there
  push();
  tick();
}

module.exports = {
  activate(pluginApi) {
    api = pluginApi;
    client = createClient();
    current = null; busy = false; speaking = false; closed = false; collapsed = false;
    if (!api.addOverlay || !api.events) { api.log('this build of the app is too old for Live Notes (it needs plugin API 6)'); return; }
    overlay = api.addOverlay({ id: 'notes', file: 'window/notes.html', corner: 'top-right', width: WIDTH, height, top: settings().top, right: settings().right });
    api.events.on(SOURCE, 'conversation', onConversation);
    api.events.on(SOURCE, 'speaking', s => { speaking = !!(s && s.speaking); if (!speaking) quietSince = now(); });
    api.settings.onChange(() => { waitUntil = 0; place(); push(); tick(); });
    api.handle('state', view);
    api.handle('size', h => { const next = Math.ceil(Number(h)) || height; if (next !== height) { height = next; place(); } return true; });
    api.handle('collapse', on => { collapsed = !!on; place(); push(); return collapsed; });
    api.handle('close', () => { closed = true; overlay.hide(); return true; });
    api.handle('settings', () => api.openSettings && api.openSettings());
    api.handle('done', (id, done) => { const t = current && current.tasks.find(x => x.id === id); if (t) { t.done = !!done; push(); } return true; });
    api.handle('remove', id => { if (current) { current.tasks = current.tasks.filter(x => x.id !== id); push(); } return true; });
    api.handle('copy', () => { require('electron').clipboard.writeText(current ? notes.text(current) : ''); return true; });
    api.onAction('show', show);
    timer = setInterval(tick, 500);
    if (timer.unref) timer.unref();
  },
  deactivate() { clearInterval(timer); timer = null; current = null; },
};
