import test from 'node:test';
import assert from 'node:assert/strict';
import { publicCareConfig } from './careConfig.js';
const safe = { SUPABASE_URL: 'https://example.supabase.co', SUPABASE_ANON_KEY: 'sb_publishable_fixture' };
test('the public configuration matches the browser key contract and requires explicit storage activation', () => {
  assert.deepEqual(publicCareConfig({}), { configured: false });
  for (const key of ['', 'service_role', 'a.' + Buffer.from('{"role":"anon"}').toString('base64url') + '.b']) {
    assert.deepEqual(publicCareConfig({ ...safe, SUPABASE_ANON_KEY: key }), { configured: false });
  }
  assert.equal(publicCareConfig(safe).configured, true);
  assert.equal(publicCareConfig(safe).journalV2, false);
  const staged = publicCareConfig({ ...safe, NEPHOLIO_JOURNAL_V2: 'read' });
  assert.equal(staged.journalRead, true);
  assert.equal(staged.journalV2, false);
  const active = publicCareConfig({ ...safe, NEPHOLIO_JOURNAL_V2: 'true', APP_PUBLIC_URL: 'https://example.test/' });
  assert.equal(active.appOrigin, 'https://example.test');
  assert.equal(active.journalV2, true);
  assert.equal(publicCareConfig({ ...safe, APP_PUBLIC_URL: 'https://example.test/path' }).appOrigin, undefined);
});
test('local routes exactly match the deployment handlers', async () => {
  const { readdir } = await import('node:fs/promises');
  const files = (await readdir(new URL('../api/', import.meta.url))).filter(name => name.endsWith('.js'));
  const { handlers } = await import('../scripts/api-handlers.mjs');
  assert.deepEqual([...handlers.keys()].sort(), files.map(file => '/api/' + file.slice(0, -3)).sort());
  for (const handler of handlers.values()) assert.equal(typeof handler, 'function');
});

test('the local status endpoint only accepts reads', async () => {
  const { handlers } = await import('../scripts/api-handlers.mjs');
  const res = { setHeader() {}, status(value) { this.statusCode = value; return this; }, json() {} };
  await handlers.get('/api/voice-status')({ method: 'PUT', headers: {} }, res);
  assert.equal(res.statusCode, 405);
});
