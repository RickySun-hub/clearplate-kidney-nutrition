// Disposable in-memory PostgreSQL. Credentials, remote connections, and
// existing databases are deliberately unsupported by this test harness.
import { createRequire } from 'node:module';
import { readFileSync, readdirSync } from 'node:fs';
import assert from 'node:assert/strict';
import { createCareCloud, validateCareRecord } from '../src/utils/careCloud.js';
import { jsonbBytes, splitJournal } from '../src/utils/journalStore.js';
import { recipeRecordingBase } from '../src/utils/recipeRecording.js';
import { daySignature, isDayComplete } from '../src/utils/recording.js';
const { PGlite } = createRequire(import.meta.url)('@electric-sql/pglite');
const db = new PGlite();
const uuid = n => String(n).repeat(8) + '-1111-4111-8111-' + String(n).repeat(12);
const patient = uuid(4), reviewer = uuid(5), unrelated = uuid(6);
const data = file => JSON.parse(readFileSync('src/data/' + file + '.json', 'utf8'));
const recipes = data('recipes'), details = data('recipeDetails'), audit = data('usdaRecipeAudit'), foods = data('usdaFoods');
const snapshots = recipes.map(recipe => recipeRecordingBase(recipe, details[recipe.id], audit[recipe.id], foods));
const dates = Array.from({ length: 365 }, (_, i) => new Date(Date.UTC(2025, 0, i + 1)).toISOString().slice(0, 10));
const entries = Array.from({ length: 1095 }, (_, i) => {
  const customFood = snapshots[i % snapshots.length];
  return { id: 'recipe-' + i, source: 'custom', recipeId: customFood.id, date: dates[Math.floor(i / 3)],
    meal: ['Breakfast', 'Lunch', 'Dinner'][i % 3], sortOrder: 0, servings: 1, customFood };
});
const record = { profile: { name: 'Sample', accountRole: 'patient', privateField: 'Do not list' }, entries, dayRecords: {},
  customRecipes: [{ id: 'personal', name: 'Private collection' }], customRecipeDetails: { personal: { steps: ['Unlogged step'] } } };
record.dayRecords[dates[0]] = { completedAt: '2025-01-02T00:00:00Z', signature: daySignature(entries, dates[0]) };

async function asUser(id, sql, args = []) {
  return db.transaction(async tx => {
    await tx.exec('set local role authenticated');
    await tx.query("select set_config('request.jwt.claims',$1,true)", [JSON.stringify({ sub: id, role: 'authenticated' })]);
    return (await tx.query(sql, args)).rows;
  });
}

const rpc = async (id, action, payload = {}) => (await asUser(id,
  'select public.journal_action($1,$2::jsonb) as result', [action, JSON.stringify(payload)]))[0].result;
function client(id) {
  const calls = [];
  const instance = createCareCloud({ url: 'https://test.supabase.co', publishableKey: 'sb_publishable_test', journalV2: true },
    async (url, options) => {
      if (url.includes('/token?')) return Response.json({ access_token: 'test', expires_in: 3600 });
      if (url.endsWith('/user')) return Response.json({ id });
      assert.ok(url.endsWith('/rpc/journal_action'), 'Unexpected request ' + new URL(url).pathname);
      const body = JSON.parse(options.body);
      calls.push(body);
      try { return Response.json(await rpc(id, body.action, body.payload)); }
      catch (error) {
        if (error.code !== '42501') console.error('SQL', body.action, error.code, error.message.slice(0, 250), error.where?.slice(0, 140));
        return Response.json({ code: error.code }, { status: error.code === '42501' ? 403 : 400 });
      }
    });
  return { instance, calls };
}
async function signIn(id) {
  const session = client(id);
  await session.instance.signIn('fixture@example.invalid', 'offline-only');
  return session;
}

async function checkSizes() {
  for (const sample of [{ text: '中文 : ,', a: [true, null, 1e-8, -1.5e-7, 1e25, 7.223e-25, '"quoted"'] },
    ...[176, 177, 314, 315].map(n => ({ ...record, entries: entries.slice(0, n) }))]) {
    const raw = JSON.stringify(sample);
    const sql = (await db.query('select octet_length($1::jsonb::text) as bytes', [raw])).rows[0].bytes;
    assert.equal(jsonbBytes(raw), sql);
    if (sample.entries) {
      if (sql <= 2000000) assert.doesNotThrow(() => validateCareRecord(sample));
      else assert.throws(() => validateCareRecord(sample), /too large/);
    }
  }
  for (const size of [1999999, 2000000, 2000001]) {
    const value = { profile: { name: '离线测试', filler: '' }, entries: [], dayRecords: {} };
    value.profile.filler = 'x'.repeat(size - jsonbBytes(JSON.stringify(value)));
    const raw = JSON.stringify(value);
    assert.equal(jsonbBytes(raw), size);
    const insert = () => asUser(unrelated,
      'insert into public.care_records(owner_id, record) values($1, $2::jsonb) returning octet_length(record::text) as bytes',
      [unrelated, raw]);
    if (size <= 2000000) {
      assert.doesNotThrow(() => validateCareRecord(value));
      assert.equal((await insert())[0].bytes, size);
      await asUser(unrelated, 'delete from public.care_records where owner_id=$1', [unrelated]);
    } else {
      assert.throws(() => validateCareRecord(value), /too large/);
      await assert.rejects(insert, {code: '23514'});
    }
  }
  console.log('PASS actual legacy inserts on both sides of 2,000,000 bytes');
  const compact = JSON.stringify(record);
  assert.ok(jsonbBytes(compact) > 6000000);
  assert.throws(() => validateCareRecord(record), /too large/);
  console.log('PASS JSONB byte accounting, 365-day fixture bytes', jsonbBytes(compact));
}

async function checkJournal() {
  const old = { ...record, entries: entries.slice(0, 3) };
  const legacy = (await asUser(patient, 'insert into public.care_records(owner_id,record) values($1,$2) returning updated_at::text as stamp',
    [patient, JSON.stringify(old)]))[0];
  const { instance: user, calls } = await signIn(patient);
  const { instance: rd, calls: reviewCalls } = await signIn(reviewer);
  assert.deepEqual(await rd.shared(), []);
  await assert.rejects(() => rd.read(patient));
  const original = await user.own();
  assert.deepEqual(original.record, old);
  assert.equal(Date.parse(original.updated_at), Date.parse(legacy.stamp));
  await db.query("insert into renalsync_private.rd_applications(user_id,email,name,institution,qualification,issuer,status,qualification_checked) values($1,'reviewer@example.invalid','Reviewer','Clinic','Fixture','Institute','approved',true)", [reviewer]);
  await db.query("insert into renalsync_private.care_invitations(reader_id,recipient_email,reader_name,reader_email,status,owner_id,reviewed_sender) values($1,'patient@example.invalid','Reviewer','reviewer@example.invalid','accepted',$2,true)", [reviewer, patient]);
  await db.query('insert into public.care_grants(owner_id,reader_id) values($1,$2)', [patient, reviewer]);
  const sharedOld = await rd.read(patient);
  assert.equal(sharedOld.record.customRecipes, undefined);
  assert.equal(JSON.stringify(sharedOld).includes('Unlogged step'), false);
  assert.equal((await asUser(reviewer, 'select * from public.care_records')).length, 0);
  const saved = await user.save(old, original.updated_at);
  assert.notEqual(saved.updated_at, original.updated_at);
  assert.equal((await asUser(patient, "update public.care_records set record=$1 where owner_id=$2 returning *", [JSON.stringify(old), patient])).length, 0);
  const otherTab = (await signIn(patient)).instance;
  const older = await otherTab.own();
  assert.deepEqual(older.record, old);
  assert.equal(isDayComplete(older.record.dayRecords, older.record.entries, dates[0]), true);
  let version = saved.updated_at;
  // Most usage is incremental. Seed the remaining history in monthly batches.
  for (let i = 3; i < entries.length; i += 90) {
    const slice = { ...record, entries: entries.slice(0, i + 90) };
    const result = await user.save(slice, version);
    assert.ok(Object.keys(calls.at(-1).payload.patch.days).length <= 30);
    version = result.updated_at;
  }
  await assert.rejects(() => otherTab.save({ ...old, entries: [] }, older.updated_at), { code: 'record_conflict' });
  const full = await user.own();
  assert.equal(full.updated_at, version);
  assert.deepEqual(full.record, record);
  assert.ok(calls.filter(c => c.action === 'days').length > 1);
  const changed = { ...full.record, entries: [...full.record.entries] };
  changed.entries[0] = { ...changed.entries[0], servings: .75 };
  const latest = await user.save(changed, version);
  const payload = calls.at(-1).payload;
  assert.deepEqual(Object.keys(payload.patch), ['days']);
  assert.deepEqual(Object.keys(payload.patch.days), [dates[0]]);
  assert.equal((await db.query('select count(*)::int as count from renalsync_private.journal_days')).rows[0].count, 365);
  const listed = await rd.shared();
  assert.equal(listed.length, 1);
  assert.equal(listed[0].profile.name, 'Sample');
  assert.equal(JSON.stringify(await rpc(reviewer, 'list')).includes('Do not list'), false);
  const read = await rd.read(patient);
  assert.equal(read.record.entries.length, 1095);
  assert.equal(read.record.entries[0].servings, .75);
  assert.equal(read.record.customRecipes, undefined);
  assert.equal(JSON.stringify(read.record).includes('Unlogged step'), false);
  assert.equal(isDayComplete(read.record.dayRecords, read.record.entries, dates[0]), false);
  assert.equal(read.updated_at, latest.updated_at);
  const reviewStart = reviewCalls.length;
  const week = await rd.read(patient, { start: dates[62], end: dates[68] });
  assert.deepEqual(week.record.entries, entries.slice(62 * 3, 69 * 3));
  assert.equal(week.record.customRecipes, undefined);
  assert.deepEqual(reviewCalls.slice(reviewStart).filter(call => call.action === 'days')
    .flatMap(call => call.payload.dates).sort(), dates.slice(62, 69));
  const invalidPatch = { days: { [dates[1]]: null } };
  await assert.rejects(() => rpc(patient, 'save', { version: latest.updated_at, patch: invalidPatch }));
  assert.equal((await user.own()).updated_at, latest.updated_at);
  await assert.rejects(() => asUser(patient, 'select * from renalsync_private.journal_days'));
  await assert.rejects(() => rpc(unrelated, 'days', { owner: patient, version: latest.updated_at, dates: [dates[0]] }));
  await assert.rejects(() => rpc(reviewer, 'save', { owner: patient, version: latest.updated_at, patch: splitJournal(old) }));
  await asUser(patient, 'delete from public.care_grants where reader_id=$1', [reviewer]);
  assert.deepEqual(await rd.shared(), []);
  await assert.rejects(() => rd.read(patient));
  await assert.rejects(() => rpc(reviewer, 'days', { owner: patient, version: latest.updated_at, dates: [dates[0]] }));
  assert.deepEqual((await user.own()).record, changed);
  const partial = await signIn(patient);
  const recent = await partial.instance.own({ recent: dates.at(-1) });
  assert.equal(recent.record.entries.length, 31 * 3);
  assert.ok(partial.calls.length < calls.filter(c => c.action === 'days').length);
  assert.throws(() => { recent.record.entries[0].servings = 2; }, TypeError);
  const endOfYear = { ...recent.record, entries: recent.record.entries.slice(0, -1) };
  const filtered = await partial.instance.save(endOfYear, recent.updated_at, recent.scope);
  assert.deepEqual(Object.keys(partial.calls.at(-1).payload.patch.days), [dates.at(-1)]);
  const prior = await partial.instance.expandJournal(new Set(['2025-01']), filtered.updated_at, filtered.scope);
  assert.equal(prior.record.entries.length, 62 * 3 - 1);
  assert.equal(prior.record.entries[0].servings, .75);
  assert.deepEqual(prior.record.customRecipeDetails, record.customRecipeDetails);
  assert.deepEqual((await user.own()).record, { ...changed, entries: changed.entries.slice(0, -1) });
  const newUser = (await signIn(unrelated)).instance;
  assert.equal(await newUser.own(), null);
  const created = await newUser.save(old, null);
  assert.equal((await newUser.own()).updated_at, created.updated_at);
  assert.equal((await newUser.own()).record.entries.length, 3);
  const turns = Array.from({length:120}, (_,i) => ({
    role:'user', source:'voice', content: '米饭'.repeat(450) + i, at:'2025-01-01T12:00:00Z',
  }));
  const voice = { ...old, entries:Array.from({length:12},(_,i) => ({
    ...entries[0], id:'voice-' + i, sortOrder:i, conversation:turns, inputMethod:'voice-conversation',
  })) };
  voice.dayRecords = { [dates[0]]: { completedAt:'2025-01-02T01:00:00Z', signature:daySignature(voice.entries,dates[0]) } };
  const raw = jsonbBytes(JSON.stringify(splitJournal(voice).days[dates[0]]));
  assert.ok(raw > 2000000);
  const written = await newUser.save(voice,created.updated_at);
  const storedBytes = (await db.query('select byte_count from renalsync_private.journal_days where owner_id=$1',[unrelated])).rows[0].byte_count;
  assert.ok(storedBytes < raw / 5);
  const restored = await newUser.own();
  assert.deepEqual(restored.record,voice);
  assert.equal(restored.updated_at,written.updated_at);
  assert.ok(isDayComplete(restored.record.dayRecords,restored.record.entries,dates[0]));
  console.log('PASS 12 foods and 120 turns, logical day bytes',raw,'stored bytes',storedBytes);
  console.log('PASS 1095 meals / 365 days, one-day write bytes', Buffer.byteLength(JSON.stringify(payload)), 'private library, stale writes, revocation');
}

try {
  await db.exec(`
    create role anon; create role authenticated;
    create schema auth;
    create table auth.users(id uuid primary key, email text, email_confirmed_at timestamptz, phone_confirmed_at timestamptz, is_anonymous boolean default false);
    create function auth.jwt() returns jsonb stable language sql as $$ select nullif(current_setting('request.jwt.claims',true),'')::jsonb $$;
    create function auth.uid() returns uuid stable language sql as $$ select (auth.jwt()->>'sub')::uuid $$;
    grant usage on schema auth to authenticated, anon;
  `);
  for (const folder of ['migrations', 'tests']) {
    for (const file of readdirSync('supabase/' + folder).sort().filter(f => f.endsWith('.sql'))) {
      await db.exec(readFileSync('supabase/' + folder + '/' + file, 'utf8'));
      console.log('PASS', file);
    }
  }
  for (const [id, name] of [[patient, 'patient'], [reviewer, 'reviewer'], [unrelated, 'other']]) {
    await db.query("insert into auth.users(id,email,email_confirmed_at) values ($1,$2,now())", [id, name + '@example.invalid']);
  }
  await checkSizes();
  assert.equal((await db.query('select public.cloud_healthcheck() as ok')).rows[0].ok, true);
  await checkJournal();
} catch (error) {
  console.error(error.message.slice(0, 500), error.where || '', error.stack?.split('\n').filter(line => line.includes('test-journal-sql')).slice(-3));
  process.exitCode = 1;
} finally { await db.close(); }
