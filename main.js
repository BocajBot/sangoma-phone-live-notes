// Live Notes: a plugin for the unofficial Sangoma Phone builds (sangoma-phone-linux, plugin API 6).
// During a call, a small panel in the top right corner of the window keeps a summary of the
// conversation so far and a list of the requests made in it, each with the details given about it.
// The notes are written by a language model from the transcript that the Call Transcription plugin
// publishes, and are brought up to date while nobody is speaking.
'use strict';
const { createClient, target, missing } = require('./lib/llm');
const notes = require('./lib/notes');
const { createStore } = require('./lib/store');
const { createModels } = require('./lib/models');

const SOURCE = 'transcription';   // the plugin whose transcript the notes are written from
const MAX_WAIT = 20000;           // someone talks on without a pause: update after this long anyway
const AFTER_ERROR = 20000;        // a failed request is not repeated sooner than this
const WIDTH = 340, COLLAPSED = 46, TALLEST = 640;

let api, client, overlay, store, timer = null;
let current = null;       // the notes of the call in progress, or of the last one
let past = null;          // the notes of an earlier call, while one is opened: they are on show instead
let writing = false;      // the notes of that earlier call are being written
let busy = false;         // a request to the model is out
let speaking = false, quietSince = 0;
let freshAt = 0;          // when the oldest sentence not yet in the notes arrived
let askedAt = 0, waitUntil = 0;
let closed = false, collapsed = false, height = 160;
const now = () => Date.now();
const settings = () => api.settings.get();

const onShow = () => past || current;
const view = () => {
  const s = settings(), n = onShow();
  return {
    missing: missing(s), sourceOn: api.pluginInfo ? api.pluginInfo(SOURCE).running : true, busy: past ? writing : busy, collapsed,
    past: !!past,  // an earlier call: its notes are written when asked for, not on their own
    notes: n && { id: n.id, title: n.title, number: n.number, startedAt: n.startedAt, live: n.live, test: n.test, summary: n.summary, tasks: n.tasks, updatedAt: n.updatedAt, error: n.error, lines: n.lines.length, behind: n.lines.length - n.taken },
  };
};
// The notes are kept as files (unless switched off), so an earlier call's notes can be opened again.
const keep = n => { if (settings().save !== false && !n.test) { try { store.save(n); } catch (e) { api.log('notes not saved:', e.message); } } };
const push = () => api.send('state', view());
const place = () => overlay && overlay.resize({ width: WIDTH, height: collapsed ? COLLAPSED : Math.min(TALLEST, Math.max(COLLAPSED, height)), top: settings().top, right: settings().right, bottom: settings().right });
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
    notes.apply(n, notes.parse(text), { taken, now: now(), completed: settings().completed });
    if (last) n.finished = true;
    keep(n);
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
    past = null;  // a call is on: its notes are the ones to see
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

// An earlier call was opened on the Transcripts page (c: its conversation), or left again (null).
// Its notes come from the file kept for it; if there is none, the panel offers to write them.
function onSelected(c) {
  if (!c || !c.id || (current && current.id === c.id)) { if (past) { past = null; push(); } return; }
  if (past && past.id === c.id) { past.lines = c.lines || []; return; }
  const n = notes.create(c), kept = settings().save !== false && store.load(c.id);
  Object.assign(n, kept || {}, { title: c.display || '', number: c.number || '', startedAt: c.startedAt || 0, live: false, test: !!c.test, finished: true, lines: Array.isArray(c.lines) ? c.lines : [] });
  n.taken = n.lines.length;
  past = n;
  push();
}
// Writes (or writes again) the notes of the earlier call on show, from its whole transcript.
function write() {
  const n = past, t = n && target(settings());
  if (!n || writing || !t || !n.lines.length) return false;
  writing = true;
  const fresh = Object.assign(notes.create(n), { title: n.title, number: n.number, startedAt: n.startedAt, live: false, test: n.test, finished: true, lines: n.lines });
  n.error = '';
  push();
  client.ask(t, notes.messages(fresh, { whole: true }), { think: !!settings().think }).then(text => {
    notes.apply(fresh, notes.parse(text), { now: now(), completed: settings().completed });
    if (past === n) past = fresh;
    keep(fresh);
  }).catch(e => {
    n.error = e.message;
    api.log('notes not written:', e.message);
  }).finally(() => { writing = false; push(); });
  return true;
}

module.exports = {
  activate(pluginApi) {
    api = pluginApi;
    client = createClient();
    current = null; past = null; writing = false; busy = false; speaking = false; closed = false; collapsed = false;
    store = createStore(require('path').join(api.dataDir || require('os').tmpdir(), 'notes'));
    if (!api.addOverlay || !api.events) { api.log('this build of the app is too old for Live Notes (it needs plugin API 6)'); return; }
    // movable, resizable: app builds with plugin API 8 let the panel be dragged by its title, docked to a side
    // of the window or left floating, and made wider (older builds keep it in the corner)
    overlay = api.addOverlay({ id: 'notes', file: 'window/notes.html', corner: 'top-right', width: WIDTH, height, top: settings().top, right: settings().right, bottom: settings().right, movable: true, resizable: 'width' });
    api.events.on(SOURCE, 'conversation', onConversation);
    api.events.on(SOURCE, 'selected', onSelected);
    api.events.on(SOURCE, 'notes', c => { onSelected(c); show(); });  // "Notes" was pressed on an earlier call
    api.events.on(SOURCE, 'speaking', s => { speaking = !!(s && s.speaking); if (!speaking) quietSince = now(); });
    api.settings.onChange(() => { waitUntil = 0; place(); push(); tick(); });
    // the list of models in the settings (app builds with plugin API 7; older ones show a plain text field... if they accept the setting at all)
    if (api.settings.options) api.settings.options('model', createModels());
    api.handle('state', view);
    api.handle('size', h => { const next = Math.ceil(Number(h)) || height; if (next !== height) { height = next; place(); } return true; });
    api.handle('collapse', on => { collapsed = !!on; place(); push(); return collapsed; });
    api.handle('close', () => { closed = true; overlay.hide(); return true; });
    api.handle('settings', () => api.openSettings && api.openSettings());
    api.handle('write', write);
    api.handle('done', (id, done) => { const n = onShow(), t = n && n.tasks.find(x => x.id === id); if (t) { t.done = !!done; keep(n); push(); } return true; });
    api.handle('remove', id => { const n = onShow(); if (n) { n.tasks = n.tasks.filter(x => x.id !== id); keep(n); push(); } return true; });
    api.handle('copy', () => { const n = onShow(); require('electron').clipboard.writeText(n ? notes.text(n) : ''); return true; });
    api.onAction('show', show);
    timer = setInterval(tick, 500);
    if (timer.unref) timer.unref();
  },
  deactivate() { clearInterval(timer); timer = null; current = null; past = null; },
};
