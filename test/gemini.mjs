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
