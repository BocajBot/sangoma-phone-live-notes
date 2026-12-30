// node --test tests/
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createClient, target, missing, OPENROUTER } = require('../lib/llm');
const notes = require('../lib/notes');
const { createModels, money } = require('../lib/models');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const settle = ms => new Promise(r => setTimeout(r, ms));
const answer = o => ({ ok: true, status: 200, json: async () => ({ choices: [{ message: { content: typeof o === 'string' ? o : JSON.stringify(o) } }] }) });

test('llm: where requests go, and what is missing, from the settings', () => {
  assert.equal(target({ provider: 'custom', server: '', model: 'm' }), null);
  assert.equal(missing({ provider: 'custom', server: '', model: 'm' }), 'the address of a model server');
  assert.equal(missing({ provider: 'custom', server: 'x', model: ' ' }), 'a model');
  assert.deepEqual(target({ provider: 'custom', server: ' 127.0.0.1:8080/v1/ ', model: ' qwen ', apiKey: '' }), { name: 'http://127.0.0.1:8080/v1', base: 'http://127.0.0.1:8080/v1', model: 'qwen', key: '' });
  assert.equal(target({ provider: 'custom', server: 'https://h/v1/chat/completions', model: 'm' }).base, 'https://h/v1');
  assert.equal(missing({ provider: 'openrouter', model: 'a/b', apiKey: '' }), 'an OpenRouter API key');
  assert.equal(missing({ provider: 'openrouter', model: '', apiKey: 'k' }), 'a model');
  assert.deepEqual(target({ provider: 'openrouter', server: 'http://ignored', model: 'maker/model', apiKey: 'sk-or-1' }), { name: 'OpenRouter', base: OPENROUTER, model: 'maker/model', key: 'sk-or-1' });
  assert.equal(missing({ provider: 'openrouter', model: 'a/b', apiKey: 'k' }), '');
});

test('llm: OpenRouter gets the key as a bearer token; what a server refuses is left out, one step at a time, and from then on', async () => {
  const seen = [];
  let refuse = b => !!b.reasoning || !!b.reasoning_effort;  // a model that must think
  const fetchImpl = async (url, o) => {
    const b = JSON.parse(o.body);
    seen.push(`${url.replace('/chat/completions', '')} ${o.headers.authorization || '-'} ${b.model} json=${!!b.response_format} nothink=${JSON.stringify(b.reasoning || b.reasoning_effort || null)} max=${b.max_tokens}`);
    if (refuse(b)) return { ok: false, status: 400, json: async () => ({ error: { message: 'not supported' } }) };
    return answer('{"summary":[]}');
  };
  const c = createClient({ fetchImpl });
  const or = target({ provider: 'openrouter', model: 'maker/model', apiKey: 'sk-or-1' }), local = target({ provider: 'custom', server: 'http://local:1/v1', model: 'm' });
  assert.equal(await c.ask(or, [{ role: 'user', content: 'x' }]), '{"summary":[]}');
  await c.ask(or, []);
  refuse = b => !!b.response_format;  // a server with no JSON mode
  await c.ask(local, []);
  refuse = () => false;
  await c.ask(target({ provider: 'custom', server: 'http://other:2/v1', model: 'm' }), []);
  await c.ask(local, [], { think: true });
  assert.deepEqual(seen, [
    'https://openrouter.ai/api/v1 Bearer sk-or-1 maker/model json=true nothink={"effort":"none"} max=1500',
    'https://openrouter.ai/api/v1 Bearer sk-or-1 maker/model json=true nothink=null max=1500',
    'https://openrouter.ai/api/v1 Bearer sk-or-1 maker/model json=true nothink=null max=1500',
    'http://local:1/v1 - m json=true nothink="none" max=1500',
    'http://local:1/v1 - m json=true nothink=null max=1500',
    'http://local:1/v1 - m json=false nothink=null max=1500',
    'http://other:2/v1 - m json=true nothink="none" max=1500',
    'http://local:1/v1 - m json=true nothink=null max=4000',
  ]);
});

test('llm: failures say what to check', async () => {
  const t = target({ provider: 'custom', server: 'http://local:1/v1', model: 'm' });
  const fail = (status, body) => createClient({ fetchImpl: async () => ({ ok: false, status, json: async () => body }) }).ask(t, []);
  await assert.rejects(fail(401, {}), /answered 401 \(check the API key\)/);
  await assert.rejects(fail(404, { error: { message: 'model m not found' } }), /check the address and the model's name\): model m not found/);
  await assert.rejects(createClient({ fetchImpl: async () => { throw Object.assign(new Error('x'), { cause: { code: 'ECONNREFUSED' } }); } }).ask(t, []), /can't be reached \(ECONNREFUSED\)/);
  await assert.rejects(createClient({ fetchImpl: async () => answer('  ') }).ask(t, []), /gave no text/);
  await assert.rejects(createClient({ fetchImpl: async () => ({ ok: true, json: async () => ({ choices: [{ finish_reason: 'length', message: { content: '' } }] }) }) }).ask(t, []), /used up its answer thinking/);
});

test('notes: an answer is read whatever it is wrapped in, and tidied', () => {
  const a = notes.parse('<think>the caller wants...</think>Here you go:\n```json\n{"summary":["- Dana, Brightside Dental","  printer offline  "],"new_tasks":[{"title":" Fix the label printer ","notes":["Zebra at the front desk", ""]},"Call Dana back"],"task_notes":[{"task":"2","notes":"after 3 pm"}]}\n```');
  assert.deepEqual(a, {
    summary: ['Dana, Brightside Dental', 'printer offline'],
    newTasks: [{ title: 'Fix the label printer', notes: ['Zebra at the front desk'] }, { title: 'Call Dana back', notes: [] }],
    taskNotes: [{ task: 2, notes: ['after 3 pm'] }],
    doneTasks: [],
  });
  assert.throws(() => notes.parse('I could not hear anything.'), /no JSON/);
  assert.throws(() => notes.parse('{"summary": [oops]}'), /not valid JSON/);
  assert.deepEqual(notes.parse('{}'), { summary: [], newTasks: [], taskNotes: [], doneTasks: [] });
  assert.deepEqual(notes.parse('{"done_tasks":[2,"3",2,"x",1.5]}').doneTasks, [2, 3]);
});

test('notes: requests and their details are only ever added; the summary is replaced', () => {
  const n = notes.create({ id: 'c' });
  n.lines = [{ speaker: 'Caller', text: 'a' }, { speaker: 'You', text: 'b' }];
  assert.deepEqual(notes.apply(n, notes.parse('{"summary":["one"],"new_tasks":[{"title":"Fix the printer","notes":["Zebra, front desk"]},{"title":"Set up a new user"}]}'), { now: 5 }), { tasks: 2, notes: 1, done: 0 });
  n.tasks[0].done = true;
  const again = notes.parse(JSON.stringify({ summary: ['two', 'three'],
    new_tasks: [{ title: 'fix the printer.', notes: ['zebra, Front desk', 'Says offline, light is green'] }, { title: 'Order toner' }],
    task_notes: [{ task: 2, notes: ['Dr. Patel, starts Monday'] }, { task: 7, notes: ['for a request that is not there'] }] }));
  assert.deepEqual(notes.apply(n, again, { now: 9 }), { tasks: 1, notes: 2, done: 0 });
  assert.deepEqual(n.tasks, [
    { id: 1, title: 'Fix the printer', notes: ['Zebra, front desk', 'Says offline, light is green'], done: true },
    { id: 2, title: 'Set up a new user', notes: ['Dr. Patel, starts Monday'], done: false },
    { id: 3, title: 'Order toner', notes: [], done: false },
  ]);
  assert.deepEqual([n.summary, n.taken, n.updatedAt], [['two', 'three'], 2, 9]);
  // said again in other words, or already said by the request itself: not added
  assert.deepEqual(notes.apply(n, notes.parse(JSON.stringify({ task_notes: [{ task: 1, notes: ['Front desk Zebra', 'The printer', 'light is green, says offline', 'Label jams too'] }] }))), { tasks: 0, notes: 1, done: 0 });
  assert.equal(n.tasks[0].notes.pop(), 'Label jams too');
  notes.apply(n, notes.parse('{"summary":[],"new_tasks":[]}'));
  assert.deepEqual(n.summary, ['two', 'three'], 'an empty summary does not wipe the notes');
  assert.equal(notes.text(n), 'Summary\n- two\n- three\n\nRequests\n[x] Fix the printer\n    - Zebra, front desk\n    - Says offline, light is green\n[ ] Set up a new user\n    - Dr. Patel, starts Monday\n[ ] Order toner');
});

test('notes: the model gets the notes so far and only what was said since; the whole transcript once the call is over', () => {
  const n = notes.create({ id: 'c' });
  Object.assign(n, { title: 'Dana', number: '5125550142', lines: [{ speaker: 'Caller', text: 'The printer is offline.' }, { speaker: 'You', text: 'Which one?' }] });
  let m = notes.messages(n)[1].content;
  assert.match(m, /^Caller: Dana, 5125550142\n\nSummary so far:\n\(none\)\n\nTask list so far:\n\(none\)\n\nTranscript:\nCaller: The printer is offline\.\nYou: Which one\?$/);
  notes.apply(n, notes.parse('{"summary":["Dana: printer offline"],"new_tasks":[{"title":"Fix the printer","notes":["offline"]}]}'));
  n.lines.push({ speaker: 'Caller', text: 'The Zebra.' });
  m = notes.messages(n)[1].content;
  assert.match(m, /Summary so far:\n- Dana: printer offline\n\nTask list so far:\n1\. Fix the printer\n   - offline\n\nWhat was said since:\nCaller: The Zebra\.$/);
  m = notes.messages(n, { whole: true })[1].content;
  assert.match(m, /Summary so far:\n\(none\)\n\nTask list so far:\n1\. Fix the printer\n   - offline\n\nThe whole transcript:\nCaller: The printer is offline\.\nYou: Which one\?\nCaller: The Zebra\.$/);
  assert.match(notes.messages(n)[0].content, /IT helpdesk/);
});

// The plugin on a stand-in app, with a clock that is moved by hand.
function standIn(settings, reply) {
  const subs = {}, handlers = {}, sent = [], asked = [], overlay = { shown: false, place: null };
  const realFetch = globalThis.fetch, realNow = Date.now;
  let clock = 1000000;
  Date.now = () => clock;
  globalThis.fetch = async (url, o) => { const body = JSON.parse(o.body); asked.push(body.messages[1].content.split('\n\n').pop()); return answer(await reply(body, asked.length)); };
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'live-notes-'));
  const api = {
    dataDir, settings: { get: () => settings, onChange() {} }, log() {}, send: (n, d) => sent.push(d), handle: (n, f) => { handlers[n] = f; }, onAction() {},
    events: { on: (from, name, fn) => { subs[`${from}:${name}`] = fn; } }, pluginInfo: () => ({ running: true }),
    addOverlay: o => { overlay.place = o; return { show: () => { overlay.shown = true; }, hide: () => { overlay.shown = false; }, resize: p => { overlay.place = { ...overlay.place, ...p }; }, visible: () => overlay.shown }; },
  };
  delete require.cache[require.resolve('../main')];
  const plugin = require('../main');
  plugin.activate(api);
  const lines = [];
  let flags = {};  // what the conversation was last said to be (live: false once the call is over)
  const conversation = more => ({ id: 'c1', display: 'Dana', number: '100', live: true, test: false, startedAt: 1, lines: [...lines], ...flags, ...more });
  return {
    asked, overlay, dataDir, publish: (name, data) => subs[`transcription:${name}`](data), state: () => handlers.state(), invoke: (n, ...a) => handlers[n](...a),
    say: (speaker, text) => { lines.push({ at: clock, speaker, text }); subs['transcription:conversation'](conversation()); },
    tell: c => { flags = { ...flags, ...c }; subs['transcription:conversation'](conversation()); },
    speaking: on => subs['transcription:speaking']({ speaking: on }),
    wait: async ms => { clock += ms; subs['transcription:conversation'](conversation()); await settle(5); },
    stop() { plugin.deactivate(); globalThis.fetch = realFetch; Date.now = realNow; fs.rmSync(dataDir, { recursive: true, force: true }); },
  };
}
const base = { provider: 'custom', server: 'http://llm:1/v1', model: 'm', apiKey: '', quiet: 2, gap: 6, autoShow: true, tests: true, top: 146, right: 14 };

test('plugin: the notes are brought up to date in a pause, not while someone speaks, and not too often', async () => {
  const app = standIn({ ...base }, async (body, n) => ({ summary: [`summary ${n}`], new_tasks: n === 1 ? [{ title: 'Fix the printer', notes: ['offline'] }] : [], task_notes: n === 2 ? [{ task: 1, notes: ['Zebra'] }] : [] }));
  try {
    app.tell({});
    assert.equal(app.overlay.shown, true, 'the panel shows when the call is answered');
    assert.deepEqual([app.overlay.place.corner, app.overlay.place.top, app.overlay.place.right], ['top-right', 146, 14]);
    app.speaking(true);
    app.say('Caller', 'The printer is offline.');
    await app.wait(5000);
    assert.deepEqual(app.asked, [], 'someone is speaking: nothing is asked');
    app.speaking(false);
    await app.wait(1000);
    assert.deepEqual(app.asked, [], 'a second of silence is not yet the pause asked for');
    await app.wait(1200);
    assert.deepEqual(app.asked, ['Transcript:\nCaller: The printer is offline.']);
    assert.deepEqual(app.state().notes.tasks, [{ id: 1, title: 'Fix the printer', notes: ['offline'], done: false }]);
    app.say('You', 'Which one?'); app.say('Caller', 'The Zebra.');
    await app.wait(3000);
    assert.equal(app.asked.length, 1, 'not again within six seconds of the last update');
    await app.wait(3500);
    assert.deepEqual(app.asked[1], 'What was said since:\nYou: Which one?\nCaller: The Zebra.');
    assert.deepEqual(app.state().notes.tasks[0].notes, ['offline', 'Zebra']);
    assert.deepEqual([app.state().notes.summary, app.state().notes.behind], [['summary 2'], 0]);
    await app.wait(60000);
    assert.equal(app.asked.length, 2, 'nothing new was said: nothing is asked');
    // someone who talks on without a pause
    app.speaking(true);
    app.say('Caller', 'And another thing.');
    await app.wait(19000);
    assert.equal(app.asked.length, 2);
    await app.wait(1500);
    assert.equal(app.asked.length, 3, 'after twenty seconds the notes follow anyway');
    // the call ends: once more, from the whole transcript
    app.tell({ live: false });
    await settle(5);
    assert.match(app.asked[3], /^The whole transcript:\nCaller: The printer is offline\.\nYou: Which one\?\nCaller: The Zebra\.\nCaller: And another thing\.$/);
    await app.wait(60000);
    assert.equal(app.asked.length, 4, 'and that was the last');
    assert.equal(app.state().notes.live, false);
  } finally { app.stop(); }
});

test('plugin: ticking, removing, folding and closing; a failure shows and is not hammered; no model, no requests', async () => {
  const settings = { ...base };
  let fail = false;
  const app = standIn(settings, async () => { if (fail) throw new Error('boom'); return { summary: ['s'], new_tasks: [{ title: 'A' }, { title: 'B' }] }; });
  try {
    app.say('Caller', 'Two things.');
    await app.wait(2500);
    app.invoke('done', 1, true); app.invoke('remove', 2);
    assert.deepEqual(app.state().notes.tasks, [{ id: 1, title: 'A', notes: [], done: true }]);
    app.invoke('size', 300.2);
    assert.equal(app.overlay.place.height, 301);
    app.invoke('size', 5000);
    assert.equal(app.overlay.place.height, 640, 'never taller than this');
    app.invoke('collapse', true);
    assert.deepEqual([app.overlay.place.height, app.state().collapsed], [46, true]);
    app.invoke('close');
    assert.equal(app.overlay.shown, false);
    fail = true;
    app.say('Caller', 'More.');
    await app.wait(7000);
    assert.match(app.state().notes.error, /can't be reached/);
    const n = app.asked.length;
    await app.wait(10000);
    assert.equal(app.asked.length, n, 'not asked again within twenty seconds of a failure');
    fail = false;
    await app.wait(11000);
    assert.equal(app.state().notes.error, '');
    settings.model = '';
    app.say('Caller', 'Still there?');
    await app.wait(30000);
    assert.equal(app.state().missing, 'a model');
    assert.equal(app.asked.length, n + 1, 'nothing is sent without a model');
  } finally { app.stop(); }
});

test('plugin: the notes of an earlier call are written when asked for, kept, and shown again without the model', async () => {
  const settings = { ...base, save: true };
  const app = standIn(settings, async (body, n) => ({ summary: [`written ${n}`], new_tasks: [{ title: 'Fix the printer', notes: ['Zebra'] }] }));
  const old = { id: 'old-1', display: 'Marcus Webb', number: '200', startedAt: 5, live: false, test: false, lines: [{ at: 6, speaker: 'Caller', text: 'The VPN dropped again.' }, { at: 7, speaker: 'You', text: 'On the warehouse laptop?' }] };
  try {
    app.publish('selected', old);
    await settle(5);
    let s = app.state();
    assert.deepEqual([s.past, s.notes.title, s.notes.updatedAt, s.notes.lines, app.asked.length, app.overlay.shown], [true, 'Marcus Webb', 0, 2, 0, false], 'opened: nothing is asked of the model, and a closed panel stays closed');
    app.publish('notes', old);
    assert.equal(app.overlay.shown, true, '"Notes" opens the panel');
    assert.equal(app.invoke('write'), true);
    assert.equal(app.state().busy, true);
    await settle(5);
    s = app.state();
    assert.match(app.asked[0], /^The whole transcript:\nCaller: The VPN dropped again\.\nYou: On the warehouse laptop\?$/);
    assert.deepEqual([s.notes.summary, s.notes.tasks.length, s.busy, s.notes.updatedAt > 0], [['written 1'], 1, false, true]);
    app.invoke('done', 1, true);
    assert.deepEqual(fs.readdirSync(path.join(app.dataDir, 'notes')), ['old-1.json']);
    // another call is opened, then this one again: its notes come from the file
    app.publish('selected', { ...old, id: 'old-2', display: 'Dana', lines: [] });
    assert.deepEqual([app.state().notes.title, app.state().notes.updatedAt], ['Dana', 0]);
    app.publish('selected', old);
    s = app.state();
    assert.deepEqual([s.notes.summary, s.notes.tasks.map(t => [t.title, t.done, t.notes])], [['written 1'], [['Fix the printer', true, ['Zebra']]]]);
    assert.equal(app.asked.length, 1, 'the model was not asked again');
    // written again: anew, not on top of the old notes
    app.invoke('write');
    await settle(5);
    assert.deepEqual([app.state().notes.summary, app.state().notes.tasks.length, app.state().notes.tasks[0].done], [['written 2'], 1, false]);
    // back to "now", and a call that comes in takes the panel over
    app.publish('selected', null);
    assert.deepEqual([app.state().past, app.state().notes], [false, null]);
    app.publish('selected', old);
    app.say('Caller', 'Hello?');
    assert.deepEqual([app.state().past, app.state().notes.id], [false, 'c1']);
    // the call's own notes are kept too, and nothing is kept when that is switched off
    await app.wait(2500);
    assert.deepEqual(fs.readdirSync(path.join(app.dataDir, 'notes')).sort(), ['c1.json', 'old-1.json']);
    settings.save = false;
    app.publish('selected', old);
    assert.equal(app.state().notes.updatedAt, 0, 'kept notes are not read while keeping is off');
  } finally { app.stop(); }
});

test('models: OpenRouter\'s list says what each model costs; a server of your own lists its names; lists are kept for a while', async () => {
  const asked = [];
  let clock = 0;
  const fetchImpl = async (url, o) => {
    asked.push(`${url} ${o.headers.authorization || '-'}`);
    if (url.startsWith('http://down')) throw Object.assign(new Error('x'), { cause: { code: 'ECONNREFUSED' } });
    if (url.startsWith('http://locked')) return { ok: false, status: 401, json: async () => ({}) };
    return { ok: true, json: async () => (url.includes('openrouter') ? { data: [
      { id: 'maker/small', name: 'Maker: Small', created: 5, context_length: 128000, pricing: { prompt: '0.00000015', completion: '0.0000006' } },
      { id: 'maker/big', name: 'Maker: Big', created: 9, context_length: 1000000, pricing: { prompt: '0.000003', completion: '0.000015' } },
      { id: 'maker/free', name: 'Maker: Free', created: 7, context_length: 32000, pricing: { prompt: '0', completion: '0' } },
      { id: 'openrouter/auto', name: 'Auto Router', pricing: { prompt: '-1', completion: '-1' } },
    ] } : { data: [{ id: 'spark-4b', name: 'Spark 4B Q8 (64K)', created: '17' }, { id: 'qwen' }, {}] }) };
  };
  const models = createModels({ fetchImpl, now: () => clock });
  assert.deepEqual(await models({ provider: 'openrouter', apiKey: 'sk-secret' }), [
    { value: 'maker/small', label: 'Maker: Small', rank: { price: 0.2625, context: 128000, newest: 5 }, note: '$0.15 in, $0.60 out per million tokens' },
    { value: 'maker/big', label: 'Maker: Big', rank: { price: 6, context: 1000000, newest: 9 }, note: '$3 in, $15 out per million tokens' },
    { value: 'maker/free', label: 'Maker: Free', rank: { price: 0, context: 32000, newest: 7 }, note: 'free' },
    { value: 'openrouter/auto', label: 'Auto Router', rank: {}, note: 'price varies' },
  ]);
  assert.deepEqual(await models({ provider: 'custom', server: 'http://local:1/v1', apiKey: 'k' }), [
    { value: 'spark-4b', label: 'spark-4b', note: 'Spark 4B Q8 (64K)', rank: { newest: 17 } },
    { value: 'qwen', label: 'qwen', note: '', rank: {} },
  ]);
  await models({ provider: 'openrouter' });
  clock = 6 * 60 * 1000;
  await models({ provider: 'openrouter' });
  assert.deepEqual(asked, ['https://openrouter.ai/api/v1/models -', 'http://local:1/v1/models Bearer k', 'https://openrouter.ai/api/v1/models -'], 'the public list is asked for without the key, and again only after five minutes');
  await assert.rejects(models({ provider: 'custom', server: '' }), /enter the server's address first/);
  await assert.rejects(models({ provider: 'custom', server: 'http://down:1' }), /can't be reached \(ECONNREFUSED\)/);
  await assert.rejects(models({ provider: 'custom', server: 'http://locked:1' }), /answered 401 \(check the API key\)/);
  assert.deepEqual([0.15, 0.6, 3, 15, 0.036, 0.1, 1.25, 150].map(money), ['$0.15', '$0.60', '$3', '$15', '$0.036', '$0.10', '$1.25', '$150']);
});

test('notes: a request the call says is done leaves the list, or is ticked; the others keep their numbers', () => {
  const n = notes.create({ id: 'c' });
  n.lines = [{ speaker: 'You', text: 'x' }];
  notes.apply(n, notes.parse('{"summary":["s"],"new_tasks":[{"title":"Reboot the server"},{"title":"Call Becky at 2:30"},{"title":"Drive to the store"}]}'));
  assert.match(notes.messages(n)[0].content, /"done_tasks": \[1\]/);
  assert.deepEqual(notes.apply(n, notes.parse('{"summary":["Becky was already called"],"done_tasks":[2, 9]}')), { tasks: 0, notes: 0, done: 1 });
  assert.deepEqual(n.tasks.map(t => `${t.id} ${t.title}`), ['1 Reboot the server', '3 Drive to the store']);
  assert.match(notes.messages(n)[1].content, /Task list so far:\n1\. Reboot the server\n3\. Drive to the store\n/, 'the model sees the numbers the tasks keep');
  // a detail and a completion by number still land on the right task after one has gone
  assert.deepEqual(notes.apply(n, notes.parse('{"task_notes":[{"task":3,"notes":["after lunch"]}],"done_tasks":[1],"new_tasks":[{"title":"Order toner"}]}'), { completed: 'tick' }), { tasks: 1, notes: 1, done: 1 });
  assert.deepEqual(n.tasks.map(t => [t.id, t.title, t.done, t.notes]), [[1, 'Reboot the server', true, []], [3, 'Drive to the store', false, ['after lunch']], [4, 'Order toner', false, []]]);
  assert.deepEqual(notes.apply(n, notes.parse('{"done_tasks":[1]}'), { completed: 'tick' }), { tasks: 0, notes: 0, done: 0 }, 'already ticked');
});
