import { visibleRefresh } from '../utils/visibleRefresh.js';
import { lazySection } from './LazySection';
import { Smartphone } from 'lucide-react';
import GoogleMark from './GoogleMark';
import { Suspense, useEffect, useRef, useState } from 'react';
import { createCareCloud } from '../utils/careCloud';
import { signOutAccount } from '../utils/accountNavigation.js';
import './care-connection.css';

const CareInvitations = lazySection('invitations', () => import('./CareInvitations'));
const ReviewedRDAccessGate = lazySection('the dietitian workspace', () => import('./RDAccessGate').then(module => ({ default: module.ReviewedRDAccessGate })));

export default function CareConnection({ activePage = true, onBack, backLabel="Back to Today", initialNotice="", mode = 'patient', requestedMode = 'signin', onAuthModeChange, onGoogleAvailability, onSync, syncStatus, onReviewRecord, onSessionChange, onVerifying, onInvitationCount, onSignOut }) {
  const client = useRef(null);
  const mountedRef = useRef(false);
  const busyRef = useRef(false);
  const verifying = useRef(false);
  const callbacks = useRef({ onReviewRecord, onSessionChange, onVerifying, onSignOut });
  callbacks.current = { onReviewRecord, onSessionChange, onVerifying, onSignOut };
  const authMode = requestedMode === 'signup' ? 'signup' : 'signin';
  useEffect(() => {
    setLoginMethod('email');
    setEmailStep(false);
    setPassword('');
  }, [requestedMode]);
  const [googleAvailable, setGoogleAvailable] = useState(false);
  const [loginMethod, setLoginMethod] = useState('email');
  const [emailStep, setEmailStep] = useState(false);
  const [phoneAvailable, setPhoneAvailable] = useState(false);
  const [phone, setPhone] = useState('+1 ');
  const [otp, setOtp] = useState('');
  const [sentTo, setSentTo] = useState('');
  const [resendAt, setResendAt] = useState(0);
  const [now, setNow] = useState(Date.now());
  useEffect(() => { if (!sentTo) return; const id=setInterval(()=>setNow(Date.now()),1000); return ()=>clearInterval(id); }, [sentTo]);
  const [ready, setReady] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [unavailable, setUnavailable] = useState(false);
  const canRetry = useRef(false);
  function retryConnection() {
    if (!canRetry.current) return;
    canRetry.current = false;
    setUnavailable(false);
    setMessage('Checking cloud connection…');
    setAttempt(value => value + 1);
  }
  useEffect(() => {
    if (!['home', 'how-it-works'].includes(requestedMode)) retryConnection();
  }, [requestedMode]);
  const [account, setAccount] = useState(null);
  const accountRef = useRef(account);
  accountRef.current = account;
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [connections, setConnections] = useState([]);
  const [permissionError, setPermissionError] = useState(false);
  const [connectionOwner, setConnectionOwner] = useState(null);
  const [connectionVersion, setConnectionVersion] = useState(0);
  const [grants, setGrants] = useState([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('Checking cloud connection…');
  const isRD = mode === 'rd';
  useEffect(() => {
    let mounted = true;
    mountedRef.current = true;
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 15000);
    fetch('/api/care-config', { cache: 'no-store', signal: controller.signal }).then(async (response) => {
      if (!response.ok) throw new Error();
      const config = await response.json();
      clearTimeout(timeout);
      if (!mounted) return;
      if (config?.configured === false) {
        canRetry.current = true;
        setUnavailable(true);
        setMessage('Cloud connection is unavailable. Sign-in is not configured for this site. Please contact the site owner.');
        return;
      }
      client.current = createCareCloud(config);
      setReady(true); setMessage(initialNotice);
      client.current.phoneAvailable().then(enabled=>{if(mounted)setPhoneAvailable(enabled);}).catch(()=>{});
      client.current.googleAvailable().then(enabled => { if (mounted) { setGoogleAvailable(enabled); onGoogleAvailability?.(enabled); } }).catch(() => {});
      try {
        const user = await client.current.finishGoogleSignIn() || await client.current.restoreSession();
        if (mounted && user) { setAccount(user); callbacks.current.onSessionChange?.({ accessToken: client.current.accessToken(), account: user, client: client.current }); setMessage(''); }
      } catch (error) { if (mounted) setMessage(error.message); }
    }).catch(() => {
      clearTimeout(timeout);
      if (!mounted) return;
      canRetry.current = true;
      setUnavailable(true);
      setMessage('Cloud connection is unavailable. Check your connection and try again to sign in.');
    });
    let revision = 0;
    const conceal = value => {
      verifying.current = value;
      callbacks.current.onVerifying?.(value);
    };
    const clearAccount = () => {
      accountRef.current = null;
      setAccount(null); setGrants([]); setConnections([]); setConnectionOwner(null);
      callbacks.current.onSessionChange?.(null);
      callbacks.current.onReviewRecord?.(null);
    };
    const refreshSession = async (replacement = false) => {
      const active = client.current;
      if (!mounted || !active || (!replacement && (busyRef.current || verifying.current))) return;
      const run = ++revision;
      const before = active.accessToken();
      // A storage event can carry a renewal or a different user. Preserve
      // the editor tree but hide it until the server verifies the identity.
      const mustVerify = replacement || (!before && Boolean(accountRef.current));
      if (mustVerify) conceal(true);
      try {
        const user = await active.restoreSession();
        if (!mounted || run !== revision || active !== client.current) return;
        if (user && (user.id !== accountRef.current?.id || before !== active.accessToken())) {
          if (accountRef.current?.id !== user.id) {
            setGrants([]); setConnections([]); setConnectionOwner(null);
          }
          accountRef.current = user;
          setAccount(user);
          callbacks.current.onSessionChange?.({accessToken:active.accessToken(),account:user,client:active});
        } else if (!user && accountRef.current) clearAccount();
      } catch {
        if (!mounted || run !== revision) return;
        if (mustVerify || !active.accessToken()) clearAccount();
        setMessage('Could not reconnect. Your saved sign-in will be retried.');
      } finally {
        if (mounted && run === revision && mustVerify) conceal(false);
      }
    };
    const renew = () => { if (canRetry.current) retryConnection(); else void refreshSession(); };
    window.addEventListener('online', retryConnection);
    const storageChanged = event => {
      if (!client.current || (event.key !== null && event.key !== client.current.storageKey)) return;
      client.current.forgetSession();
      if (!event.newValue) {
        revision++; clearAccount(); conceal(false);
      } else void refreshSession(true);
    };
    const timer = window.setInterval(renew,30000);
    window.addEventListener('focus',renew);
    window.addEventListener('storage',storageChanged);
    return () => {
      mounted = false;
      mountedRef.current = false;
      controller.abort();
      clearTimeout(timeout);
      if (verifying.current) conceal(false);
      clearInterval(timer);
      window.removeEventListener('online', retryConnection);
      window.removeEventListener('focus', renew);
      window.removeEventListener('storage', storageChanged);
      client.current?.dispose();
    };
  }, [attempt]);
  useEffect(() => {
    if (!account || isRD) return;
    let version = 0;
    const active = client.current;
    const refresh = async () => {
      const request = ++version;
      try {
        const rows = await active.grants();
        if (request !== version || active !== client.current || verifying.current || accountRef.current?.id !== account.id) return;
        setGrants(rows);
        setConnectionOwner(account.id);
        setPermissionError(false);
      } catch {
        if (request !== version || active !== client.current || verifying.current || accountRef.current?.id !== account.id) return;
        setConnectionOwner(null);
        setPermissionError(true);
        if (!active.accessToken()) {
          setAccount(null); setGrants([]); setConnections([]);
          callbacks.current.onSessionChange?.(null);
          callbacks.current.onReviewRecord?.(null);
        }
      }
    };
    const stop = visibleRefresh(refresh, 15000, {
      blocked: () => busyRef.current || verifying.current,
    });
    return () => { version++; stop(); };
  }, [isRD, account?.id, connectionVersion]);
  async function action(operation) {
    if (busyRef.current || verifying.current || !mountedRef.current) return;
    busyRef.current = true;
    setBusy(true); setMessage('');
    try { await operation(); }
    catch (error) {
      if (!mountedRef.current) return;
      setMessage(error.message || 'Cloud action could not be completed.');
      if (!client.current?.accessToken()) {
        setAccount(null); setGrants([]); setConnections([]);
        callbacks.current.onSessionChange?.(null); callbacks.current.onReviewRecord?.(null);
      }
    } finally { busyRef.current = false; if (mountedRef.current) setBusy(false); }
  }
  useEffect(() => {
    if (ready && requestedMode === 'google') {
      onAuthModeChange?.('signin');
      action(() => client.current.signInWithGoogle());
    }
  }, [ready, requestedMode]);
  async function authenticate(signup) {
    await action(async () => {
      let user;
      try { user = await client.current[signup ? 'signInOrSignUp' : 'signIn'](email, password); }
      catch (error) { if (signup && mountedRef.current) onAuthModeChange?.('signin'); throw error; }
      finally { if (mountedRef.current) setPassword(''); }
      setAccount(user);
      if (!user) {
        onAuthModeChange?.('signin');
        setMessage('Check your inbox and spam folder if this is a new account, then sign in below after confirming your email. Already registered? Sign in with your original password or Google. Creating an account again does not reset your password. You do not need to submit registration again.');
        return;
      }
      callbacks.current.onSessionChange?.({ accessToken: client.current.accessToken(), account: user, client: client.current });
      setMessage('Signed in. Your account ID is shown below.');

    });
  }
  const logOut = () => action(async () => {
    const result = callbacks.current.onSignOut ? await callbacks.current.onSignOut(client.current) : await signOutAccount(client.current);
    if (result === false) { setMessage('You are still signed in. Check unsynced changes.'); return; }
    if (mountedRef.current) { setAccount(null); setGrants([]); setConnections([]); setMessage(result?.warning || 'Logged out.'); }
    if (!callbacks.current.onSignOut) { callbacks.current.onSessionChange?.(null); callbacks.current.onReviewRecord?.(null); }
  });
  if (isRD && account) return <Suspense fallback={<p role="status">Loading dietitian access…</p>}><ReviewedRDAccessGate client={client.current} key={account.id} account={account} busy={busy} onSignOut={logOut} /></Suspense>;
  return <section className="care-connection" aria-labelledby="care-connection-title">
    {account && !isRD && onBack && <button type="button" className="secondary-button" onClick={onBack}>{backLabel}</button>}
    <header><h2 id="care-connection-title">{!account ? 'Your Nepholio account' : 'My dietitian'}</h2><p>{!account ? 'Sign in to save your food record. This browser remembers your sign-in. Sign out on shared devices. Unsynced drafts stay here until saved or discarded. New here? Create an account first.' : 'Review who has access to your food record. Only approved dietitians you authorize can read your saved records.'}</p></header>
    {ready && !account && <form onSubmit={(event) => {
      event.preventDefault();
      if (loginMethod === 'phone') {
        action(async () => {
          if (!sentTo) { await client.current.sendPhoneCode(phone); setSentTo(phone.replace(/[\s()-]/g,'')); setResendAt(Date.now()+60000); setNow(Date.now()); setMessage('Enter the code from your text message.'); }
          else { const user=await client.current.verifyPhoneCode(sentTo,otp); setAccount(user); setOtp(''); callbacks.current.onSessionChange?.({accessToken:client.current.accessToken(),account:user,client:client.current}); setMessage('Signed in.'); }
        });
      } else if (!emailStep) { setEmailStep(true); }
      else authenticate(authMode === 'signup');
    }}>
      <p className="auth-intro">{requestedMode==='rd-signin'?'Use your verified work email or Google account to apply or check your review status.':authMode==='signup'?'Create an account, or use your existing email and password to return to your account.':'Welcome back. Sign in with your existing email and password or Google.'}</p>
      <button className="google-signin" type="button" disabled={busy || !googleAvailable} onClick={() => action(() => {try{if(requestedMode==='rd-signin')sessionStorage.setItem('renalsync-login-destination','rd');}catch{}return client.current.signInWithGoogle();})}><GoogleMark />Continue with Google</button>
      {!googleAvailable && <p className="care-help">Google sign-in is being set up. You can use email below.</p>}
      {phoneAvailable ? <button className="google-signin phone-signin" type="button" disabled={busy} aria-expanded={loginMethod==='phone'} onClick={()=>{setLoginMethod(loginMethod==='phone'?'email':'phone');setMessage('');}}><Smartphone size={19} aria-hidden="true" />Continue with phone</button> : <p className="care-help">Phone sign-in is coming soon.</p>}
      {loginMethod==='phone' ? <>
        <div className="auth-divider">use a text message code</div>
        <label>Mobile phone number<input type="tel" inputMode="tel" autoComplete="tel" placeholder="+1 555 123 4567" required disabled={!phoneAvailable || !!sentTo} value={phone} onChange={e=>setPhone(e.target.value)} /></label>
        <p className="care-help">Include your country code, such as +1 for the US and Canada. We will text you a sign-in code.</p>
        {sentTo && <label>Verification code<input inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} required value={otp} onChange={e=>setOtp(e.target.value.replace(/\D/g,''))} /></label>}
        <div className="care-actions"><button className="account-submit" disabled={busy || !phoneAvailable}>{busy?'Please wait…':sentTo?'Verify and continue':'Send code'}</button></div>
        {sentTo && <><button className="auth-text-action" type="button" disabled={busy || now<resendAt} onClick={()=>action(async()=>{await client.current.sendPhoneCode(sentTo);setResendAt(Date.now()+60000);setNow(Date.now());setMessage('A new code was sent.');})}>{now<resendAt?`Resend in ${Math.ceil((resendAt-now)/1000)}s`:'Resend code'}</button><button className="auth-text-action" type="button" disabled={busy} onClick={()=>{setSentTo('');setOtp('');setMessage('');}}>Use a different number</button></>}
        <button type="button" className="auth-text-action" disabled={busy} onClick={()=>{setLoginMethod('email');setMessage('');}}>Use email instead</button>
      </> : <>
        <div className="auth-divider">or use email</div>
        <label>Email<input autoComplete="username" type="email" required value={email} onChange={(event) => setEmail(event.target.value)} /></label>
        {emailStep && <><label>Password<input autoComplete={authMode === 'signup' ? 'new-password' : 'current-password'} type="password" minLength="8" required value={password} onChange={(event) => setPassword(event.target.value)} /></label><p className="care-help">{authMode==='signup'?'Use at least 8 characters. We will email you a confirmation link.':'Enter the password for your Nepholio account.'}</p></>}
        <div className="care-actions"><button className="account-submit" disabled={busy} type="submit">{busy ? 'Please wait…' : !emailStep ? 'Continue with email' : authMode === 'signup' ? 'Create account' : 'Sign in'}</button></div>
        <button className="auth-text-action" type="button" disabled={busy} onClick={()=>{setMessage('');onAuthModeChange?.(authMode==='signup'?'signin':'signup');}}>{authMode==='signup'?'Already have an account? Sign in':'New here? Create an email account'}</button>
      </>}
      <p className="care-help auth-footnote">{requestedMode === 'rd-signin' ? 'You need approval and patient consent before viewing a record.' : 'You choose when to share your food record with your care team.'}</p>
      {requestedMode==='rd-signin'&&<button className="auth-text-action" type="button" onClick={()=>onAuthModeChange?.('signin')}>Here to track your meals? Patient sign in →</button>}
      <button className="auth-text-action auth-back" type="button" onClick={()=>onAuthModeChange?.('home')}>Back to home</button>
    </form>}
    {account && <>
      <details className="care-account-details"><summary>Account & patient access</summary><div className="care-account"><strong>{account.email || account.phone || 'Signed-in account'}</strong><label>Your account ID<input readOnly value={account.id} onFocus={(event) => event.target.select()} /></label><button disabled={busy} type="button" onClick={logOut}>Log out</button></div><p className="care-help">This identifies your signed-in account. To switch accounts, log out first.</p></details>
      <Suspense fallback={<p role="status">Loading invitations…</p>}><CareInvitations activePage={activePage} key={account.id} client={client.current} account={account} isRD={false}
        refreshKey={connectionVersion}
        onConnections={rows=>{
          setConnections(rows.filter(i=>i.owner_id===account.id && i.status==='accepted' && i.active && i.reviewed_sender));
          onInvitationCount?.(rows.filter(i=>i.reader_id!==account.id && i.status==='pending' && Date.parse(i.expires_at)>Date.now()).length);
        }}
        onChanged={()=>setConnectionVersion(v=>v+1)} /></Suspense>
      <div className="care-owner">
        <p className="care-help" role="status">{syncStatus || 'Changes save automatically to your private account.'}</p>
        <button className="care-upload" disabled={busy} type="button" onClick={()=>{setConnectionVersion(v=>v+1);onSync?.();}}>Refresh cloud record</button>
        <h3>Dietitian connections</h3>
        {permissionError && <p role="alert">Could not refresh account access. <button type="button" onClick={()=>setConnectionVersion(v=>v+1)}>Retry permissions</button></p>}
        {!permissionError && connectionOwner!==account.id && <p role="status">Checking saved permissions…</p>}
        {connectionOwner===account.id && !grants.length && <p>Ask your dietitian to invite your verified email. Review the invitation here before sharing.</p>}
        {connectionOwner===account.id && <ul>{grants.map(({reader_id:id})=>{
          const connection=connections.find(i=>i.reader_id===id);
          return <li key={id}>
            <span>{connection ? <><strong>{connection.reader_name}</strong><br />{connection.reader_email} · Read only</> : <>Saved permission · check invitation status<br /><code>{id}</code></>}</span>
            <button disabled={busy} type="button" onClick={()=>action(async()=>{
              await client.current.revoke(id);
              setConnections(rows=>rows.filter(i=>i.reader_id!==id));
              setGrants(rows=>rows.filter(g=>g.reader_id!==id));
              setConnectionVersion(v=>v+1);
              setMessage('Access revoked. Previously viewed or downloaded copies cannot be recalled.');
            })}>Revoke access</button>
          </li>;
        })}</ul>}
      </div>
    </>}
    {unavailable && <button type="button" className="primary-button" onClick={retryConnection}>Retry connection</button>}
    {message && <p className="care-status" role="status" aria-live="polite">{message}</p>}
  </section>;
}
