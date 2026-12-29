// Smoke checks for local development previews and the production sign-in page.
// Both modes use fresh synthetic browser storage. No provider access.
import assert from 'node:assert/strict';
import { browser, button } from './journal-fixture.mjs';

const production = process.env.TEST_PRODUCTION === '1';
const url = 'http://127.0.0.1:' + (process.env.TEST_PORT || '4317');
const context = await browser.newContext({ serviceWorkers:'block', viewport:{width:1024,height:854} });
const scripts = [], api = [], errors = [];
const patientKey = 'nepholio-local-preview-v1:10000000-0000-4000-8000-000000000001';
await context.route('**/*', route => {
  const u = new URL(route.request().url());
  if (u.origin !== url) {
    errors.push(u.hostname); return route.abort();
  }
  if (u.pathname.endsWith('.js')) scripts.push(u.pathname);
  if (u.pathname.startsWith('/api/')) {
    api.push(u.pathname);
    return route.fulfill({json:{configured:false,available:false}});
  }
  return route.continue();
});
try {
  const page = await context.newPage();
  page.setDefaultTimeout(6000);
  page.on('pageerror', e => errors.push(e.message));
  if (production) {
    await page.goto(url + '/?preview=local&as=dietitian&demo=1');
    await page.getByRole('heading',{name:/Recipes for you/}).waitFor();
    assert.equal(await page.locator('.local-preview-bar').count(),0);
    assert.ok(!scripts.some(s => /usda|rdaccess|onboarding|recipeLibrary|livevoice|voiceassistant|localpreview|careinvitations|todayview/i.test(s)));
    console.log('PASS signed-out production scripts',scripts.map(path => path.split('/').pop()));
    await page.getByRole('navigation',{name:'Public navigation'}).getByText('How it works').click();
    await page.locator('.how-page').waitFor();
    const images = page.locator('.how-story img');
    assert.equal(await images.count(), 2);
    for (const image of await images.all()) {
      await image.scrollIntoViewIfNeeded();
      const loaded = await image.evaluate(async img => {
        await img.decode();
        return img.currentSrc.endsWith('.webp') && img.naturalWidth > 0 && img.alt.length > 0;
      });
      assert.ok(loaded);
    }
    await page.goBack();
    await page.getByRole('heading',{name:/Recipes for you/}).waitFor();
    // The home screen keeps its first failure hidden. Wait for the sign-in
    // retry to finish before asserting the final, unconfigured state.
    const unavailable = page.locator('.care-status').filter({hasText:/Cloud connection is unavailable.*not configured/});
    await unavailable.waitFor({state:'attached'});
    const retry = page.waitForResponse(url + '/api/care-config');
    await page.locator('.public-account').getByText('Sign in').click();
    await retry;
    await unavailable.waitFor();
    assert.equal(await page.locator('input[type=email]').count(),0);
    await button(page,'Retry connection').waitFor();
    await page.goBack();
    await page.getByRole('heading',{name:/Recipes for you/}).waitFor();
    assert.ok(api.every(p => p === '/api/care-config'));
    console.log('PASS preview unavailable in production, public navigation and back');
  } else {
    await context.addInitScript(({ origin, key }) => {
      if (location.origin !== origin || localStorage.getItem(key)) return;
      const profile = {name:'Offline patient',accountRole:'patient',onboarding:{completedAt:new Date().toISOString()},
        allergiesStatus:'none',intolerancesStatus:'none',proteinMinG:12,proteinMaxG:60,sodiumTargetMg:2000};
      localStorage.setItem(key,JSON.stringify({record:{profile,entries:[],dayRecords:{}},updated_at:'2026-05-21T10:00:00.000Z'}));
    }, { origin: url, key: patientKey });
    await page.goto(url + '/?preview=local');
    await page.locator('.record-entry').waitFor();
    await button(page,'150 mL').click();
    await button(page,'Save fluid').click();
    await page.waitForFunction(key => Object.values(JSON.parse(localStorage.getItem(key)).record.dayRecords)
      .some(day => day.fluids?.[0]?.amountMl === 150), patientKey);
    await page.reload();
    await page.locator('.record-entry').waitFor();
    await button(page,'Recipes').click();
    await button(page,'Import recipe').click();
    await page.getByText('This preview stores recipes on this device.').waitFor();
    await page.goto(url + '/?preview=local&as=dietitian');
    await page.getByText('Local sample patient',{exact:true}).first().waitFor();
    await page.goto(url + '/?preview=local&as=dietitian&demo=1');
    await page.locator('.rd-demo-banner').waitFor();
    assert.ok(api.every(p => !p.includes('care-config')));
    console.log('PASS local patient storage, local import copy, sample RD and fictional demo');
  }
  assert.deepEqual(errors,[]);
} finally { await browser.close(); }
