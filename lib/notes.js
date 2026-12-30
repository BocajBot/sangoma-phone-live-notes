// The notes of one conversation: a summary that is rewritten as the call goes on, and a list of
// requests that only grows (new requests are added at the end, new details under the request they
// belong to). What to ask the model, and what to do with its answer. Pure.
'use strict';

const SYSTEM = `You keep live notes for an IT helpdesk technician while they are on a phone call with a customer.

You get the notes so far and a part of the call's transcript. The transcript comes from speech-to-text and may contain misheard words. "You" is the technician, "Caller" is the customer.

Answer with one JSON object and nothing else:
{
  "summary": ["...", "..."],
  "new_tasks": [{ "title": "...", "notes": ["..."] }],
  "task_notes": [{ "task": 1, "notes": ["..."] }]
}

summary: the whole conversation so far, rewritten from the summary so far and the transcript you are given. At most 4 lines of at most 18 words each: who is calling and from where, what the problem or request is, what has been found or tried, what was agreed. Plain facts, no filler, nothing twice.

new_tasks: requests that are not in the task list yet. A request is something the caller asks for or reports that needs work, or something the technician says they will do, including calling back or following up. One task per separate piece of work. "title" is a short instruction of at most 8 words, without the company's name ("Reset Maria's email password"). "notes" are the details given about that request so far, each a short fragment with one fact: a name, a device, software, an error message, a time, a number, what was already tried. No labels such as "Device:". Do not repeat who is calling or what the title already says. Use [] for notes if there are none. Use [] for new_tasks if there is no new request.

task_notes: new details about a request that is already in the task list, by its number. Only facts that are not in its notes yet, in the same short form. Use [] if there are none.

Never repeat, reword, renumber or remove existing tasks or their notes. Only write what was said in the call; when unsure whether something is a request, leave it out.`;

const clean = (s, max) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim().slice(0, max);
const same = s => clean(s, 400).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
// Does a detail say what another line already says? The same words in another order count, and so does
// a detail whose words are all in the other line ("Doctor Patel's laptop" under "Check Doctor Patel's
// slow laptop"). Models repeat themselves in slightly different words.
const words = s => new Set(same(s).split(' ').filter(w => w.length > 1));
function repeats(detail, line) {
  const a = words(detail), b = words(line);
  if (!a.size) return true;
  const shared = [...a].filter(w => b.has(w)).length;
  return shared === a.size || shared / (a.size + b.size - shared) >= 0.75;
}

function create(c = {}) {
  return { id: c.id, title: '', number: '', live: true, test: false, startedAt: c.startedAt || 0, lines: [], taken: 0, summary: [], tasks: [], nextTask: 1, updatedAt: 0, error: '' };
}

const taskList = n => (n.tasks.length ? n.tasks.map((t, i) => `${i + 1}. ${t.title}${t.notes.map(x => `\n   - ${x}`).join('')}`).join('\n') : '(none)');
const said = lines => lines.map(l => `${l.speaker}: ${l.text}`).join('\n');

// The request for the lines not looked at yet. whole: send the whole transcript (when the call is over),
// so the last summary rests on everything that was said, not on a summary of summaries.
function messages(n, { whole = false, maxLines = 400 } = {}) {
  const all = whole && n.lines.length <= maxLines;
  const part = all ? n.lines : n.lines.slice(n.taken);
  const user = [
    `Caller: ${[n.title, n.number].filter(Boolean).join(', ') || 'unknown'}`,
    '',
    `Summary so far:\n${all || !n.summary.length ? '(none)' : n.summary.map(s => `- ${s}`).join('\n')}`,
    '',
    `Task list so far:\n${taskList(n)}`,
    '',
    `${all ? 'The whole transcript' : n.taken ? 'What was said since' : 'Transcript'}:\n${said(part)}`,
  ].join('\n');
  return [{ role: 'system', content: SYSTEM }, { role: 'user', content: user }];
}

// The JSON object in a model's answer: models wrap it in code fences, or think aloud first.
function parse(text) {
  const t = String(text).replace(/<think>[\s\S]*?<\/think>/gi, '');
  const a = t.indexOf('{'), b = t.lastIndexOf('}');
  if (a < 0 || b <= a) throw new Error('the model did not answer with notes (no JSON)');
  let o;
  try { o = JSON.parse(t.slice(a, b + 1)); } catch { throw new Error('the model\'s answer was not valid JSON'); }
  const list = v => (Array.isArray(v) ? v : typeof v === 'string' && v.trim() ? [v] : []);
  return {
    summary: list(o.summary).map(s => clean(String(s).replace(/^[-•*]\s*/, ''), 300)).filter(Boolean).slice(0, 5),
    newTasks: list(o.new_tasks).map(t => (typeof t === 'string' ? { title: t, notes: [] } : t)).filter(t => t && typeof t === 'object')
      .map(t => ({ title: clean(t.title, 200), notes: list(t.notes).map(x => clean(x, 300)).filter(Boolean) })).filter(t => t.title),
    taskNotes: list(o.task_notes).filter(t => t && typeof t === 'object').map(t => ({ task: Number(t.task), notes: list(t.notes).map(x => clean(x, 300)).filter(Boolean) })),
  };
}

// Takes a parsed answer into the notes. Tasks and their notes are only ever added.
// Returns what was added: { tasks, notes }.
function apply(n, answer, { taken = n.lines.length, now = Date.now() } = {}) {
  let tasks = 0, notes = 0;
  const add = (task, items) => { for (const x of items) if (!repeats(x, task.title) && !task.notes.some(y => repeats(x, y))) { task.notes.push(x); notes++; } };
  for (const { task, notes: items } of answer.taskNotes) { const t = n.tasks[task - 1]; if (t) add(t, items); }
  for (const t of answer.newTasks) {
    const known = n.tasks.find(k => same(k.title) === same(t.title));
    if (known) { add(known, t.notes); continue; }  // the model repeated a request: only its new details count
    const task = { id: n.nextTask++, title: t.title, notes: [], done: false };
    add(task, t.notes);
    n.tasks.push(task);
    tasks++;
  }
  if (answer.summary.length) n.summary = answer.summary;
  n.taken = Math.max(n.taken, taken);
  n.updatedAt = now;
  n.error = '';
  return { tasks, notes };
}

// As text, for the clipboard (a ticket, an email).
function text(n) {
  const out = [];
  if (n.summary.length) out.push('Summary', ...n.summary.map(s => `- ${s}`));
  if (n.tasks.length) out.push(...(out.length ? [''] : []), 'Requests', ...n.tasks.flatMap(t => [`[${t.done ? 'x' : ' '}] ${t.title}`, ...t.notes.map(x => `    - ${x}`)]));
  return out.join('\n');
}

module.exports = { SYSTEM, create, messages, parse, apply, text };
