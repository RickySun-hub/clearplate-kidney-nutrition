import { createJournalClient } from './journalClient.js';
import { jsonbBytes } from './journalStore.js';
import { samePendingRecord } from './pendingRecord.js';
import { validConversation, MEALS } from './mealConversation.js';
import { validateFluidRecords } from './fluids.js';
import { validateActivitySurvey } from './activitySurvey.js';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export const isAccountId = (value) => typeof value === 'string' && UUID.test(value.trim());
import { NUTRIENT_KEYS, validNutrientValue } from './nutrientCatalog.js';
const object = (value) => value && typeof value === 'object' && !Array.isArray(value);
const textFields = (value, keys) => keys.every((key) => value[key] == null || (typeof value[key] === 'string' && value[key].length <= 10000));
const nutrientFields = (value) => NUTRIENT_KEYS.every((key) => value[key] == null || validNutrientValue(value[key]));
const profileValid = (profile) => object(profile)
  && textFields(profile, ['name', 'condition', 'stage', 'treatment', 'reviewedAt'])
  && ['weightKg', 'heightCm', 'sodiumTargetMg', 'proteinMinG', 'proteinMaxG'].every((key) => profile[key] == null || validNutrientValue(profile[key]))
  && (profile.fluidTargetMl == null || (validNutrientValue(profile.fluidTargetMl) && Number(profile.fluidTargetMl) > 0))
  && !validateActivitySurvey(profile.activitySurvey)
  && (profile.trackedNutrients === undefined || (Array.isArray(profile.trackedNutrients) && profile.trackedNutrients.every((key) => NUTRIENT_KEYS.includes(key))))
  && (profile.nutrientTargets === undefined || (object(profile.nutrientTargets) && Object.entries(profile.nutrientTargets).every(([key, target]) => NUTRIENT_KEYS.includes(key) && object(target) && ['min','max'].every((bound) => target[bound] == null || validNutrientValue(target[bound])))));
const validDate = (value) => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
export function validateCareRecord(value, { partitioned = false } = {}) {
  if (value?.storageVersion != null) throw Error('This journal uses daily storage. Reload the updated app to open it.');
  const invalid = () => { throw new Error('The record contains invalid fields and cannot be opened or uploaded.'); };
  if (!object(value) || !profileValid(value.profile) || !Array.isArray(value.entries) || value.entries.length > (partitioned ? 100000 : 10000) || !object(value.dayRecords) || Object.keys(value.dayRecords).length > (partitioned ? 36525 : 10000)) invalid();
  for (const entry of value.entries) {
    if (!object(entry) || !validDate(entry.date) || !validNutrientValue(entry.servings) || Number(entry.servings) <= 0
      || !textFields(entry, ['id','meal','time','timeSource','recordedAt','createdAt','recipeId']) || !['recipe','custom'].includes(entry.source)) invalid();
    if (entry.conversation !== undefined && !validConversation(entry.conversation)) invalid();
    if (!textFields(entry,['inputMethod','confirmedAt'])) invalid();
    if (entry.source === 'recipe' && (typeof entry.recipeId !== 'string' || !entry.recipeId.trim())) invalid();
    if (entry.source === 'custom') {
      const food = entry.customFood;
      if (!object(food) || !textFields(food, ['name','title','sourceLabel','method']) || !nutrientFields(food)
        || (food.baseEstimate !== undefined && (!object(food.baseEstimate) || !nutrientFields(food.baseEstimate)))) invalid();
    }
  }
  for (const [date, day] of Object.entries(value.dayRecords)) {
    if (!validateFluidRecords(day?.fluids)) invalid();
    if (day?.mealReviews !== undefined && (!object(day.mealReviews) || Object.entries(day.mealReviews).some(([meal,r])=> !MEALS.includes(meal) || !object(r) || !['reviewed','not-eaten'].includes(r.status) || !validConversation(r.conversation) || typeof r.reviewedAt !== 'string' || !Number.isFinite(Date.parse(r.reviewedAt))))) invalid();
    if (!validDate(date) || (day !== null && (!object(day) || !textFields(day, ['completedAt']) || (day.signature != null && (typeof day.signature !== 'string' || day.signature.length > 2000000)) || (day.profile !== undefined && !profileValid(day.profile))))) invalid();
  }
  if(value.customRecipes!==undefined&&(!Array.isArray(value.customRecipes)||value.customRecipes.length>500||value.customRecipes.some(r=>!object(r)||typeof r.id!=='string'||typeof r.name!=='string'||!nutrientFields(r))))invalid();
  if(value.customRecipeDetails!==undefined&&!object(value.customRecipeDetails))invalid();
  let serialized;
  try {
    serialized = JSON.stringify({ profile: value.profile, entries: value.entries, dayRecords: value.dayRecords, ...(value.customRecipes?{customRecipes:value.customRecipes}:{}), ...(value.customRecipeDetails?{customRecipeDetails:value.customRecipeDetails}:{}) }, (key, item) => {
      if (['__proto__','constructor','prototype'].includes(key) || ['function','symbol','bigint'].includes(typeof item) || (typeof item === 'number' && !Number.isFinite(item))) invalid();
      return item;
    });
  } catch { invalid(); }
  if (!partitioned && jsonbBytes(serialized) > 2000000) throw new Error('This record is too large for the current storage format. Download the draft and request the per-day storage upgrade.');
  return JSON.parse(serialized);
}
export function createCareCloud(config, fetcher = fetch) {
  const base = new URL(config?.url || config?.supabaseUrl || 'https://invalid.example');
  const key = config?.publishableKey;
  if (base.protocol !== 'https:' || base.username || base.password || !key?.startsWith('sb_publishable_')) throw new Error('Cloud connection is not configured.');
  const origin = base.origin;
  let session = null;
  let journal;
  let disposed = false;
  let generation = 0;
  let googleStarting = false;
  let restoring = null, restoringGeneration;
  let settingsRequest;
  const providerSettings = () => settingsRequest ||= request('/auth/v1/settings', { authenticated: false })
    .finally(() => { settingsRequest = undefined; });
  const appOrigin = config.appOrigin || globalThis.location?.origin;
  const signupPath = appOrigin ? '/auth/v1/signup?redirect_to=' + encodeURIComponent(new URL('/#signin', appOrigin).href) : '/auth/v1/signup';
  const storageKey = `nepholio-auth:${base.hostname}`;
  let persistedSnapshot;
  const storedSnapshot = () => { try { return globalThis.localStorage ? globalThis.localStorage.getItem(storageKey) : undefined; } catch { return undefined; } };
  function syncPersistedSession() {
    const stored = storedSnapshot();
    if (session?.verified && persistedSnapshot !== undefined && stored !== undefined && stored !== persistedSnapshot) { generation++; session = null; journal?.clear(); persistedSnapshot = undefined; }
  }
  const readStored = () => { try { return JSON.parse(globalThis.localStorage?.getItem(storageKey) || 'null'); } catch { return null; } };
  const clearStored = () => { try { globalThis.localStorage?.removeItem(storageKey); } catch {} };
  function persistSession() { try { if (session?.verified) { globalThis.localStorage?.setItem(storageKey, JSON.stringify({token:session.token,refreshToken:session.refreshToken,expiresAt:session.expiresAt})); persistedSnapshot = storedSnapshot(); } } catch {} }
  async function restoreSession() {
    if (disposed) return null;
    syncPersistedSession();
    if (session?.verified && session.expiresAt > Date.now()+60000) return account();
    if (restoring && restoringGeneration === generation) return restoring;
    const authGeneration = generation;
    const run = async () => {
      if (disposed || generation !== authGeneration) return null;
      const restoreSnapshot = storedSnapshot();
      const stored = readStored() || session;
      if (!stored || typeof stored.token !== 'string' || !Number.isFinite(stored.expiresAt)) return null;
      let result;
      if (stored.expiresAt > Date.now()+60000) result = {access_token:stored.token,refresh_token:stored.refreshToken,expires_in:(stored.expiresAt-Date.now())/1000, restoredExpiry:stored.expiresAt};
      else if (typeof stored.refreshToken === 'string' && stored.refreshToken) {
        result = await request('/auth/v1/token?grant_type=refresh_token', {method:'POST',authenticated:false,body:{refresh_token:stored.refreshToken}});
      } else { clearStored(); session = null; journal?.clear(); return null; }
      return acceptSession(result,authGeneration,restoreSnapshot);
    };
    const locks = globalThis.navigator?.locks;
    restoringGeneration = authGeneration;
    restoring = (locks ? locks.request(storageKey,run) : run()).finally(() => {
      if (restoringGeneration === authGeneration) restoring = null;
    });
    return restoring;
  }
  async function request(path, { method = 'GET', body, prefer, authenticated = true } = {}) {
    if (disposed) throw new Error('Cloud connection was closed.');
    syncPersistedSession();
    const requestGeneration = generation;
    const storedBefore = storedSnapshot();
    const actor = session?.user?.id;
    if (authenticated && session?.expiresAt <= Date.now()) {
      await restoreSession();
      syncPersistedSession();
      if (disposed || requestGeneration !== generation || actor !== session?.user?.id) throw Error('Account changed. Please retry.');
    }
    if (authenticated && path !== '/auth/v1/user' && !session?.verified) throw Error('Please sign in again.');
    if (authenticated && (!session || session.expiresAt <= Date.now())) throw new Error('Please sign in again.');
    const headers = { apikey: key, 'Content-Type': 'application/json' };
    if (authenticated) headers.Authorization = `Bearer ${session.token}`;
    if (prefer) headers.Prefer = prefer;
    let response;
    try { response = await fetcher(`${origin}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), cache: 'no-store', credentials: 'omit',signal:AbortSignal.timeout(20000) }); }
    catch { throw new Error('Cloud connection failed. Please try again.'); }
    syncPersistedSession();
    if (disposed) throw new Error('Cloud connection was closed.');
    if (generation !== requestGeneration) throw new Error('Account changed. Please retry.');
    if (!response.ok) {
      let problem = {}; try { problem = await response.json(); } catch {}
      syncPersistedSession();
      // Reading the error body is asynchronous too; it may belong to a prior account.
      if (disposed) throw new Error('Cloud connection was closed.');
      if (generation !== requestGeneration) throw new Error('Account changed. Please retry.');
      if (!authenticated && problem.code === 'email_not_confirmed') throw new Error('Confirm your email before signing in. Open the confirmation message, then return here.');
      if (!authenticated && problem.code === 'invalid_credentials') throw Object.assign(new Error('Email or password is incorrect. New here? Choose Create account first.'), { code: 'invalid_credentials' });
      if (!authenticated && problem.code === 'email_address_not_authorized') throw new Error('The email service cannot send to this address yet. Please contact Nepholio support or use Google sign-in.');
      if (!authenticated && problem.code === 'over_email_send_rate_limit') throw new Error('The email sending limit was reached. Wait before requesting another message. If this continues, contact Nepholio support.');
      if ((path.includes('grant_type=refresh_token') && [400,401,403].includes(response.status)) || (authenticated && response.status === 401)) {
        if (storedBefore === storedSnapshot()) clearStored();
        session = null; journal?.clear();
        throw new Error('Please sign in again. Check your email and password.');
      }
      if (!authenticated && problem.code === 'otp_expired') throw new Error('This code is invalid or expired. Please request a new code.');
      if (response.status === 429) throw new Error('Too many requests. Please wait and try again.');
      if (path === '/rest/v1/rpc/journal_action' && problem.code === 'PGRST202') throw Error('Daily journal storage is unavailable. The database upgrade is required.');
      if (path === '/rest/v1/rpc/journal_action' && response.status === 403) throw Error('This journal is not available to your account.');
      if (path.endsWith('/food_review_page') && problem.code === 'PGRST202')
        throw Object.assign(Error('The new review list is unavailable.'), { code: 'page_unavailable' });
      if (path === '/rest/v1/rpc/food_review_action') {
        const messages = {
          '40001': 'The submission changed. Refresh the review queue before continuing.',
          '23505': 'This barcode is already reviewed. Search for the matching item before merging.',
          '22023': 'Check the label, serving size, nutrient amounts and review details.',
          '54000': 'The daily submission limit has been reached.',
        };
        if (Object.hasOwn(messages, problem.code)) throw Error(messages[problem.code]);
      }
      if (path === '/rest/v1/rpc/food_review_action' && (problem.code === 'PGRST202' || response.status === 404)) throw new Error('Food submissions are not enabled yet. Your food journal is still available.');
      if (path === '/rest/v1/rpc/rd_access_action' && problem.code === 'PGRST202') throw new Error('Dietitian access is not available yet. The service needs to be set up by the Nepholio administrator. Your account has not been rejected.');
      if (response.status >= 500) throw Error('The cloud service is unavailable. Please try again later.');
      throw new Error(authenticated ? 'Cloud action could not be completed. Check account access and try again.' : 'Account action failed. Check your email, password and confirmation email.');
    }
    if (response.status === 204) return null;
    const text = await response.text();
    syncPersistedSession();
    if (disposed) throw new Error('Cloud connection was closed.');
    if (generation !== requestGeneration) throw new Error('Account changed. Please retry.');
    try { return text ? JSON.parse(text) : null; } catch { throw new Error('Cloud returned an unexpected response.'); }
  }
  const account = () => { syncPersistedSession(); return session?.verified ? { id: session.user.id, email: session.user.email, ...(session.user.phone ? {phone:session.user.phone} : {}) } : null; };
  async function acceptSession(result, authGeneration, restoreSnapshot) {
    if (disposed || generation !== authGeneration) throw new Error('Account changed. Please retry.');
    const checkRestoration = () => { if (restoreSnapshot !== undefined && storedSnapshot() !== restoreSnapshot) { generation++; session = null; journal?.clear(); throw new Error('Account changed. Please sign in again.'); } };
    checkRestoration();
    if (!result?.access_token) return null;
    session = { token: result.access_token, refreshToken: result.refresh_token, expiresAt: Math.min(result.restoredExpiry || Infinity, Date.now() + Math.min(Number(result.expires_in) || 3600, 3600) * 1000) };
    try {
      const user = await request('/auth/v1/user');
      if (!isAccountId(user?.id)) throw new Error('Account response could not be verified.');
      if (generation !== authGeneration) throw new Error('Account changed. Please retry.');
      checkRestoration();
      session.user = { id: user.id, email: typeof user.email === 'string' ? user.email : undefined, phone: typeof user.phone === 'string' ? user.phone : undefined }; session.verified = true;
      persistSession();
      return account();
    } catch (error) { if (generation === authGeneration) { session = null; journal?.clear(); } throw error; }
  }
  async function authenticate(email, password, signup) {
    session = null; journal?.clear();
    const authGeneration = ++generation;
    const result = await request(signup ? signupPath : '/auth/v1/token?grant_type=password', { method: 'POST', authenticated: false, body: { email: email.trim(), password } });
    return acceptSession(result, authGeneration);
  }
  const useProjection = config.journalV2 === true || config.journalRead === true;
  const enableJournal = () => journal ||= createJournalClient({ request, account, validate: validateCareRecord });
  if (useProjection) enableJournal();
  const saveDaily = () => config.journalV2 === true || journal?.usesDailyStorage();
  return {
    get separateLibrary() { return useProjection || Boolean(journal?.usesDailyStorage()); },
    account,
    restoreSession,
    storageKey,
    forgetSession: () => { generation++; session = null; journal?.clear(); },
    async foodReview(action, payload = {}) {
      if (action === 'page' || action === 'status' || action === 'photo') {
        const read = action === 'page' ? payload : action === 'photo'
          ? { queue: 'photo', id: payload.id, version: payload.version }
          : { queue: 'status' };
        try {
          return await request('/rest/v1/rpc/food_review_page', { method: 'POST', body: { payload: read } });
        } catch (error) {
          // Before the page migration, only a missing RPC permits the old
          // read path. Never retry permissions, network errors or decisions.
          if (action === 'page' || error.code !== 'page_unavailable') throw error;
        }
      }
      if (!['status', 'search', 'list', 'photo', 'submit', 'approve', 'needs-info', 'reject', 'merge'].includes(action)) throw new Error('Invalid food review action.');
      return request('/rest/v1/rpc/food_review_action', { method: 'POST', body: { action, payload } });
    },
    async rdAccess(action='status', payload={}) {
      if (!['status','submit','list','audit','decide','invite','invitations','cancel_invite','accept_invite'].includes(action)) throw new Error('Invalid RD access action.');
      return request('/rest/v1/rpc/rd_access_action',{method:'POST',body:{action,payload}});
    },
    async invitations(action='list',payload={}) {
      if(!['list','create','get','accept','decline','cancel'].includes(action))throw new Error('Invalid invitation action.');
      try{return await request('/rest/v1/rpc/care_invitation_action',{method:'POST',body:{action,payload}});}
      catch(error){if(!this.accessToken())throw error;throw new Error('Could not complete the invitation. Use the invited, verified email; check expiration and try again.');}
    },
    async sendInvitationEmail(id) {
      const requestGeneration=generation;
      const token=this.accessToken();if(!token)throw new Error('Please sign in again.');
      const response=await fetcher('/api/care-invitation-email',{method:'POST',headers:{Authorization:`Bearer ${token}`,'Content-Type':'application/json'},body:JSON.stringify({id}),credentials:'omit',cache:'no-store',signal:AbortSignal.timeout(30000)});
      const result=await response.json();
      if(disposed)throw new Error('Cloud connection was closed.');
      if(generation!==requestGeneration)throw new Error('Account changed. Please retry.');
      if(!response.ok)throw new Error(result.error || 'Email was not sent.');return result;
    },
    async phoneAvailable() {
      const settings = await providerSettings();
      return settings?.external?.phone === true;
    },
    async sendPhoneCode(phone) {
      const normalized=String(phone).replace(/[\s()-]/g,'');
      if (!/^\+[1-9]\d{7,14}$/.test(normalized)) throw new Error('Enter a phone number with its country code, such as +1.');
      if (!await this.phoneAvailable()) throw new Error('Phone sign-in is not available yet. Please use Google or email.');
      await request('/auth/v1/otp',{method:'POST',authenticated:false,body:{phone:normalized,channel:'sms',create_user:true}});
    },
    async verifyPhoneCode(phone,token) {
      if (!/^\+[1-9]\d{7,14}$/.test(phone) || !/^\d{6}$/.test(token)) throw new Error('Enter the six-digit code from your text message.');
      session = null; journal?.clear();
      const authGeneration=++generation;
      const result=await request('/auth/v1/verify',{method:'POST',authenticated:false,body:{phone,token,type:'sms'}});
      const user=await acceptSession(result,authGeneration);
      if(!user)throw new Error('The code could not be verified. Please request a new code.');
      return user;
    },
    async googleAvailable() {
      const settings = await providerSettings();
      return settings?.external?.google === true;
    },
    async signInWithGoogle(browser = window) {
      if (googleStarting) return;
      googleStarting = true;
      const authGeneration = generation;
      try {
      if (!await this.googleAvailable()) throw new Error('Google sign-in is being set up. Please use email for now.');
      const verifier = Array.from(crypto.getRandomValues(new Uint8Array(32)), byte => byte.toString(16).padStart(2, '0')).join('');
      const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
      const challenge = btoa(String.fromCharCode(...digest)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
      const redirect = new URL('/', browser.location.href);
      if (disposed) throw new Error('Cloud connection was closed.');
      if (authGeneration !== generation) throw new Error('Account changed. Please retry.');
      browser.sessionStorage.setItem('clearplate-google-pkce', JSON.stringify({ verifier, createdAt: Date.now(), origin: redirect.origin, returnHash: new URL(browser.location.href).hash }));
      const url = new URL('/auth/v1/authorize', origin);
      url.search = new URLSearchParams({ provider: 'google', redirect_to: redirect.href, code_challenge: challenge, code_challenge_method: 's256', prompt: 'select_account' }).toString();
      browser.location.assign(url.href);
      } finally { googleStarting = false; }
    },
    async finishGoogleSignIn(browser = window) {
      const url = new URL(browser.location.href);
      if (!url.searchParams.has('code') && !url.searchParams.has('error')) return null;
      const code = url.searchParams.get('code');
      const denied = url.searchParams.has('error');
      for (const name of ['code', 'error', 'error_code', 'error_description']) url.searchParams.delete(name);
      let pending;
      try { pending = JSON.parse(browser.sessionStorage.getItem('clearplate-google-pkce')); } catch {}
      browser.sessionStorage.removeItem('clearplate-google-pkce');
      // Restore only a local hash; never navigate to an origin supplied by callback parameters.
      const returnHash = pending?.origin === url.origin && typeof pending.returnHash === 'string' && /^#(?:rd-signin|care-invite\/[0-9a-f-]{36})$/i.test(pending.returnHash) ? pending.returnHash : url.hash;
      browser.history.replaceState(null, '', url.pathname + url.search + returnHash);
      if (returnHash !== url.hash) browser.dispatchEvent?.(new Event('hashchange'));
      if (denied) throw new Error('Google sign-in was not completed. Please try again or use email.');
      if (!pending || pending.origin !== url.origin) throw new Error('Google sign-in state is missing on this website. Start Google sign-in again in this tab on the same website where you began. If this repeats, the sign-in redirect configuration needs review.');
      if (!pending || !/^[a-f0-9]{64}$/.test(pending.verifier) || pending.origin !== url.origin || !Number.isFinite(pending.createdAt) || Date.now() - pending.createdAt > 600000 || pending.createdAt > Date.now()) throw new Error('This sign-in link has expired. Start Google sign-in again in this tab.');
      session = null; journal?.clear();
      const authGeneration = ++generation;
      const result = await request('/auth/v1/token?grant_type=pkce', { method: 'POST', authenticated: false, body: { auth_code: code, code_verifier: pending.verifier } });
      const user = await acceptSession(result, authGeneration);
      if (!user) throw new Error('Google sign-in could not be completed. Please try again.');
      return user;
    },
    accessToken: () => { syncPersistedSession(); return session?.verified && session.expiresAt > Date.now() ? session.token : null; },
    clearSession: () => { generation++; session = null; journal?.clear(); clearStored(); },
    dispose: () => { generation++; disposed = true; session = null; journal?.clear(); },
    signIn: (email, password) => authenticate(email, password, false),
    signUp: (email, password) => authenticate(email, password, true),
    async signInOrSignUp(email, password) {
      // Authenticate existing users before requesting any registration email.
      // Only invalid credentials permit signup; outages and rate limits do not.
      try { return await authenticate(email, password, false); }
      catch (error) {
        if (error.code !== 'invalid_credentials') throw error;
      }
      return authenticate(email, password, true);
    },
    async signOut() {
      const token = session?.token;
      generation++; session = null; journal?.clear(); clearStored();
      if (!token || disposed) return;
      let response;
      try { response = await fetcher(`${origin}/auth/v1/logout?scope=local`, { method: 'POST', headers: { apikey: key, Authorization: `Bearer ${token}` }, cache: 'no-store', credentials: 'omit', signal: AbortSignal.timeout(20000) }); }
      catch { throw new Error('Signed out on this device. Cloud logout could not be confirmed.'); }
      if (!response.ok) throw new Error('Signed out on this device. Cloud logout could not be confirmed.');
    },
    expandJournal: (months, version, scope) => enableJournal().expand(months, version, scope),
    async own(selection, preview = false) {
      if (journal) return journal.own(selection, preview);
      const owner=account();if(!owner)throw new Error('Please sign in again.');
      const rows=await request(`/rest/v1/care_records?owner_id=eq.${owner.id}&select=owner_id,record,updated_at`);
      if(!Array.isArray(rows)||rows.length>1)throw new Error('Unexpected cloud record.');
      if(!rows.length)return null;
      if (rows[0]?.owner_id !== owner.id || typeof rows[0]?.updated_at !== 'string') throw Error('Unexpected cloud record.');
      if (rows[0]?.record?.storageVersion === 2) return enableJournal().own(selection, preview);
      return {...rows[0],record:validateCareRecord(rows[0].record)};
    },
    async save(record, expectedVersion, scope) {
      if (saveDaily()) return journal.save(record, expectedVersion, scope);
      const snapshot=validateCareRecord(record),owner=account();if(!owner)throw new Error('Please sign in again.');
      const updated_at=new Date(Math.max(Date.now(),Date.parse(expectedVersion||'')+1||0)).toISOString();
      const rows=expectedVersion===null
        ? await request('/rest/v1/care_records?on_conflict=owner_id',{method:'POST',prefer:'resolution=ignore-duplicates,return=representation',body:{owner_id:owner.id,record:snapshot,updated_at}})
        : await request(`/rest/v1/care_records?owner_id=eq.${owner.id}&updated_at=eq.${encodeURIComponent(expectedVersion)}`,{method:'PATCH',prefer:'return=representation',body:{record:snapshot,updated_at}});
      if(!Array.isArray(rows)||rows.length!==1){const latest=await this.own();if(latest&&samePendingRecord(latest.record,snapshot))return latest;const error=new Error('Another device changed this record. Refresh the cloud record before retrying.');error.code='record_conflict';error.latest=latest;throw error;}
      return {record:validateCareRecord(rows[0].record),updated_at:rows[0].updated_at};
    },
    async upload(record) {
      if (saveDaily()) return journal.save(record, null);
      const snapshot = validateCareRecord(record);
      const owner = account();
      if (!owner) throw new Error('Please sign in again.');
      return request('/rest/v1/care_records?on_conflict=owner_id', { method: 'POST', prefer: 'resolution=merge-duplicates,return=representation', body: { owner_id: owner.id, record: snapshot, updated_at: new Date().toISOString() } });
    },
    async grants() {
      const rows = await request(`/rest/v1/care_grants?owner_id=eq.${account()?.id}&select=reader_id,created_at`);
      if (!Array.isArray(rows) || rows.some((row) => !isAccountId(row?.reader_id))) throw new Error('Cloud returned an unexpected access list.');
      return rows.map(({reader_id,created_at}) => ({reader_id,created_at}));
    },
    async revoke(readerId) {
      if (!isAccountId(readerId)) throw new Error('Invalid account ID.');
      return request(`/rest/v1/care_grants?owner_id=eq.${account()?.id}&reader_id=eq.${readerId.trim()}`, { method: 'DELETE' });
    },
    async shared() {
      const rows = journal ? await journal.shared() :
        await request(`/rest/v1/care_records?owner_id=neq.${account()?.id}&select=owner_id,updated_at,name:record->profile->>name&order=updated_at.desc`);
      if (!Array.isArray(rows) || rows.some((row) => !isAccountId(row?.owner_id) || typeof row.updated_at !== 'string')) throw new Error('Cloud returned an unexpected patient list.');
      return rows.map(({ owner_id, updated_at, profile, name }) => {
        const label = name ?? profile?.name;
        return { owner_id, updated_at, profile: { name: typeof label === 'string' ? label.trim().slice(0, 200) : '' } };
      });
    },
    async read(ownerId, selection) {
      if (!isAccountId(ownerId)) throw new Error('Invalid patient account ID.');
      if (journal) return journal.read(ownerId, selection);
      // Request only logged fields, even when the server predates journal_action.
      const columns = 'owner_id,updated_at,profile:record->profile,entries:record->entries,days:record->dayRecords,format:record->storageVersion';
      const rows = await request('/rest/v1/care_records?owner_id=eq.' + ownerId + '&select=' + columns);
      if (!Array.isArray(rows)) throw new Error('Cloud returned an unexpected record.');
      if (!rows.length) throw new Error('This record is no longer shared with your account.');
      if (rows.length !== 1 || rows[0]?.owner_id !== ownerId || typeof rows[0].updated_at !== 'string') throw new Error('Cloud returned an unexpected record.');
      const { owner_id, updated_at, format, profile, entries, days } = rows[0];
      if (format === 2) return enableJournal().read(ownerId, selection);
      return { owner_id, updated_at, record: validateCareRecord({ profile, entries, dayRecords: days, storageVersion: format }) };
    },
  };
}
