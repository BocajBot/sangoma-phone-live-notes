// The models a server offers, for the list in the settings: OpenRouter's with what they cost, a server
// of your own with the names it gives them. Pure apart from fetch, which can be replaced in tests.
'use strict';
const { target, OPENROUTER } = require('./llm');

const FRESH = 5 * 60 * 1000;  // a list is asked for again after this long
const money = v => { const n = Number(Number(v).toPrecision(6)); return `$${n >= 100 ? n.toFixed(0) : n >= 1 ? n.toFixed(2).replace(/\.00$/, '') : n >= 0.1 ? n.toFixed(2) : Number(n.toPrecision(2))}`; };

// OpenRouter gives prices in dollars per token. Shown per million tokens, as its own pages do.
function openRouterModel(m) {
  const per = v => Number(v) * 1e6, input = per(m.pricing?.prompt), output = per(m.pricing?.completion);
  const priced = Number.isFinite(input) && Number.isFinite(output) && input >= 0 && output >= 0;
  const rank = {};
  // Notes are mostly reading (the transcript goes in, a few lines come out): about three tokens in for one out.
  if (priced) rank.price = Number(((3 * input + output) / 4).toPrecision(6));
  if (Number.isFinite(Number(m.context_length))) rank.context = Number(m.context_length);
  if (Number.isFinite(Number(m.created))) rank.newest = Number(m.created);
  return {
    value: String(m.id), label: String(m.name || m.id), rank,
    note: !priced ? 'price varies' : input === 0 && output === 0 ? 'free' : `${money(input)} in, ${money(output)} out per million tokens`,
  };
}
function ownModel(m) {
  const id = String(m.id || m.name || m.model || ''), name = String(m.name || '');
  return { value: id, label: id, note: name && name !== id ? name : '', rank: Number.isFinite(Number(m.created)) ? { newest: Number(m.created) } : {} };
}

function createModels({ fetchImpl = fetch, now = Date.now } = {}) {
  const kept = new Map();  // where the list came from -> { at, list }
  // Resolves to [{ value, label, note, rank }] for the provider in the settings. Rejects with words for the
  // settings page when the list can't be had.
  return async function models(s) {
    const open = s.provider === 'openrouter';
    // the list of a server of your own needs its address, not yet a model
    const t = open ? { name: 'OpenRouter', base: OPENROUTER, key: '' } : target({ ...s, model: 'x' });
    if (!t) throw new Error('enter the server\'s address first');
    const id = `${t.base} ${t.key}`, have = kept.get(id);
    if (have && now() - have.at < FRESH) return have.list;
    const headers = t.key ? { authorization: `Bearer ${t.key}` } : {};
    let res;
    try { res = await fetchImpl(`${t.base}/models`, { headers, signal: AbortSignal.timeout(15000) }); }
    catch (e) { throw new Error(`${t.name} can't be reached (${e.cause?.code || e.name || e.message})`); }
    if (!res.ok) throw new Error(`${t.name} answered ${res.status}${res.status === 401 || res.status === 403 ? ' (check the API key)' : res.status === 404 ? ' (check the address: it usually ends in /v1)' : ''}`);
    const body = await res.json(), all = Array.isArray(body) ? body : body.data || body.models || [];
    const list = all.filter(m => m && (m.id || m.name || m.model)).map(open ? openRouterModel : ownModel).filter(m => m.value);
    kept.set(id, { at: now(), list });
    return list;
  };
}

module.exports = { createModels, openRouterModel, money };
