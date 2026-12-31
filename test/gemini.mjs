// Tests the Gemini call logic with a fake network: retired model -> automatic switch, and "stop on fatal error".
import assert from 'node:assert/strict';
import { writeArticle, pickFlash } from '../scripts/lib.mjs';
process.env.GEMINI_API_KEY = 'test-key';
const calls = [];
const good = { candidates: [{ content: { parts: [{ text: JSON.stringify({ en: { title: 'A title for the test', subtitle: 'One sentence.', body: ['x'.repeat(50), 'y'.repeat(50)] } }) }] } }] };
globalThis.fetch = async (url) => {
  calls.push(String(url));
  const res = (status, body) => ({ ok: status < 300, status, json: async () => body, text: async () => JSON.stringify(body) });
  if (String(url).includes('/models?')) return res(200, { models: [
    { name: 'models/gemini-2.0-flash', supportedGenerationMethods: ['generateContent'] },
    { name: 'models/gemini-3.8-flash', supportedGenerationMethods: ['generateContent'] },
    { name: 'models/gemini-3.8-flash-lite', supportedGenerationMethods: ['generateContent'] },
    { name: 'models/gemini-4.0-flash-preview-01', supportedGenerationMethods: ['generateContent'] },
    { name: 'models/text-embedding-9', supportedGenerationMethods: ['embedContent'] }] });
  if (String(url).includes('gemini-2.0-flash:')) return res(404, { error: { message: 'This model is no longer available' } });
  return res(200, good);
};
assert.equal(pickFlash(['gemini-2.0-flash', 'gemini-3.8-flash', 'gemini-3.8-flash-lite', 'gemini-4.0-flash-preview-01']), 'gemini-3.8-flash');
console.log('PASS pickFlash prefers the newest stable flash model (ignores lite and preview)');
const a = await writeArticle({}, ['en'], { geminiModel: 'gemini-2.0-flash' });
assert.equal(a.en.t, 'A title for the test');
assert.ok(calls.some((u) => u.includes('gemini-2.0-flash:')) && calls.some((u) => u.includes('gemini-3.8-flash:')));
console.log('PASS retired model -> list models -> retried with gemini-3.8-flash');
calls.length = 0;
await writeArticle({}, ['en'], { geminiModel: 'gemini-2.0-flash' });
assert.equal(calls.filter((u) => u.includes('/models?')).length, 0); assert.ok(calls[0].includes('gemini-3.8-flash:'));
console.log('PASS the new model is remembered (no second lookup)');
globalThis.fetch = async () => ({ ok: false, status: 429, text: async () => '{"error":"quota"}' });
await assert.rejects(() => writeArticle({}, ['en'], { geminiModel: 'x' }), (e) => e.status === 429);
console.log('PASS quota errors carry their status code (the updater stops instead of retrying 40 times)');

import { copiesSource, parseRss, validateArticleText } from '../scripts/lib.mjs';
assert.equal(copiesSource('Quartararo topped the Valencia test on his Honda debut yesterday', 'Fabio Quartararo topped the Valencia test on his Honda debut as the new era begins'), true);
assert.equal(copiesSource('The French rider was quickest at the first outing for his new team', 'Fabio Quartararo topped the Valencia test on his Honda debut'), false);
console.log('PASS copy check: 6 repeated words are rejected, a real rewrite is accepted');
const items = parseRss('<rss><channel><item><title><![CDATA[A &amp; B]]></title><description>&lt;p&gt;Hello&lt;/p&gt; world</description><link>https://x.test/1</link><pubDate>Sat, 12 Dec 2026 10:00:00 GMT</pubDate></item></channel></rss><feed><entry><title>Atom one</title><summary>s</summary><link href="https://x.test/2"/><updated>2026-12-12T10:00:00Z</updated></entry></feed>');
assert.deepEqual(items.map((i) => [i.title, i.link]), [['A & B', 'https://x.test/1'], ['Atom one', 'https://x.test/2']]); assert.equal(items[0].description, 'Hello world');
console.log('PASS RSS and Atom parsing (CDATA, entities, markup removed)');
const bad = validateArticleText({ en: { t: 'A title long enough', p: 'x', b: ['Quartararo topped the Valencia test on his Honda debut yesterday and everyone noticed that'] } }, { type: 'brief', headline: 'Fabio Quartararo topped the Valencia test on his Honda debut', summary: '' });
assert.ok(bad.some((e) => /copies the source/.test(e))); console.log('PASS a brief that copies the source is rejected by the validator');

// ---- choosing and calling the AI provider
import { resolveLLM, parseJsonLoose } from '../scripts/lib.mjs';
const clean = () => { for (const k of ['MODEL_API_KEY', 'ANTHROPIC_API_KEY', 'GEMINI_API_KEY', 'OPENAI_API_KEY']) delete process.env[k]; };
clean(); assert.equal(resolveLLM({}).provider, 'gemini');
process.env.ANTHROPIC_API_KEY = 'a'; assert.equal(resolveLLM({}).provider, 'anthropic'); assert.equal(resolveLLM({}).model, 'claude-sonnet-5-6');
process.env.MODEL_API_KEY = 'm'; assert.equal(resolveLLM({}).provider, 'meta'); assert.equal(resolveLLM({}).baseUrl, 'https://api.meta.ai/v1');
assert.equal(resolveLLM({ llm: { provider: 'anthropic', anthropic: { model: 'claude-haiku-5-5' } } }).model, 'claude-haiku-5-5');
console.log('PASS "auto" picks the AI from the keys that exist (Meta Muse, then Claude, then Gemini) and the model can be overridden in the config');
assert.deepEqual(parseJsonLoose('Here you go:\n```json\n{"en":{"title":"x"}}\n```'), { en: { title: 'x' } });
assert.throws(() => parseJsonLoose('no json here'));
console.log('PASS answers wrapped in code fences or text are still read');
const art = { en: { title: 'A good title for the test', subtitle: 'Sub.', body: ['x'.repeat(50), 'y'.repeat(50)] } };
let seen;
globalThis.fetch = async (url, init) => { seen = { url: String(url), init, body: JSON.parse(init.body) }; return { ok: true, status: 200, json: async () => (String(url).includes('/chat/completions') ? { choices: [{ message: { content: '```json\n' + JSON.stringify(art) + '\n```' } }] } : { content: [{ type: 'text', text: JSON.stringify(art) }] }), text: async () => '' }; };
clean(); process.env.MODEL_API_KEY = 'secret-meta';
let w = await writeArticle({ type: 'match' }, ['en'], { llm: { provider: 'auto' } });
assert.equal(w.en.t, 'A good title for the test'); assert.equal(seen.url, 'https://api.meta.ai/v1/chat/completions'); assert.equal(seen.init.headers.authorization, 'Bearer secret-meta'); assert.equal(seen.body.model, 'muse-spark-1.3'); assert.match(seen.body.messages[0].content, /sports journalist/);
console.log('PASS Meta Muse: chat-completions request with the key and model, answer in code fences is read');
clean(); process.env.ANTHROPIC_API_KEY = 'secret-claude';
w = await writeArticle({ type: 'match' }, ['en'], { llm: { provider: 'auto' } });
assert.equal(seen.url, 'https://api.anthropic.com/v1/messages'); assert.equal(seen.init.headers['x-api-key'], 'secret-claude'); assert.equal(seen.init.headers['anthropic-version'], '2023-06-01'); assert.equal(seen.body.model, 'claude-sonnet-5-6'); assert.equal(w.en.b.length, 2);
console.log('PASS Claude: messages request with the key, version header and model');
clean(); await assert.rejects(() => writeArticle({ type: 'match' }, ['en'], { llm: { provider: 'meta' } }), (e) => e.status === 401 && /MODEL_API_KEY/.test(e.message));
console.log('PASS a missing key gives a clear message and stops the run');
