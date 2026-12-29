import { lazySection, useSectionNavigation } from './components/LazySection';
import { Fragment, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { BookOpen, CalendarDays, History, Info, Settings2 } from 'lucide-react';
import AuthLanding from './components/AuthLanding';
import CareConnection from './components/CareConnection';
import FoodReviewNotice from './components/FoodReviewNotice';
import Logo from './components/Logo';
import UnsyncedDraft from './components/UnsyncedDraft';
import { EditorContext, useEditorRegistry } from './hooks/useEditorGuard';
import { usePageReturn } from './hooks/usePageReturn';
import { useJournalSync } from './hooks/useJournalSync';
import { useLocalDay } from './hooks/useLocalDay';
import { useRecipeLibrary } from './hooks/useRecipeLibrary';
import { defaultAccountPage, signOutAccount } from './utils/accountNavigation';
import { captureCareInvitation } from './utils/careInvitation';
import { moveLinkedFluids } from './utils/fluids';
import { appendFoods, updateFluids, removeFoodWithDrink, toggleDay } from './utils/journalActions';
import { appendVoiceMeal } from './utils/liveMealTools';
import { reorderMealEntries } from './utils/meals';
import { needsOnboarding } from './utils/onboarding';
import { patientPageFromHash, writePatientPage, openWorkspacePage, workspaceReturnPage, hasWorkspaceReturn, createReturnClickGuard } from './utils/patientNavigation';
import { profileForStorage } from './utils/profile';
import { captureRDInvitation } from './utils/rdAccess';

const TodayView = lazySection('Today', () => import('./components/TodayView'));
const VoiceAssistant = lazySection('the voice assistant', () => import('./components/VoiceAssistant'));
const VoiceLogDrawer = lazySection('the voice log', () => import('./components/VoiceLogDrawer'));
const CustomFoodModal = lazySection('the food label editor', () => import('./components/CustomFoodModal'));
const FoodReviewWorkspace = lazySection('Food submissions', () => import('./components/FoodReviewWorkspace'));
const HistoryView = lazySection('History', () => import('./components/HistoryView'));
const Onboarding = lazySection('setup', () => import('./components/Onboarding'));
const ProfileDrawer = lazySection('Profile', () => import('./components/ProfileDrawer'));
const RecipeLibrary = lazySection('Recipes', () => import('./components/RecipeLibrary'));
const RecipeImport = lazySection('recipe import', () => import('./components/RecipeImport'));
const UsdaFoodModal = lazySection('USDA search', () => import('./components/UsdaFoodModal'));
const RemoveLinkedDrinkDialog = lazySection('the linked drink', () => import('./components/RemoveLinkedDrinkDialog'));
const RDAccessGate = lazySection('the dietitian workspace', () => import('./components/RDAccessGate'));
const ReviewedRDAccessGate = lazySection('the dietitian workspace', () => import('./components/RDAccessGate').then(module => ({ default: module.ReviewedRDAccessGate })));
const RecipeDetailView = lazySection('this recipe', () => import("./components/RecipeDetailView"));
const AddMealModal = lazySection('the meal editor', () => import("./components/AddMealModal"));
const EditFoodModal = lazySection('the food editor', () => import("./components/EditFoodModal"));

const detailReturnLabels = {
  today: "today’s meals",
  recipes: "recipes",
  history: "food history",
};

const localPreview = import.meta.env.DEV && ['localhost', '127.0.0.1', '[::1]'].includes(window.location.hostname) && new URLSearchParams(window.location.search).get('preview') === 'local';

export default function App({emailNotice=""}) {
  const section = useSectionNavigation();
  const editors = useEditorRegistry();
  const recipeVisits = useRef(new Map());
  const returningRecipe = useRef(false);
  const fluidForm = useRef(null);
  const [logoutNotice, setLogoutNotice] = useState('');
  const [connectionGeneration, setConnectionGeneration] = useState(0);
  const [dietitianDemoOpen, setDietitianDemoOpen] = useState(false);
  const [foodReviewBarcode,setFoodReviewBarcode]=useState('');
  const [foodReviewOpen, setFoodReviewOpen] = useState(false);
  const closingWorkspace = useRef(false);
  const returnClickGuard = useMemo(() => createReturnClickGuard(), []);
  const [onboardingBusy, setOnboardingBusy] = useState(false);
  const previewKind = new URLSearchParams(window.location.search).get('as') === 'dietitian' ? 'dietitian' : 'patient';
  useEffect(() => {
    if (!localPreview) return;
    let live = true;
    import('./utils/localPreview.js').then(({ createLocalPreviewSession }) => {
      if (live) connectSession(createLocalPreviewSession(previewKind));
    });
    return () => { live = false; };
  }, []);
  const [authPage, setAuthPage] = useState(() => {const hash=window.location.hash.slice(1);if(patientPageFromHash(window.location.hash)||window.location.hash==='#food-submissions')return 'signin';if(captureRDInvitation())return 'rd-signin';const pending=captureCareInvitation();if(hash.startsWith('care-invite/'))return 'care-invite';if(/[?&](code|error)=/.test(window.location.search))return pending?'care-invite':'signin';return ['how-it-works','signin','signup','rd-signin'].includes(hash)?hash:'home';});
  function navigateAuth(page) {
    setAuthPage(page);
    try{if(page==='rd-signin')sessionStorage.setItem('renalsync-login-destination','rd');else if(page!=='google')sessionStorage.removeItem('renalsync-login-destination');}catch{}
    const hash = page === 'home' ? '' : `#${page === 'google' ? 'signin' : page}`;
    if (window.location.hash !== hash) window.history.pushState(null, '', `${window.location.pathname}${window.location.search}${hash}`);
    window.scrollTo(0, 0);
  }
  useEffect(() => {
    const restore = () => { const hash = window.location.hash.slice(1); if(patientPageFromHash(window.location.hash)||window.location.hash==='#food-submissions'){setAuthPage('signin');}else if(captureRDInvitation()){setAuthPage('rd-signin');}else if(hash.startsWith('care-invite/')){captureCareInvitation();setAuthPage('care-invite');}else setAuthPage(['how-it-works','signin','signup','rd-signin'].includes(hash)?hash:'home'); };
    window.addEventListener('popstate', restore);
    window.addEventListener('hashchange', restore);
    return () => { window.removeEventListener('popstate', restore); window.removeEventListener('hashchange', restore); };
  }, []);
  const [googleAvailable, setGoogleAvailable] = useState(false);
  const [importOpen,setImportOpen] = useState(false);
  const [activeTab, setActiveTab] = useState(() => patientPageFromHash(window.location.hash) || "today");
  const [mealDialog, setMealDialog] = useState({ open: false, recipeId: null, initialMeal: null });
  const [customDialog, setCustomDialog] = useState(false);
  const [usdaDialog, setUsdaDialog] = useState(false);
  const [voiceDate, setVoiceDate] = useState(null);
  const voiceGuard = useRef(null);
  const voiceOpen = Boolean(voiceDate);
  const [removal, setRemoval] = useState(null);
  const [editingEntry, setEditingEntry] = useState(null);
  const [actionNotice, setActionNotice] = useState('');
  const [verifyingSession, setVerifyingSession] = useState(false);
  const [careOpen, setCareOpen] = useState(false);
  const [careInvites,setCareInvites]=useState(0);
  const [profileOpen, setProfileOpen] = useState(false);
  function resetWorkspace(session) {
    section.cancel();
    returnClickGuard.reset();
    setOnboardingBusy(false);
    setRemoval(null); setProfileOpen(false); setMealDialog({ open: false });
    setCustomDialog(false); setUsdaDialog(false); setImportOpen(false);
    setDetailView(null); setCareOpen(false); setDietitianDemoOpen(false);
    setFoodReviewOpen(false); setFoodReviewBarcode(''); closingWorkspace.current = false;
    setCareInvites(0); setVoiceDate(null); setEditingEntry(null); setActionNotice('');
    recipeReturn.current = null;
    recipeVisits.current.clear();
    returningRecipe.current = false;
    if (!session) {
      if (patientPageFromHash(window.location.hash) || window.location.hash === '#food-submissions') {
        window.history.replaceState(null, '', window.location.pathname + window.location.search + '#signin');
      }
      setActiveTab('today');
    }
  }
  function openWorkspaceForProfile(profile) {
    const requestedPage = patientPageFromHash(window.location.hash) || (captureCareInvitation() ? 'connection' : 'today');
    const page = defaultAccountPage(profile, requestedPage);
    setActiveTab(page);
    if (window.location.hash === '#food-submissions') setFoodReviewOpen(true);
    else if (page === 'rd') window.history.replaceState(null, '', window.location.pathname + window.location.search + '#rd/patients');
    else writePatientPage(page, window, true);
  }
  function defaultRole() {
    let rd = authPage === 'rd-signin' || (localPreview && previewKind === 'dietitian');
    try {
      rd ||= sessionStorage.getItem('renalsync-login-destination') === 'rd';
      sessionStorage.removeItem('renalsync-login-destination');
    } catch { /* Use the current sign-in page. */ }
    return rd ? 'dietitian' : undefined;
  }
  const { record, careSession, cloudReady, cloudLoadError, syncStatus, storageError, recovering, drafts, incoming, readIncoming,
    connectSession, persist, needsMonth, withDates, usualEntries, retryPending, canSignOut, sessionEpoch, epoch, isCurrent } = useJournalSync({
      onReset: resetWorkspace, onReady: openWorkspaceForProfile, onNotice: setActionNotice, defaultRole, editors,
      editorOpen: Boolean(profileOpen || voiceOpen || customDialog || usdaDialog || mealDialog.open || editingEntry ||
        importOpen || removal || onboardingBusy || verifyingSession || activeTab === 'recipe-detail'),
    });
  const { profile, entries, dayRecords, customRecipes, customRecipeDetails } = record;
  const pendingCloud = drafts[0];
  const patientReady = cloudReady && profile.accountRole !== 'dietitian' && !needsOnboarding(profile);
  const needsRecipes = ['today', 'recipes', 'recipe-detail'].includes(activeTab) || editingEntry || mealDialog.open
    || (activeTab === 'history' && entries.some(entry => entry.recipeId));
  const catalog = useRecipeLibrary(Boolean(patientReady && needsRecipes), customRecipes, customRecipeDetails);
  const { recipes, recipeDetails, recipesById } = catalog;
  const recipeReturn = useRef(null);
  useEffect(() => {
    if (activeTab !== 'recipe-detail' && recipeReturn.current?.tab !== activeTab) recipeReturn.current = null;
  }, [activeTab]);
  const source = recipeReturn.current?.accountId === careSession?.account?.id && recipeReturn.current?.tab === activeTab
    ? recipeReturn.current : null;
  useEffect(() => {
    if (!patientReady) return;
    const previous = document.title;
    const title = foodReviewOpen ? 'Food submissions' : {
      today: 'Today', recipes: 'Recipes', history: 'Food history', 'recipe-detail': 'Recipe details', connection: 'My dietitian',
    }[activeTab];
    if (title) document.title = title + ' · Nepholio';
    return () => { document.title = previous; };
  }, [patientReady, activeTab, foodReviewOpen]);
  const [detailView, setDetailView] = useState(null);
  const today = useLocalDay();

  async function logOut(client = careSession?.client) {
    if (!canSignOut() || fluidForm.current?.canLeave() === false) return false;
    let logoutEpoch;
    const result = await signOutAccount(client, () => {
      void connectSession(null);
      logoutEpoch = sessionEpoch.current;
      setLogoutNotice('You have been logged out.');
      setConnectionGeneration(value => value + 1);
      window.history.replaceState(null, '', window.location.pathname + '#signin');
      setAuthPage('signin');
    });
    if (sessionEpoch.current === logoutEpoch && result.warning) setLogoutNotice(result.warning);
    return result;
  }
  const saveFluids = (date, fluids) => persist(profile, entries, updateFluids(dayRecords, date, fluids));

  const toggleComplete = async (date = today) => {
    try {
      const next = toggleDay(dayRecords, entries, date, profile);
      await persist(profile, entries, next);
    } catch (error) { setActionNotice(error.message); }
  };

  const addRecipes = async (items, recordedAt) => {
    const saved = await withDates(items.map(item => item.date || today), (base, save) =>
      save(base.profile, appendFoods(base.entries, items, catalog, today, recordedAt)));
    if (!saved) return false;
    setMealDialog({ open: false, recipeId: null, initialMeal: null });
    navigateTo('today', true);
    if (items.some(item => item.date && item.date !== today)) {
      setActionNotice('Saved to the selected date. Open History to review your meal.');
    }
    return true;
  };
  const addCustomFood = item => addRecipes([item]);

  const saveVoiceMeal = async batch => {
    const next = appendVoiceMeal(entries, batch, voiceDate);
    return next === entries || persist(profile, next);
  };

  const reviewMeal = (meal, status, conversation) => {
    const day = dayRecords[voiceDate];
    const review = { status, conversation, reviewedAt: new Date().toISOString() };
    const mealReviews = { ...day?.mealReviews, [meal]: review };
    return persist(profile, entries, { ...dayRecords, [voiceDate]: { ...day, mealReviews } });
  };

  const removeEntry = async (id, choice) => {
    const removed = entries.find(entry => entry.id === id);
    if (!removed) return;
    const drink = dayRecords[removed.date]?.fluids?.find(item => item.entryId === id);
    if (drink && !choice) { setRemoval({ id, drink }); return; }
    const next = entries.filter(entry => entry.id !== id);
    const nextDays = removeFoodWithDrink(dayRecords, removed, choice);
    const saved = await persist(profile, next, nextDays);
    setRemoval(null);
    if (!saved) return;
    setActionNotice(choice === 'keep' ? 'Food removed. Your drink is now listed separately.' :
      choice === 'remove' ? 'Food and linked drink removed.' : 'Food removed. The day needs a new completeness confirmation.');
  };

  const saveEditedEntry = async (updated) => {
    const previous = entries.find(entry => entry.id === updated.id);
    const saved = await withDates([updated.date], (base, save) => {
      const nextDays = moveLinkedFluids(base.dayRecords, previous, updated);
      const next = base.entries.map(entry => entry.id === updated.id ? updated : entry);
      return save(base.profile, next, nextDays);
    });
    if (!saved) return false;
    setEditingEntry(null);
    setActionNotice(`Food record saved for ${updated.date}. Check History for records on other dates.${(dayRecords[previous.date]?.fluids || []).some(record => record.entryId === previous.id) ? ' Linked fluid volume is unchanged; update it in Fluid intake if needed.' : ''}`);
    return true;
  };

  const saveProfile = nextProfile => persist(profileForStorage(nextProfile), entries);

  const openRecipeDetails = (recipeOrEntry, returnTab = "today", returnState = {}) => {
    const recipeId = recipeOrEntry.recipeId || recipeOrEntry.id;
    if (!recipeId) return;
    if (!editors.canLeave()) return;
    section.cancel();
    const detail = {
      recipeId,
      entryId: recipeOrEntry.recipeId ? recipeOrEntry.id : null,
      servings: recipeOrEntry.servings || 1,
      returnTab,
    };
    // History carries only an opaque key. Searches, portions and private
    // recipe IDs are kept in memory for this account and cleared on reset.
    const visit = crypto.randomUUID();
    const visits = recipeVisits.current;
    if (visits.size >= 30) visits.delete(visits.keys().next().value);
    const origin = { ...returnState, tab: returnTab, recipeId, entryId: detail.entryId,
      date: recipeOrEntry.date, scrollY: window.scrollY, accountId: careSession?.account?.id };
    visits.set(visit, { detail, origin });
    recipeReturn.current = origin;
    window.history.replaceState({ ...window.history.state, recipeOrigin: visit }, '');
    window.history.pushState({ recipeView: visit }, '');
    setDetailView(detail);
    setActiveTab("recipe-detail");
  };

  const openMealDialog = (recipeId = null, initialMeal = null) => {
    setMealDialog({ open: true, recipeId, initialMeal });
  };

  const reorderMealEntry = async ({ entryId, targetMeal, targetEntryId = null, targetIndex = null }) => {
    const next = reorderMealEntries(entries, today, { entryId, targetMeal, targetEntryId, targetIndex });
    if (next === entries) return;
    if (!await persist(profile, next)) return false;
  };

  const openWorkspace = page => {
    if (page === 'food-submissions') return section.open(FoodReviewWorkspace, () => enterWorkspace(page));
    return enterWorkspace(page);
  };
  const enterWorkspace = (page) => {
    if (fluidForm.current?.canLeave() === false || (importOpen && !editors.canLeave())) return false;
    section.cancel();
    returnClickGuard.reset();
    closingWorkspace.current = false;
    openWorkspacePage(page, careSession?.account?.id);
    setProfileOpen(false); setVoiceDate(null); setCareOpen(false); setImportOpen(false);
    setFoodReviewOpen(page === 'food-submissions');
    if (page !== 'food-submissions') setActiveTab(page);
    window.scrollTo(0, 0);
  };
  const returnPage = workspaceReturnPage(careSession?.account?.id, profile.accountRole === 'dietitian');
  const returnLabel = `Back to ${{ today: 'Today', recipes: 'Recipes', history: 'History', connection: 'My dietitian', rd: 'dietitian workspace' }[returnPage]}`;
  const closeWorkspace = (event) => {
    if (closingWorkspace.current) return;
    if (!hasWorkspaceReturn(careSession?.account?.id) && !editors.canLeave()) return;
    returnClickGuard.arm(event);
    closingWorkspace.current = true;
    if (hasWorkspaceReturn(careSession?.account?.id)) window.history.back();
    else {
      if (returnPage === 'rd') window.history.replaceState(null, '', window.location.pathname + window.location.search + '#rd/patients');
      else writePatientPage(returnPage, window, true);
      setFoodReviewOpen(false); setCareOpen(false); setActiveTab(returnPage);
      closingWorkspace.current = false;
      window.scrollTo(0, 0);
    }
  };
  const openProfile = () => section.open(ProfileDrawer, () => setProfileOpen(true));
  const navigateTo = (requested, afterSave = false) => {
    if (!afterSave && !foodReviewOpen && activeTab === 'recipe-detail' && requested === detailView?.returnTab
        && recipeVisits.current.has(window.history.state?.recipeView)) {
      if (returningRecipe.current) return;
      returningRecipe.current = true;
      window.history.back();
      return;
    }
    const view = { today: TodayView, history: HistoryView, recipes: RecipeLibrary }[requested];
    if (view && requested !== activeTab) return section.open(view, () => enterTab(requested, afterSave));
    enterTab(requested, afterSave);
  };
  const enterTab = (requested, afterSave) => {
    section.cancel();
    returnClickGuard.reset();
    if (requested === 'connection' && profile.accountRole !== 'dietitian') return openWorkspace('connection');
    const tab = defaultAccountPage(profile, requested);
    if (!afterSave && (tab !== activeTab || importOpen || editingEntry || voiceOpen) && !editors.canLeave()) return false;
    if (activeTab === 'recipe-detail' && tab === detailView?.returnTab) window.history.replaceState(null, '');
    if (tab === 'rd') window.history.pushState(null, '', window.location.pathname + window.location.search + '#rd/patients');
    else writePatientPage(tab);
    setActiveTab(tab); setFoodReviewOpen(false); closingWorkspace.current = false;
    if (tab !== activeTab) setVoiceDate(null);
    setCareOpen(false); setImportOpen(false); setEditingEntry(null);
    window.scrollTo(0, 0);
    if (tab !== "recipe-detail") setDetailView(null);
  };

  const route = [careSession?.account?.id, activeTab, foodReviewOpen, authPage].join('/');
  usePageReturn(route, () => {
    returningRecipe.current = false;
    if (editors.canLeave()) return true;
    closingWorkspace.current = false;
    returnClickGuard.reset();
    return false;
  }, () => {
    section.cancel();
    closingWorkspace.current = false;
    const isFoodReview = window.location.hash === '#food-submissions';
    setFoodReviewOpen(Boolean(careSession && isFoodReview));
    setProfileOpen(false); setCustomDialog(false); setMealDialog({ open: false }); setDietitianDemoOpen(false);
    setUsdaDialog(false); setRemoval(null);
    const page = window.location.hash.startsWith('#care-invite/') && captureCareInvitation()
      ? 'connection' : patientPageFromHash(window.location.hash);
    const target = defaultAccountPage(profile, page);
    const { recipeView, recipeOrigin } = window.history.state || {};
    const visit = recipeVisits.current.get(recipeView || recipeOrigin);
    const validVisit = !isFoodReview && visit?.detail.returnTab === target;
    const detail = validVisit && recipeView ? visit.detail : null;
    recipeReturn.current = validVisit ? visit.origin : null;
    setActiveTab(detail ? 'recipe-detail' : target);
    if (careSession && !isFoodReview && target !== 'rd') writePatientPage(target, window, true);
    setDetailView(detail); setVoiceDate(null); setCareOpen(false); setImportOpen(false); setEditingEntry(null);
    window.scrollTo({ top: validVisit && !detail ? visit.origin.scrollY : 0, behavior: 'instant' });
  });
  useEffect(() => { if (activeTab !== 'today') setVoiceDate(null); }, [activeTab]);

  const isTabActive = (tab) => activeTab === tab
    || (activeTab === "recipe-detail" && detailView?.returnTab === tab);

  const onboarding = careSession && cloudReady && needsOnboarding(profile);
  async function saveOnboarding(nextProfile) {
    if(!isCurrent())return false;
    nextProfile = profileForStorage(nextProfile);
    setOnboardingBusy(true);
    try {
      if (!await persist(nextProfile, entries)) return false;
      if (!needsOnboarding(nextProfile)) {
        const page = defaultAccountPage(nextProfile, captureCareInvitation() ? 'connection' : 'today');
        setActiveTab(page); setFoodReviewOpen(false);
        if (page === 'rd') window.history.replaceState(null, '', window.location.pathname + window.location.search + '#rd/patients');
        else writePatientPage(page, window, true);
      }
      return true;
    } finally { if(isCurrent())setOnboardingBusy(false); }
  }
  return (
    <EditorContext value={editors}>
    {localPreview && <div className="local-preview-bar"><span><strong>Local preview</strong> · sample data on this device</span><nav aria-label="Preview controls"><a href="/?preview=local">Patient</a><a href="/?preview=local&as=dietitian">Dietitian</a><a href="/?preview=local&as=dietitian&demo=1">RD demo</a><button onClick={() => { const id = previewKind === 'dietitian' ? '10000000-0000-4000-8000-000000000002' : '10000000-0000-4000-8000-000000000001'; localStorage.removeItem('nepholio-local-preview-v1:' + id); window.location.reload(); }}>Restart this preview</button></nav></div>}
    {verifyingSession && <main role="status" className="cloud-record-loading">Checking your account…</main>}
    <div inert={verifyingSession} style={verifyingSession ? { display: 'none' } : undefined} onClickCapture={returnClickGuard.capture} className={onboarding ? 'onboarding-root' : careSession ? !cloudReady ? 'cloud-loading-shell' : activeTab === "rd" ? "rd-shell" : "app-shell" : "auth-shell"}>
      <Suspense fallback={<p role="status">Opening your workspace…</p>}>
      <Fragment key={'notices:' + (careSession?.account?.id || 'signed-out')}>
      {!careSession && !localPreview && <AuthLanding googleAvailable={googleAvailable} page={authPage} onNavigate={navigateAuth} />}
      {logoutNotice && <div className="revision-notice" role="status">{logoutNotice}<button type="button" onClick={()=>setLogoutNotice('')}>Dismiss</button></div>}
      {careSession && cloudReady && !onboarding && profile.accountRole === 'dietitian' && !foodReviewOpen && <FoodReviewNotice key={careSession.account.id} client={careSession.client} onOpen={()=>openWorkspace('food-submissions')} />}
      {foodReviewOpen && careSession && cloudReady && !onboarding && <FoodReviewWorkspace key={careSession.account.id} backLabel={returnLabel} initialBarcode={foodReviewBarcode} client={careSession.client} onBack={closeWorkspace} onAddFood={patientReady ? addCustomFood : undefined} /> }
      {dietitianDemoOpen && careSession && <><div className="workspace-return"><button type="button" onClick={()=>setDietitianDemoOpen(false)}>Back to my food journal</button><span>Dietitian demo · fictional patients only</span></div><RDAccessGate account={careSession.account} displayName="Demo dietitian" onSignOut={()=>logOut()} /></>}
      </Fragment>
      </Suspense>
      {!localPreview && <div hidden={foodReviewOpen || onboarding || (careSession && !cloudReady) || (careSession ? activeTab!=='connection' && !careOpen && activeTab!=='rd' : ['home','how-it-works'].includes(authPage))}><CareConnection activePage={activeTab === 'connection' || careOpen} onVerifying={setVerifyingSession} onBack={closeWorkspace} backLabel={returnLabel} initialNotice={emailNotice} key={connectionGeneration} onSignOut={logOut} onInvitationCount={setCareInvites} onGoogleAvailability={setGoogleAvailable} requestedMode={authPage} onAuthModeChange={navigateAuth} mode={cloudReady && profile.accountRole==='dietitian' && !onboarding ? 'rd' : 'patient'} onSessionChange={connectSession} onSync={()=>connectSession(careSession, true)} syncStatus={syncStatus} /></div>}
      <Suspense fallback={<p role="status">Opening your workspace…</p>}>
      {/* Reset open editors when a recovered snapshot replaces the current log. */}
      <Fragment key={epoch ?? 'signed-out'}>
      {careSession && cloudReady && !customDialog && !profileOpen && section.message}
      {careSession && !cloudReady && <main className="cloud-record-loading" aria-busy={!cloudLoadError}>
        <Logo />
        {cloudLoadError ? <div className="cloud-record-error" role="alert"><h1>We couldn’t open your record.</h1><p>{cloudLoadError}</p><button className="primary-button" type="button" onClick={()=>connectSession(careSession, true)}>Retry connection</button></div> : <div className="cloud-record-progress" role="status" aria-label="Loading your workspace"><span className="cloud-record-spinner" aria-hidden="true" /><p>Opening your workspace…</p></div>}
      </main>}
      {careSession && cloudReady && incoming && !editingEntry && <p role="status" className="action-notice journal-changed">
        {incoming.failed ? 'Another tab saved changes. Reconnect to review them.' : 'Another tab saved changes. Your open draft is still here. Close it before loading the saved changes.'}
        <button type="button" onClick={readIncoming}>Check saved changes</button>
      </p>}
      {careSession && cloudReady && pendingCloud && <UnsyncedDraft localPreview={localPreview} drafts={drafts} error={storageError} recovering={recovering} onRetry={retryPending} />}
      {onboarding && <Onboarding profile={profile} onDraft={saveOnboarding} onComplete={saveOnboarding} busy={onboardingBusy} error={storageError} />}
      {localPreview && careSession && cloudReady && !onboarding && profile.accountRole === 'dietitian' && !foodReviewOpen && (
        careSession.demo
          ? <RDAccessGate displayName="Stacy" account={careSession.account} onSignOut={() => logOut()} />
          : <ReviewedRDAccessGate client={careSession.client} account={careSession.account} onSignOut={() => logOut()} />
      )}
      {patientReady && !foodReviewOpen && !dietitianDemoOpen && <>
      <header className="topbar">
        <button className="logo-button" type="button" onClick={() => navigateTo("today")}><Logo /></button>
        <nav aria-label="Primary navigation">
          <button aria-current={isTabActive("today") ? "page" : undefined} className={isTabActive("today") ? "active" : ""} type="button" onClick={() => navigateTo("today")}><CalendarDays /> Today</button>
          <button aria-current={isTabActive("recipes") ? "page" : undefined} className={isTabActive("recipes") ? "active" : ""} type="button" onClick={() => navigateTo("recipes")}><BookOpen /> Recipes</button>
          <button aria-current={isTabActive("history") ? "page" : undefined} className={isTabActive("history") ? "active" : ""} type="button" onClick={() => navigateTo("history")}><History /> History</button>
          <button type="button" onClick={openProfile}><Settings2 /> Profile</button>
        </nav>
        <FoodReviewNotice key={careSession.account.id} client={careSession.client} onOpen={()=>{setFoodReviewBarcode('');openWorkspace('food-submissions');}} />
        <div className="sidebar-profile"><button className="avatar-button" type="button" onClick={openProfile} aria-label="Open profile">{profile.name?.slice(0, 1).toUpperCase() || "P"}</button><div><strong>{profile.name || "Your profile"}</strong><span>Your nutrition profile</span></div></div>
      </header>

      {needsRecipes && !catalog.loaded && (catalog.failed || activeTab === 'recipes' || activeTab === 'recipe-detail' || mealDialog.open) &&
        <section className="catalog-message" role="status">
          {catalog.failed ? <>
            <strong>The cookbook is temporarily unavailable.</strong>
            <p>You can still view your journal and record foods and drinks. Older recipes may have incomplete nutrition until the cookbook loads.</p>
            <button type="button" className="secondary-button" onClick={catalog.retry}>Retry loading the cookbook</button>
          </> : 'Loading the cookbook…'}
        </section>}
      {storageError && !pendingCloud && !mealDialog.open && !customDialog && !profileOpen && <p className="storage-alert" role="alert">{storageError}</p>}
      {careInvites>0&&activeTab!=='connection'&&!careOpen&&<div className="care-invite-banner"><strong>{careInvites} care invitation{careInvites===1?'':'s'}</strong><span>Review who would like to connect with you.</span><button onClick={()=>{openWorkspace('connection');}}>Review invitation</button></div>}
      {actionNotice && <p className="action-notice" role="status">{actionNotice}<button onClick={() => setActionNotice('')} aria-label="Dismiss message">Dismiss</button></p>}
      {importOpen && <RecipeImport localPreview={localPreview} separateLibrary={careSession?.client.separateLibrary} onClose={()=>setImportOpen(false)} onImport={async({recipe,details})=>{const nextRecipes=[...customRecipes,recipe],nextDetails={...customRecipeDetails,[recipe.id]:details};if(!await persist(profile,entries,dayRecords,{customRecipes:nextRecipes,customRecipeDetails:nextDetails}))return false;navigateTo('recipes', true);return true;}} />}

      {activeTab === "today" && voiceOpen && <VoiceLogDrawer previousDate={voiceDate !== today ? voiceDate : null}
        onClose={() => { if (voiceGuard.current?.canClose() !== false) setVoiceDate(null); }}>
        <VoiceAssistant closeGuard={voiceGuard} usualEntries={usualEntries} fullScreen autoStart profile={profile}
          recipeDetails={recipeDetails} onSaveMeal={saveVoiceMeal} logOnly key={careSession?.account?.id || 'local'}
          entries={entries} date={voiceDate} mealReviews={dayRecords[voiceDate]?.mealReviews || {}} onReviewMeal={reviewMeal}
          onSignIn={() => openWorkspace('connection')} accessToken={careSession?.accessToken} recipes={recipes}
          recipe={detailView ? recipesById[detailView.recipeId] : null} details={detailView ? recipeDetails[detailView.recipeId] : null}
          onAddFood={payload => addRecipes([{ ...payload, date: voiceDate }])} />
      </VoiceLogDrawer>}
      {activeTab === "today" && <TodayView
        fluidForm={fluidForm}
        recipeImages={catalog.images}
        cookbookReady={catalog.loaded}
        profile={profile}
        recipes={recipes}
        recipeDetails={recipeDetails}
        today={today}
        onSaveFluids={saveFluids}
        onHistory={() => navigateTo("history")}
        allEntries={entries}
        dayRecords={dayRecords}
        recipesById={recipesById}
        onToggleComplete={toggleComplete}
        onOpenMeal={openMealDialog}
        onOpenCustom={() => setCustomDialog(true)}
        onOpenProfile={openProfile}
        returnState={source}
        onOpenRecipe={(entry, origin) => openRecipeDetails(entry, "today", origin)}
        onEdit={setEditingEntry}
        onVoice={() => setVoiceDate(today)}
        onUsda={() => setUsdaDialog(true)}
        onRemove={removeEntry}
        onReorder={reorderMealEntry}
      />}
      {activeTab === "recipes" && catalog.loaded && <RecipeLibrary onLoadBack={() => navigateTo('today')} key={careSession?.account?.id || "local"} accessToken={careSession?.accessToken} onImport={() => setImportOpen(true)} recipes={recipes} details={recipeDetails} onChoose={(recipe) => openMealDialog(recipe.id)} returnState={source}
        onOpenRecipe={(recipe, options) => openRecipeDetails(recipe, "recipes", options)} />}
      {localPreview && activeTab === 'connection' && <main className="preview-account"><h1>My dietitian</h1><p>This local preview saves only on this device. No account is connected and no invitations are sent.</p><button type="button" className="secondary-button" onClick={closeWorkspace}>{returnLabel}</button></main>}
      {activeTab === "history" && <HistoryView fluidForm={fluidForm} returnState={source}
        onOpenRecipe={entry => openRecipeDetails(entry, 'history')} onLoadBack={() => navigateTo('today')} needsMonth={needsMonth} loadMonth={date => withDates([date], () => true)} onToggleComplete={toggleComplete} onSaveFluids={saveFluids} onEdit={setEditingEntry} entries={entries} recipesById={recipesById} profile={profile} dayRecords={dayRecords} />}

      {activeTab === "recipe-detail" && detailView && catalog.loaded && (
        <Suspense fallback={<p role="status">Loading recipe…</p>}>
        <RecipeDetailView
          recipe={recipesById[detailView.recipeId]}
          details={recipeDetails[detailView.recipeId]}
          servings={detailView.servings}
          entry={entries.find(entry => entry.id === detailView.entryId)}
          saveError={storageError}
          onRecord={async (item, recordedAt) => {
            if (!detailView.entryId) return addRecipes([item], recordedAt);
            const entry = entries.find(entry => entry.id === detailView.entryId);
            if (!entry) throw Error('This food record is no longer available.');
            const updated = { ...entry, ...item, source: 'custom', timeSource: 'user-recorded', editedAt: recordedAt };
            if (!await saveEditedEntry(updated)) return false;
            navigateTo('today', true);
            return true;
          }}
          backLabel={detailReturnLabels[detailView.returnTab] || detailReturnLabels.today}
          onBack={() => navigateTo(detailView.returnTab || "today")}
        />
        </Suspense>
      )}

      <footer className="medical-footer"><Info size={20} strokeWidth={1.8} /><div><p>Other nutrient consideration (Ca, Phos, K) should be made individually based on medical conditions. Targets should be reviewed with your kidney care team. This app does not diagnose kidney disease. Clinical notes are informational and are not used as target-setting rules.</p><p>Some recipes may not yet have permission from their original publishers for use on this website.</p></div></footer>

      <Suspense fallback={<p role="status">Loading food editor…</p>}>
      {removal && <RemoveLinkedDrinkDialog drink={removal.drink} onClose={() => setRemoval(null)} onChoose={choice => removeEntry(removal.id, choice)} />}
      {editingEntry && <EditFoodModal incoming={incoming} onCheck={readIncoming} key={editingEntry.id} recipeDetails={recipeDetails} entry={editingEntry} recipesById={recipesById} onSave={saveEditedEntry} onClose={() => setEditingEntry(null)} />}
      {mealDialog.open && catalog.loaded && <AddMealModal recipeDetails={recipeDetails} recipes={recipes} initialRecipeId={mealDialog.recipeId} initialMeal={mealDialog.initialMeal} saveError={storageError} onClose={() => setMealDialog({ open: false, recipeId: null, initialMeal: null })} onAdd={addRecipes} />}
      </Suspense>
      {customDialog && <CustomFoodModal client={careSession?.client} navigation={section.message}
        onOpenLibrary={draft => section.open(FoodReviewWorkspace, () => {
          if (enterWorkspace('food-submissions') === false) return false;
          setFoodReviewBarcode(draft?.barcode || '');
          setCustomDialog(false);
        })} open={customDialog} saveError={storageError} onClose={() => { section.cancel(); setCustomDialog(false); }} onAdd={addCustomFood} />}
      {usdaDialog && <UsdaFoodModal open={usdaDialog} onClose={() => setUsdaDialog(false)} onAdd={addCustomFood} />}
      {profileOpen && <ProfileDrawer navigation={section.message} onOpenFoodReview={() => {
        setFoodReviewBarcode('');
        return openWorkspace('food-submissions');
      }} onSignOut={() => logOut()} onOpenDietitian={()=>{setProfileOpen(false);setDietitianDemoOpen(true);}} onOpenAccount={() => {setProfileOpen(false);navigateTo("connection");}} open={profileOpen} profile={profile} saveError={storageError} onClose={() => { section.cancel(); setProfileOpen(false); }} onSave={saveProfile} />}
      </>}
      </Fragment>
      </Suspense>
    </div>
    </EditorContext>
  );
}
