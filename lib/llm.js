// Asks a language model for the notes. Any server that speaks the OpenAI chat-completions protocol:
// OpenRouter, or one you name (llama-swap, llama.cpp, Ollama, LM Studio, vLLM, ...).
// Pure apart from fetch, which can be replaced in tests.
'use strict';

const OPENROUTER = 'https://openrouter.ai/api/v1';
const TIMEOUT = 45000;

// Where requests go and with which key, from the plugin's settings. null: not set up yet.
function target(s) {
  const model = String(s.model || '').trim(), key = String(s.apiKey || '').trim();
  if (s.provider === 'openrouter') return model && key ? { name: 'OpenRouter', base: OPENROUTER, model, key } : null;
  let base = String(s.server || '').trim().replace(/\/+$/, '').replace(/\/chat\/completions$/, '');
  if (!base || !model) return null;
  if (!/^https?:\/\//i.test(base)) base = `http://${base}`;
  return { name: base, base, model, key };
}
// What is missing, in words for the overlay.
function missing(s) {
  const model = String(s.model || '').trim();
  if (s.provider === 'openrouter') return !String(s.apiKey || '').trim() ? 'an OpenRouter API key' : !model ? 'a model' : '';
  return !String(s.server || '').trim() ? 'the address of a model server' : !model ? 'a model' : '';
}

// What is asked for beyond the messages, from the most to the least:
//   0  answer in JSON, and don't think first   1  answer in JSON   2  neither
// A server or model that refuses a request (400, 422) is asked again one step down, and from that step
// from then on. "Don't think first" matters for the many models that reason before they answer: the
// notes would come many seconds late. OpenRouter takes it as reasoning.effort, llama.cpp and other
// OpenAI-style servers as reasoning_effort.
function body(t, messages, step, think) {
  const b = { model: t.model, messages, temperature: 0.2, max_tokens: think ? 4000 : 1500 };
  if (step < 2) b.response_format = { type: 'json_object' };
  if (step < 1 && !think) Object.assign(b, t.base === OPENROUTER ? { reasoning: { effort: 'none' } } : { reasoning_effort: 'none' });
  return b;
}

function createClient({ fetchImpl = fetch } = {}) {
  const steps = new Map();  // server and model -> the step that it took
  return {
    // messages: [{ role, content }]. think: let a reasoning model think before it answers.
    // Resolves to the model's text.
    async ask(t, messages, { think = false } = {}) {
      const id = `${t.base} ${t.model} ${think}`, headers = { 'content-type': 'application/json' };
      if (t.key) headers.authorization = `Bearer ${t.key}`;
      let res;
      for (let step = steps.get(id) || (think ? 1 : 0); ; step++) {
        try { res = await fetchImpl(`${t.base}/chat/completions`, { method: 'POST', headers, body: JSON.stringify(body(t, messages, step, think)), signal: AbortSignal.timeout(TIMEOUT) }); }
        catch (e) { throw new Error(`${t.name} can't be reached (${e.cause?.code || e.name || e.message})`); }
        if (res.ok) { steps.set(id, step); break; }
        if (step >= 2 || (res.status !== 400 && res.status !== 422)) break;
      }
      if (!res.ok) {
        let detail = '';
        try { const b = await res.json(); detail = String(b.error?.message || b.error || b.message || '').slice(0, 160); } catch { /* no body */ }
        throw new Error(`${t.name} answered ${res.status}${res.status === 401 || res.status === 403 ? ' (check the API key)' : res.status === 404 ? ' (check the address and the model\'s name)' : ''}${detail ? `: ${detail}` : ''}`);
      }
      const data = await res.json();
      if (data.error) throw new Error(`${t.name}: ${String(data.error.message || data.error).slice(0, 160)}`);
      const choice = data.choices?.[0], text = choice?.message?.content;
      if (typeof text !== 'string' || !text.trim()) {
        throw new Error(choice?.finish_reason === 'length' ? `${t.model} used up its answer thinking and wrote no notes: pick a model that does not think first` : `${t.name} gave no text (model ${t.model})`);
      }
      return text;
    },
  };
}

module.exports = { createClient, target, missing, OPENROUTER };
