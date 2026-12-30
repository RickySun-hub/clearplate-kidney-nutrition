// Run against the loopback Vite server. Auth and PostgREST transport are
// intercepted in Playwright. All care decisions run in disposable PostgreSQL.
import {createRequire} from 'node:module';
import assert from 'node:assert/strict';
const require=createRequire(import.meta.url);
const {PGlite}=require('@electric-sql/pglite');
const {chromium}=require('playwright');
import fs from 'node:fs';
const db=new PGlite();
const id=n=>String(n).repeat(8)+'-'+String(n).repeat(4)+'-4'+String(n).repeat(3)+'-8'+String(n).repeat(3)+'-'+String(n).repeat(12);
try{
await db.exec(`create role anon; create role authenticated; create schema auth; create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz);
create function auth.uid() returns uuid stable language sql as $$ select (current_setting('request.jwt.claims',true)::jsonb->>'sub')::uuid $$;
grant usage on schema auth to authenticated,anon;`);
for(const file of fs.readdirSync('supabase/migrations').sort().filter(f=>/care_|reviewed_dietitians|journal_storage|food_review/.test(f))) await db.exec(fs.readFileSync('supabase/migrations/'+file,'utf8'));
await db.exec(fs.readFileSync('supabase/tests/care_connection_rls.sql','utf8'));
console.log('Migrations and SQL permission tests passed');
}catch(e){console.error(e.message,e.where);process.exit(1)}
const url='http://127.0.0.1:' + (process.env.TEST_PORT || '4317') + '/';
const journalRead = process.env.TEST_LEGACY === 'read';
const journalV2 = !journalRead && process.env.TEST_LEGACY !== '1';
const browser=await chromium.launch({channel:process.env.CHROME_CHANNEL || 'chrome'});
const errors=[];
let reviewGate;
const accounts=['patient','rd','reviewer'].map((name,i)=>({id:id(i+1),email:name+'@example.invalid'}));
const btn=(p,name)=>p.getByRole('button',{name,exact:true});
async function pageFor(user,path,width){
 const page=await browser.newPage({viewport:{width,height:880}});
 page.setDefaultTimeout(5000);
 page.on('pageerror',e=>{errors.push(e.message);console.error(e.message)});
 await page.route('**/*',async route=>{
  const req=route.request(),u=new URL(req.url()),path=u.pathname,method=req.method();
  const ok=json=>route.fulfill({json});
  if(u.origin===new URL(url).origin){
   if(path==='/api/care-config')return ok({url:'https://test.invalid',publishableKey:'sb_publishable_test',journalV2,journalRead});
   if(path.startsWith('/api/'))return ok({available:false});
   return route.continue();
  }
  if(u.hostname!=='test.invalid')return route.abort();
  if(method==='OPTIONS')return route.fulfill({status:204,headers:{'Access-Control-Allow-Origin':'*','Access-Control-Allow-Headers':'*','Access-Control-Allow-Methods':'GET,POST,PATCH,DELETE'}});
  const body=req.postDataJSON()||{};
  if(path.endsWith('/settings'))return ok({external:{}});
  if(path.endsWith('/token') && body.email===user.email)return ok({access_token:'synthetic-'+user.id,expires_in:3600});
  if(req.headers().authorization!=='Bearer synthetic-'+user.id)return route.fulfill({status:401,json:{}});
  if(path.endsWith('/user'))return ok(user);
  if (reviewGate && user === accounts[1] && path.endsWith('/journal_action') && body.action === 'days') {
    await reviewGate;
  }
  const param=k=>u.searchParams.get(k)?.slice(3);
  try{
   const result=await db.transaction(async tx=>{
    await tx.exec("set local role authenticated;set local request.jwt.claims = '"+JSON.stringify({sub:user.id})+"'");
    const rows=async(sql,args)=> (await tx.query(sql,args)).rows;
    const rpc=path.split('/').at(-1);
    if(rpc==='food_review_page')return (await rows('select public.food_review_page($1::jsonb) as value',[JSON.stringify(body.payload)]))[0].value;
    if(['rd_access_action','care_invitation_action','food_review_action','journal_action'].includes(rpc))return (await rows('select public.'+rpc+'($1,$2) as value',[body.action,JSON.stringify(body.payload)]))[0].value;
    if(rpc==='care_grants'){
     if(method==='DELETE')return rows('delete from care_grants where owner_id=$1 and reader_id=$2',[param('owner_id'),param('reader_id')]);
     return rows('select reader_id,created_at from care_grants where owner_id=$1',[param('owner_id')]);
    }
    if(rpc!=='care_records')throw Error(path);
    if(method==='POST')return rows('insert into care_records(owner_id,record,updated_at) values($1,$2,$3) on conflict do nothing returning *',[body.owner_id,JSON.stringify(body.record),body.updated_at]);
    if(method==='PATCH')return rows('update care_records set record=$1,updated_at=$2 where owner_id=$3 and updated_at=$4 returning *',[JSON.stringify(body.record),body.updated_at,param('owner_id'),param('updated_at')]);
    if(u.searchParams.get('owner_id').startsWith('neq.')){
      assert.equal(u.searchParams.get('select'),'owner_id,updated_at,name:record->profile->>name');
      return rows("select owner_id,updated_at,record->'profile'->>'name' as name from care_records where owner_id<>$1",[u.searchParams.get('owner_id').slice(4)]);
    }
    if(param('owner_id')!==user.id) {
      assert.equal(u.searchParams.get('select'),'owner_id,updated_at,profile:record->profile,entries:record->entries,days:record->dayRecords,format:record->storageVersion');
      return rows("select owner_id,updated_at,record->'profile' as profile, record->'entries' as entries, record->'dayRecords' as days, record->'storageVersion' as format from care_records where owner_id=$1",[param('owner_id')]);
    }
    return rows('select * from care_records where owner_id=$1',[param('owner_id')]);
   });
   return await ok(result);
  }catch(e){console.error(path,body.action,e.message,e.where);errors.push(e.message);return route.fulfill({status:403,json:{code:e.code}})}
 });
 await page.goto(url+path);
 await page.locator('input[type=email]').first().fill(user.email);
 await btn(page,'Continue with email').click();await page.locator('input[type=password]').fill('example-only');
 await btn(page,'Sign in').click();return page;
}
async function layout(page,step){
 await page.waitForTimeout(130);
 const overflow=await page.evaluate(()=>{
   const root=document.scrollingElement;
   const previous=root.scrollLeft;
   root.scrollLeft=root.scrollWidth;
   const shifted=root.scrollLeft;
   root.scrollLeft=previous;
   // A reserved scrollbar gutter can make the document narrower than the viewport.
   return Math.max(0,root.scrollWidth-innerWidth,shifted);
 });
 console.log(step,'overflow',overflow);assert.equal(overflow,0);
}
try{
 for(const u of accounts)await db.query('insert into auth.users values ($1,$2,now())',[u.id,u.email]);
 await db.query('insert into renalsync_private.food_reviewers values($1)',[id(2)]);
 await db.query('insert into renalsync_private.rd_reviewers values($1)',[id(3)]);
 await db.query('insert into care_records(owner_id,record) values ($1,$2)',[id(1),JSON.stringify({profile:{name:'Sample Patient',accountRole:'patient',onboarding:{completedAt:new Date().toISOString()}},entries:[],dayRecords:{}})]);
 const rd=await pageFor(accounts[1],'#rd-signin',390);
 await btn(rd,'Continue to RD access').click();
 for(const [name,value] of [['Full name','Sample RD'],['Institution / practice','Clinic'],['Qualification number / identifier','TEST'],['Issuing organization','Institute']])await rd.getByLabel(name,{exact:true}).fill(value);
 await btn(rd,'Submit for review').click();await rd.getByText(/awaiting review/).waitFor();
 assert.equal(await btn(rd,'Invite patient').count(),0);await layout(rd,'pending');
 const admin=await pageFor(accounts[2],'#rd-signin',1280);
 await btn(admin,'Continue to RD access').click();await btn(admin,'Review RD applications').click();
 await btn(admin,'Review Sample RD').click();await admin.locator('.rd-review-form').getByLabel('Review reason').fill('Verified synthetic credentials');
 assert(await btn(admin,'Approve').isDisabled());await admin.getByLabel(/I independently checked/).check();await btn(admin,'Approve').click();
 await admin.getByText(/approved · Email/).waitFor();await layout(admin,'approved');
 await btn(rd,'Refresh access status').click();await btn(rd,'Invite patient').click();
 await rd.getByLabel('Patient’s exact email').fill(accounts[0].email);await btn(rd,'Create invitation').click();
 await rd.locator('.invite-qr img').waitFor();const link=await rd.getByLabel('Invitation link').inputValue();await layout(rd,'QR');
 await rd.locator('.rd-directory-page .rd-back').click();await rd.getByText(/1 invitation awaiting/).waitFor();assert.equal(await rd.locator('.rd-patient-row').count(),0);
 const patient=await pageFor(accounts[0],new URL(link).hash,390);
 await patient.getByText('Sample RD would like to connect').waitFor();
 assert(await btn(patient,'Accept & connect').isDisabled());await patient.getByLabel(/I recognize/).check();await btn(patient,'Accept & connect').click();
 await btn(patient,'Revoke access').waitFor();await layout(patient,'consent');
 await btn(rd,'Refresh patients').click();await btn(rd,'Open patient Sample Patient').click();
 await rd.getByText('Recorded nutrition').waitFor();await layout(rd,'linked');
 await btn(patient,'Back to Today').click();
 await patient.getByRole('navigation',{name:'Primary navigation'}).getByText('Recipes').click();
 await patient.getByRole('textbox',{name:'Search recipe names and ingredients'}).fill('Turkey Vegetable Soup');
 await patient.getByRole('button',{name:/View .*Turkey Vegetable Soup.* recipe/i}).first().click();
 await patient.getByLabel('Cooking batch servings').fill('4');await btn(patient,'Record what I ate').click();
 await patient.getByLabel('Servings eaten').fill('0.5');await patient.getByLabel('Extra table salt').fill('0.5');await patient.getByLabel('Where was the salt added').selectOption('batch');
 await btn(patient,'Save food record').click();await patient.locator('.meal-row-open').waitFor();
 await btn(patient,'I’ve logged everything').click();await btn(patient,'Reopen today').waitFor();
 await rd.getByRole('button',{name:/Sodium sources for .*206.25 mg/}).click({timeout:22000});
 await rd.getByText(/From added salt.*143.75 mg/).waitFor();await rd.getByText('Patient confirmed complete',{exact:true}).waitFor({timeout:20000});await layout(rd,'synced');
 await btn(patient,'Edit Turkey Vegetable Soup').click();
 await patient.getByLabel('Servings of Turkey Vegetable Soup').fill('1');
 await btn(patient,'Save changes').click();
 await patient.locator('.edit-food-dialog').waitFor({state:'hidden'});
 await rd.getByRole('button',{name:/Sodium sources for .*412.5 mg/}).waitFor({timeout:22000});
 await rd.getByText('Not confirmed complete',{exact:true}).first().waitFor();
 await layout(rd,'edit synced');
 await btn(rd,'Food log').click();
 await rd.locator('.rd-columns > summary').click();
 for (const name of ['Protein','Sodium','Potassium','Phosphorus']) {
   await rd.locator('.rd-nutrient-options').getByLabel(name,{exact:true}).uncheck();
 }
 await rd.locator('.rd-tools > summary').click();
 if (journalV2) {
   const from = rd.locator('.rd-range input[type=date]').first();
   const through = rd.locator('.rd-range input[type=date]').last();
   let resume;
   reviewGate = new Promise(resolve => { resume = resolve; });
   const requested = rd.waitForRequest(request => request.url().endsWith('/journal_action') &&
     request.method() === 'POST' && request.postDataJSON().action === 'days');
   try {
     await from.fill(await through.inputValue());
     const req = await requested;
     assert.deepEqual(req.postDataJSON().payload.dates, [await through.inputValue()]);
     await rd.getByText('Loading the selected dates…').waitFor();
     for (const format of ['JSON', 'CSV']) assert.ok(await btn(rd, 'Export ' + format).isDisabled());
   } finally {
     resume();
     reviewGate = null;
   }
   await rd.getByText('Loading the selected dates…').waitFor({ state: 'hidden' });
   console.log('PASS exports wait for the selected range');
 }
 const exported=async format=>{
   const download=rd.waitForEvent('download');
   await btn(rd,'Export '+format).click();
   return fs.readFileSync(await (await download).path(),'utf8');
 };
 const json=JSON.parse(await exported('JSON'));
 assert.deepEqual(json.selectedNutrients,['calories']);
 for(const part of [json.nutrientUnits,json.totals,...json.rows.map(r=>r.nutrients)])assert.deepEqual(Object.keys(part),['calories']);
 assert.equal(json.rows[0].conversation,undefined);
 const csv=await exported('CSV');assert.match(csv,/Energy/);assert.doesNotMatch(csv,/Protein|Sodium|Patient original words/);
 console.log('PASS energy-only exports');
 await patient.goto(url+'#patient/connection');await btn(patient,'Revoke access').click();await patient.getByText(/Access revoked/).waitFor();
 await rd.getByText(/no longer available/).waitFor({timeout:22000});
 assert.equal(await rd.locator('.rd-review').count(),0);
 const counts=await db.query(journalV2 ? 'select sum(item_count) as count from renalsync_private.journal_days where owner_id=$1' :
  "select jsonb_array_length(record->'entries') as count from care_records where owner_id=$1",[id(1)]);
 assert.equal(Number(counts.rows[0].count),1);
 assert.deepEqual(errors,[]);console.log('PASS revoked, owner history retained');
 await patient.locator('.food-review-entry-link').click();
 const form=patient.locator('.food-review-workspace');
 await form.getByLabel('Food name',{exact:true}).fill('Sample grain');
 await form.getByLabel('Nutrition basis / serving size').fill('1 cup');
 await form.getByText('Nutrition values per labeled serving',{exact:true}).click();
 await form.getByLabel('Protein (g)',{exact:true}).fill('6');
 const png = await form.locator('h1').screenshot();
 await form.locator('input[type=file]').setInputFiles({name:'synthetic-label.png',mimeType:'image/png',buffer:png});
 await form.locator('img.label-photo-preview').waitFor();
 await btn(patient,'Submit for review').click();
 await patient.getByText(/Submitted for review/).waitFor();
 await rd.locator('.food-review-entry-link').click();
 await btn(rd,'Open submission').click();
 await rd.locator('img.label-photo-preview').waitFor();
 assert.equal(await btn(rd,'Remove photo').count(),0);
 await rd.getByLabel('Review note',{exact:true}).fill('Confirm serving description');
 await btn(rd,'Request more information').click();
 await btn(rd,'Waiting for a reply (1)').waitFor();
 await btn(patient,'Refresh').click();
 await btn(patient,'Needs my reply (1)').click();
 await btn(patient,'Open submission').click();
 await form.locator('img.label-photo-preview').waitFor();
 assert.equal(await btn(patient,'Approve for library').count(),0);
 await form.getByLabel('Nutrition basis / serving size').fill('1 cup prepared');
 await btn(patient,'Submit for review').click();
 await btn(patient,'Needs my reply (0)').waitFor();
 await btn(rd,'Refresh').click();
 await btn(rd,'To review (1)').click();
 await btn(rd,'Open submission').click();
 await rd.locator('img.label-photo-preview').waitFor();
 assert.equal(await rd.getByLabel('Nutrition basis / serving size').inputValue(),'1 cup prepared');
 console.log('PASS label clarification, photo retained, owner reply and return to review');
 await rd.getByLabel('Review note',{exact:true}).fill('Verified synthetic label');
 await btn(rd,'Approve for library').click();
 await rd.getByText(/Review saved/).waitFor();
 await btn(patient,'Refresh').click();
 await patient.getByText(/approved · Verified synthetic label/).waitFor();
 for (const page of [rd, patient]) {
   await page.getByLabel('Food name or barcode').fill('Sample grain');
   await btn(page,'Search reviewed foods').click();
   await page.locator('.food-review-workspace li strong').filter({hasText:'Sample grain'}).waitFor();
 }
 assert.equal(await btn(rd,'Log this food').count(),0);
 for(const [label,decision,status] of [['Duplicate grain','Merge with existing','merged'],['Unclear grain','Reject','rejected']]){
   await form.getByLabel('Food name',{exact:true}).fill(label);
   await form.getByLabel('Nutrition basis / serving size').fill('1 cup');
   await btn(patient,'Submit for review').click();
   await form.getByText(label,{exact:true}).waitFor();
   await btn(rd,'Refresh').click();
   await btn(rd,'Open submission').click();
   if(status==='merged')await btn(rd,'Use as merge target').click();
   await rd.getByLabel('Review note',{exact:true}).fill(label);
   await btn(rd,decision).click();
   await btn(rd,'To review (0)').waitFor();
   await btn(patient,'Refresh').click();
   await form.getByText(status+' · '+label,{exact:true}).waitFor();
 }
 await btn(patient,'Reviewed (3)').click();
 assert.equal(await form.locator('article').count(),3);
 console.log('PASS duplicate merge and rejection visible to submitter');
 await btn(patient,'Log this food').click();
 await patient.getByLabel('Servings eaten').fill('0.5');
 await btn(patient,'Confirm and record food').click();
 await btn(patient,'Edit Sample grain').waitFor();
 const logs=await db.query(journalV2
   ? "select e as food from renalsync_private.journal_days d, jsonb_array_elements(d.document->'entries') as e where d.owner_id=$1 and e->'customFood'->>'method'='reviewed-label'"
   : "select e as food from public.care_records c, jsonb_array_elements(c.record->'entries') as e where c.owner_id=$1 and e->'customFood'->>'method'='reviewed-label'", [id(1)]);
 assert.equal(logs.rows.length,1);
 const logged=logs.rows[0].food;
 assert.equal(logged.servings,.5);
 assert.equal(logged.customFood.protein,6);
 assert.equal(logged.customFood.sodium,null);
 assert.equal(JSON.stringify(logged).includes('data:image'),false);
 // Rehydrate from the journal, not the page's in-memory copy of the entry.
 await btn(patient,'History').click();
 await patient.locator('.history-calendar-grid').waitFor();
 await patient.reload();
 await btn(patient,'Edit Sample grain').waitFor();
 const current=patient.getByRole('grid').getByRole('button',{pressed:true});
 assert.equal(await current.getAttribute('data-status'),'review');
 assert.match(await current.getAttribute('aria-label'),/Sodium .* subtotal · incomplete/);
 assert.equal(await patient.locator('.history-food-items article').count(),2);
 await layout(patient,'reloaded history');
 assert.deepEqual(errors,[]);
 console.log('PASS food review, separate photo, approved search and log on',journalV2 ? 'daily journal' : journalRead ? 'projected legacy journal' : 'legacy journal');
}catch(e){console.error(e.message,e.stack?.split('\n').slice(-2));process.exitCode=1}
finally{await browser.close();await db.close()}
