import test from 'node:test';
import assert from 'node:assert/strict';
import { createCareCloud, validateCareRecord, isAccountId } from './careCloud.js';
const owner = '11111111-1111-4111-8111-111111111111';
const reader = '22222222-2222-4222-8222-222222222222';
const config = { url: 'https://example.supabase.co', publishableKey: 'sb_publishable_test' };
const record = { profile: { name: 'Example' }, entries: [], dayRecords: {} };
function fakeCloud() {
  const calls = [];
  const fetcher = async (url, options) => {
    calls.push({ url, ...options });
    if (url.includes('/token?')) return new Response(JSON.stringify({ access_token: 'test-access-token', expires_in: 3600, user: { id: owner } }));
    if (url.endsWith('/user')) return new Response(JSON.stringify({ id: owner, email: 'person@example.test' }));
    return new Response('[]');
  };
  return { client: createCareCloud(config, fetcher), calls };
}
test('cloud refuses nonpublishable or insecure config and malformed records', () => {
  assert.throws(() => createCareCloud({ ...config, url: 'http://example.test' }));
  assert.throws(() => createCareCloud({ ...config, publishableKey: 'service_role' }));
  assert.throws(() => validateCareRecord({ ...record, dayRecords: [] }));
  assert.throws(() => validateCareRecord({ ...record, profile: [] }));
  assert.equal(isAccountId('bad&id=anything'), false);
});
test('sign-in verifies the user, does not upload, and memory session clears', async () => {
  const { client, calls } = fakeCloud();
  await assert.rejects(() => client.upload(record), /sign in/);
  await client.signIn('person@example.test', 'example-password');
  assert.equal(calls.length, 2);
  assert.equal(client.account().id, owner);
  assert.equal(client.accessToken(), 'test-access-token');
  assert.equal(calls[1].headers.Authorization, 'Bearer test-access-token');
  assert.ok(calls.every((call) => call.cache === 'no-store' && call.credentials === 'omit'));
  client.clearSession();
  assert.equal(client.account(), null);
  assert.equal(client.accessToken(), null);
});
test('explicit upload uses authenticated owner and strips unrelated top-level data', async () => {
  const { client, calls } = fakeCloud();
  await client.signIn('person@example.test', 'example-password');
  await client.upload({ ...record, unrelated: 'excluded' });
  const upload = calls.at(-1);
  const body = JSON.parse(upload.body);
  assert.equal(body.owner_id, owner);
  assert.deepEqual(body.record, record);
  assert.equal(upload.method, 'POST');
  assert.match(upload.headers.Prefer, /merge-duplicates/);
});
test('sharing uses exact IDs and list avoids bulk private snapshot download', async () => {
  const { client, calls } = fakeCloud();
  await client.signIn('person@example.test', 'example-password');
  assert.equal(client.grant, undefined);
  await client.invitations('accept', { id: reader, consent: true });
  assert.deepEqual(JSON.parse(calls.at(-1).body), { action: 'accept', payload: { id: reader, consent: true } });
  await client.revoke(reader);
  assert.equal(calls.at(-1).method, 'DELETE');
  await client.shared();
  assert.ok(!calls.at(-1).url.includes('select=owner_id,record'));
  await assert.rejects(() => client.read(reader), /no longer shared/);
});
test('provider errors never expose response details and logout clears after failure', async () => {
  let fail = false;
  const client = createCareCloud(config, async (url) => fail ? new Response('private-server-error', { status: 403 }) : new Response(JSON.stringify(url.includes('/token?') ? { access_token: 'test', user: { id: owner } } : { id: owner })));
  await client.signIn('person@example.test', 'example-password'); fail = true;
  await assert.rejects(() => client.shared(), (error) => !error.message.includes('private-server-error'));
  await assert.rejects(() => client.signOut());
  assert.equal(client.accessToken(), null);
});

test('closing a connection prevents a pending sign-in from restoring its session', async () => {
  let resolve;
  const client = createCareCloud(config, () => new Promise((done) => { resolve = done; }));
  const signin = client.signIn('person@example.test', 'example-password');
  client.dispose();
  resolve(new Response(JSON.stringify({ access_token: 'test', user: { id: owner } })));
  await assert.rejects(() => signin, /closed/);
  assert.equal(client.account(), null);
  assert.equal(client.accessToken(), null);
});

test('date-keyed daily records preserve their keys and malformed children are not invented', () => {
 const daily = { ...record, dayRecords: { '2026-10-04': { entries: [] } } };
 assert.deepEqual(validateCareRecord(daily), daily);
 assert.throws(() => validateCareRecord({ ...record, dayRecords: null }));
});

test('malformed cloud fields cannot crash record review or become invented nutrition', () => {
 const valid = { profile: { name: 'Example', trackedNutrients: ['sodium'] }, entries: [{ id: 'example', date: '2026-10-04', servings: 1, source: 'custom', customFood: { name: 'Apple', sodium: null, protein: 0 } }], dayRecords: {} };
 assert.deepEqual(validateCareRecord(valid), valid);
 for (const change of [
   { entries: [null] },
   { entries: [{ ...valid.entries[0], meal: {} }] },
   { entries: [{ ...valid.entries[0], date: '2026-02-30' }] },
   { entries: [{ ...valid.entries[0], servings: null }] },
   { entries: [{ ...valid.entries[0], customFood: { name: {} } }] },
   { entries: [{ ...valid.entries[0], customFood: { sodium: {} } }] },
   { profile: { trackedNutrients: {} } },
   { profile: { name: {} } },
   { dayRecords: { '2026-10-04': { signature: {} } } },
 ]) assert.throws(() => validateCareRecord({ ...valid, ...change }), /invalid/);
});
test('stale account response cannot return private records or clear a newer session', async () => {
 let finish;
 const client = createCareCloud(config, async (url) => {
  if (url.includes('/token?')) return new Response(JSON.stringify({ access_token: 'test', user: { id: owner } }));
  if (url.endsWith('/user')) return new Response(JSON.stringify({ id: owner }));
  return new Promise((resolve) => { finish = resolve; });
 });
 await client.signIn('person@example.test','example-password');
 const previous = client.shared();
 client.clearSession();
 await client.signIn('person@example.test','example-password');
 finish(new Response('private-detail', { status: 401 }));
 await assert.rejects(() => previous, /Account changed/);
 assert.equal(client.account().id, owner);
});
test('malformed cloud list rejects before reaching UI rendering', async () => {
 const client = createCareCloud(config, async (url) => new Response(JSON.stringify(url.includes('/token?') ? {access_token:'test',user:{id:owner}} : url.endsWith('/user') ? {id:owner} : [{owner_id:{},updated_at:'today'}])));
 await client.signIn('person@example.test','example-password');
 await assert.rejects(() => client.shared(), /unexpected patient list/);
 await assert.rejects(() => client.grants(), /unexpected access list/);
});

test('signout clears bearer token immediately even when cloud logout is pending', async () => {
 let finish;
 const client = createCareCloud(config, async (url) => {
  if (url.endsWith('/logout?scope=local')) return new Promise((resolve) => { finish = resolve; });
  return new Response(JSON.stringify(url.includes('/token?') ? { access_token: 'test', user: { id: owner } } : {id:owner}));
 });
 await client.signIn('person@example.test','example-password');
 const logout = client.signOut();
 assert.equal(client.accessToken(), null);
 assert.equal(client.account(), null);
 finish(new Response('',{status:200}));
 await logout;
});

test('auth errors distinguish unconfirmed email, bad credentials and delivery setup without leaking provider text', async () => {
  for (const [code, expected] of [['email_not_confirmed',/Confirm your email/],['invalid_credentials',/Create account first/],['email_address_not_authorized',/email service cannot send/]]) {
    const client=createCareCloud(config, async()=>new Response(JSON.stringify({code,message:'private-provider-detail'}),{status:400}));
    await assert.rejects(()=>client.signIn('person@example.test','test-password'), expected);
    assert.equal(client.accessToken(),null);
  }
});

test('cloud save uses compare-and-swap and detects stale revisions',async()=>{
 let row=null;const client=createCareCloud(config,async(url,o)=>{if(url.includes('/token?'))return Response.json({access_token:'test',expires_in:3600});if(url.endsWith('/user'))return Response.json({id:owner});if(o.method==='POST'){if(row)return Response.json([]);row=JSON.parse(o.body);return Response.json([row]);}if(o.method==='PATCH'){if(new URL(url).searchParams.get('updated_at')!=='eq.'+row.updated_at)return Response.json([]);row={...row,...JSON.parse(o.body)};return Response.json([row]);}return Response.json(row?[row]:[]);});
 await client.signIn('x@example.test','test');assert.equal(await client.own(),null);const first=await client.save(record,null);assert.ok(first.updated_at);const newer=await client.save({...record,profile:{name:'Changed'}},first.updated_at);await assert.rejects(()=>client.save(record,first.updated_at),/Another device/);assert.equal((await client.own()).record.profile.name,'Changed');assert.equal((await client.save(newer.record,first.updated_at)).updated_at,newer.updated_at);
});

test('patient directory returns profile summaries without loading food records', async () => {
  let directoryUrl;
  const client=createCareCloud(config,async(url)=>{
    if(url.includes('/token?'))return new Response(JSON.stringify({access_token:'test-access-token',expires_in:3600}));
    if(url.endsWith('/user'))return new Response(JSON.stringify({id:owner}));
    directoryUrl=url;
    return new Response(JSON.stringify([{owner_id:reader,updated_at:'2026-10-09T12:00:00Z',profile:{name:' Jane ',condition:'CKD',stage:'3',treatment:'',privateExtra:'not returned'},record:{entries:['not returned']}}]));
  });
  await client.signIn('rd@example.test','test-password');
  const rows=await client.shared();
  assert.match(directoryUrl,/name:record->profile->>name/);
  assert.equal(rows[0].profile.name,'Jane');
  assert.deepEqual(Object.keys(rows[0].profile),['name']);
  assert.equal(rows[0].record,undefined);
});

test('late 401 body from an old account cannot erase a newer verified session', async () => {
 let finishBody, bodyStarted;
 const started=new Promise(resolve=>{bodyStarted=resolve;});
 let token=0;
 const client=createCareCloud(config,async url=>{
  if(url.includes('/token?'))return Response.json({access_token:'test-'+(++token),expires_in:3600});
  if(url.endsWith('/user'))return Response.json({id:owner});
  return {ok:false,status:401,json:()=>{bodyStarted();return new Promise(resolve=>{finishBody=resolve;});}};
 });
 await client.signIn('old@example.test','test-password');
 const old=client.shared();const rejected=assert.rejects(old,/Account changed/);
 await started;
 client.clearSession();await client.signIn('new@example.test','test-password');
 finishBody({});await rejected;
 assert.equal(client.accessToken(),'test-2');assert.equal(client.account().id,owner);
});

test('signup without a session does not claim email delivery or create a local account', async()=>{
 const calls=[];
 const client=createCareCloud(config,async(url,options)=>{calls.push({url,options});return Response.json({id:owner,identities:[]});});
 assert.equal(await client.signUp('person@example.test','example-password'),null);
 assert.equal(client.account(),null);assert.equal(calls.length,1);
});
test('email delivery restrictions and rate limits have distinct safe messages',async()=>{
 for(const [code,expected] of [['email_address_not_authorized',/cannot send to this address/],['over_email_send_rate_limit',/sending limit/]]){
  const client=createCareCloud(config,async()=>Response.json({code,msg:'private provider detail'},{status:429}));
  await assert.rejects(()=>client.signUp('person@example.test','example-password'),e=>expected.test(e.message)&&!e.message.includes('private provider detail'));
 }
});

test('registration returns the verified existing account without a signup or email request', async()=>{
 const {client,calls}=fakeCloud();
 assert.equal((await client.signInOrSignUp('person@example.test','example-password')).id,owner);
 assert.equal(calls.length,2);
 assert.ok(calls[0].url.includes('grant_type=password'));
 assert.ok(calls[1].url.endsWith('/user'));
 assert.ok(!calls.some(c=>c.url.includes('/signup')));
});

test('new or wrong-password registration makes at most one signup and never accepts a fabricated user', async()=>{
 const calls=[];
 const client=createCareCloud(config,async url=>{
  calls.push(url);
  return url.includes('/token?')?Response.json({code:'invalid_credentials'},{status:400}):Response.json({id:owner,identities:[]});
 });
 assert.equal(await client.signInOrSignUp('person@example.test','example-password'),null);
 assert.equal(client.account(),null);
 assert.equal(calls.length,2);
 assert.equal(calls.filter(u=>u.includes('/signup')).length,1);
});

test('unconfirmed accounts, throttling, outages and failed user verification never fall through to signup', async()=>{
 for(const code of ['email_not_confirmed','over_request_rate_limit','unexpected_failure']){
  const calls=[];
  const client=createCareCloud(config,async url=>{calls.push(url);return Response.json({code},{status:code==='over_request_rate_limit'?429:400});});
  await assert.rejects(()=>client.signInOrSignUp('person@example.test','example-password'));
  assert.equal(calls.length,1);
 }
 const calls=[];
 const client=createCareCloud(config,async url=>{calls.push(url);return Response.json(url.includes('/token?')?{access_token:'synthetic'}:{id:'invalid'});});
 await assert.rejects(()=>client.signInOrSignUp('person@example.test','example-password'),/verified/);
 assert.equal(calls.length,2);assert.equal(client.account(),null);
});

test('simultaneous provider checks share a single settings request', async () => {
  let count = 0;
  const client = createCareCloud(config, async url => {
    assert.ok(url.endsWith('/settings')); count++;
    return Response.json({ external: { google: true, phone: false } });
  });
  assert.deepEqual(await Promise.all([client.googleAvailable(), client.phoneAvailable()]), [true, false]);
  assert.equal(count, 1);
});
test('email signup uses the configured application origin for confirmation', async () => {
  let redirect;
  const client = createCareCloud({ ...config, appOrigin: 'https://preview.example.test' }, async url => {
    redirect = new URL(url).searchParams.get('redirect_to');
    return Response.json({});
  });
  await client.signUp('sample@example.invalid', 'sample-only');
  assert.equal(redirect, 'https://preview.example.test/#signin');
});
test('the legacy byte limit includes SQL serialization overhead before a write', () => {
  const entries = Array.from({ length: 200 }, (_, i) => ({ id: String(i), source: 'custom', date: '2026-10-01',
    servings: 1, customFood: { name: 'Demo', text: 'x'.repeat(9850), sodium: 100, protein: 10 } }));
  const value = { ...record, entries };
  entries[0].customFood.text += 'x'.repeat(1999999 - Buffer.byteLength(JSON.stringify(value)));
  assert.equal(Buffer.byteLength(JSON.stringify(value)), 1999999);
  assert.throws(() => validateCareRecord(value), /too large/);
});

test('a full-size pre-fingerprint confirmation stays readable within the document limit', async () => {
  const { isDayComplete } = await import('./recording.js');
  const date = '2026-10-01';
  const entries = [{ id:'a', date, source:'custom', servings:1, customFood:{name:'Soup', notes:'x'.repeat(12000)} }];
  const dayRecords = { [date]: { completedAt:'2026-10-02T00:00:00Z', signature:JSON.stringify(entries) } };
  const restored = validateCareRecord({ ...record, entries, dayRecords });
  assert.equal(isDayComplete(restored.dayRecords, restored.entries, date), true);
  assert.equal(isDayComplete(restored.dayRecords, [{...entries[0],servings:2}], date), false);
});

test('reads during a staged migration use the protected projection and keep the current storage format', async () => {
  for (const migrated of [false, true]) {
    const writes = [], version = '2026-10-12T20:20:00.000Z';
    const client = createCareCloud({ ...config, journalRead: true }, async (url, options) => {
      if (url.endsWith('/user')) return Response.json({id:owner});
      if (url.includes('/token?')) return Response.json({access_token:'fixture', expires_in:3600});
      if (url.includes('/care_records?')) {
        if (options.method === 'PATCH') writes.push('legacy');
        return Response.json([{owner_id:owner, record, updated_at:version}]);
      }
      const { action, payload } = JSON.parse(options.body);
      assert.ok(url.endsWith('/journal_action'));
      if (action === 'list') return Response.json([{owner_id:reader,profile:{name:'Permitted'},updated_at:version}]);
      if (action === 'save') {
        writes.push('daily');
        assert.ok(!Object.hasOwn(payload.patch,'library'));
        return Response.json({owner_id:owner,storageVersion:2,updated_at:version});
      }
      const header = {owner_id:payload.owner, updated_at:version};
      return Response.json(migrated
        ? {...header,storageVersion:2,profile:record.profile,order:[],sizes:{},library:{customRecipes:[],customRecipeDetails:{}}}
        : {...header,record});
    });
    await client.signIn('sample@example.invalid','fixture');
    const row = await client.own();
    assert.equal((await client.shared())[0].profile.name,'Permitted');
    assert.deepEqual((await client.read(reader)).record,record);
    await client.save({ ...row.record, profile: {name:'Updated'} },version);
    assert.deepEqual(writes, [migrated ? 'daily' : 'legacy']);
  }
});

test('an expired session cannot dispatch a pending operation for a different account on renewal', async t => {
  const now = Date.now();
  let time = now, sent = false;
  t.mock.method(Date,'now',() => time);
  const client = createCareCloud(config, async (url, options) => {
    if (url.includes('/token?')) return Response.json({access_token: time === now ? 'a' : 'b', refresh_token:'renew', expires_in:30});
    if (url.endsWith('/user')) return Response.json({id: options.headers.Authorization === 'Bearer a' ? owner : reader});
    sent = true; return Response.json([]);
  });
  await client.signIn('fixture@example.invalid','fixture');
  time += 32000;
  await assert.rejects(() => client.foodReview('submit',{name:'Only for previous account'}),/changed|sign in/);
  assert.equal(sent,false);
});

test('a legacy dietitian read asks for shared fields only and never fetches the unused recipe library', async () => {
  let projection;
  const client = createCareCloud(config,async url => {
    if (url.endsWith('/user')) return Response.json({id:reader});
    if (url.includes('/token?')) return Response.json({access_token:'fixture',expires_in:3600});
    projection = new URL(url).searchParams.get('select').split(',');
    return Response.json([{owner_id:owner,updated_at:'2026-10-12T20:20:00Z',
      profile:record.profile,entries:[],days:{},format:null}]);
  });
  await client.signIn('sample@example.invalid','test');
  const shared = await client.read(owner);
  assert.deepEqual(shared.record,record);
  assert.deepEqual(projection, ['owner_id','updated_at','profile:record->profile','entries:record->entries',
    'days:record->dayRecords','format:record->storageVersion']);
});

test('a converted marker cannot be mistaken for an empty legacy journal if the flag is reset', async () => {
  const writes=[];
  const client = createCareCloud(config,async (url,options) => {
    if (url.endsWith('/user')) return Response.json({id:owner});
    if (url.includes('/token?')) return Response.json({access_token:'fixture',expires_in:3600});
    const header={owner_id:owner,updated_at:'2026-10-12T20:20:00Z'};
    if (url.includes('/care_records?')) {
      assert.equal(options.method,'GET');
      return Response.json([{...header,record:{...record,storageVersion:2}}]);
    }
    const {action,payload}=JSON.parse(options.body);
    if (action==='save') { writes.push(payload); return Response.json({...header,storageVersion:2}); }
    return Response.json({...header,profile:{name:'Converted'},storageVersion:2,order:[],sizes:{},library:{customRecipes:[],customRecipeDetails:{}}});
  });
  await client.signIn('sample@example.invalid','fixture');
  const current=await client.own();
  assert.equal(current.record.profile.name,'Converted');
  await client.save(current.record,current.updated_at);
  assert.equal(writes.length,1);
  assert.deepEqual(writes[0].patch,{days:{}});
});

test('food review badges and one versioned photo use page reads, and decisions keep their write endpoint', async () => {
  const { client, calls } = fakeCloud();
  await client.signIn('person@example.test', 'example-password');
  await client.foodReview('status');
  await client.foodReview('photo', { id: 'sample', version: 2, ignored: 'unrelated' });
  await client.foodReview('reject', { id: 'sample', version: 2, reason: 'Synthetic label' });
  assert.deepEqual(calls.slice(2).map(call => [new URL(call.url).pathname, JSON.parse(call.body)]), [
    ['/rest/v1/rpc/food_review_page', { payload: { queue: 'status' } }],
    ['/rest/v1/rpc/food_review_page', { payload: { queue: 'photo', id: 'sample', version: 2 } }],
    ['/rest/v1/rpc/food_review_action', { action: 'reject', payload: { id: 'sample', version: 2, reason: 'Synthetic label' } }],
  ]);
});

test('food review reads only use the legacy endpoint when paging is absent', async () => {
  const legacy = [];
  let missing = true;
  const client = createCareCloud(config, async (url, options) => {
    if (url.includes('/token?')) return Response.json({ access_token: 'test', expires_in: 3600 });
    if (url.endsWith('/user')) return Response.json({ id: owner });
    if (url.endsWith('/food_review_page')) return missing
      ? Response.json({ code: 'PGRST202' }, { status: 404 })
      : Response.json({ code: '42501' }, { status: 403 });
    legacy.push(JSON.parse(options.body).action);
    return Response.json({ reviewer: false });
  });
  await client.signIn('person@example.test', 'example-password');
  await client.foodReview('status');
  await client.foodReview('photo', { id: 'sample', version: 1 });
  await assert.rejects(client.foodReview('page'), { code: 'page_unavailable' });
  missing = false;
  await assert.rejects(client.foodReview('status'));
  await assert.rejects(client.foodReview('photo', { id: 'sample', version: 1 }));
  assert.deepEqual(legacy, ['status', 'photo']);
});
