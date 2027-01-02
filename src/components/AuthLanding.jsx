import GoogleMark from './GoogleMark';
import HowItWorks from './HowItWorks';
import JournalHome from './JournalHome';
import Logo from './LandingLogo';
import './auth-landing.css';

export default function AuthLanding({ page, onNavigate, googleAvailable }) {
  const publicPage = page === 'home' || page === 'how-it-works';
  function pageLink(event, destination) {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    onNavigate(destination);
  }
  function link(destination, label, className) {
    const current = page === destination;
    return <a href={destination === 'home' ? window.location.pathname : '#' + destination}
      aria-current={current ? 'page' : undefined} className={className || (current ? 'current' : undefined)}
      onClick={event => pageLink(event, destination)}>{label}</a>;
  }
  if (page === 'home') {
    return <JournalHome link={link} google={googleAvailable &&
      <button type="button" className="journal-google" onClick={() => onNavigate('google')}><GoogleMark />Sign up with Google</button>} />;
  }
  return <>
    <header className="public-header"><div className="public-nav">
      {link('home', <Logo />, 'public-brand')}
      <nav aria-label="Public navigation">{link('home', 'Home')}{link('how-it-works', 'How it works')}</nav>
      <div className="public-account">{link('signin', 'Sign in')}{link('signup', 'Get started', 'public-primary')}</div>
    </div></header>
    {page === 'how-it-works' ? <HowItWorks onNavigate={onNavigate} /> : <div className="public-auth-heading"><h1>{page === 'care-invite' ? 'Review your care invitation' : page === 'rd-signin' ? 'Dietitian sign in' : page === 'signup' ? 'Create your account' : 'Sign in to Nepholio'}</h1><p>{page === 'care-invite' ? 'Sign in with the exact email that received the invitation. Nothing is shared until you accept.' : page === 'rd-signin' ? 'Apply for access or review records shared by your patients after approval.' : 'Keep your food log, recipes, and nutrition history together.'}</p></div>}
    {publicPage && <footer className="public-footer"><span>Nepholio</span>{link('rd-signin', 'For dietitians →')}</footer>}
  </>;
}
