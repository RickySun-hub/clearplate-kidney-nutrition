import { useRef, useState } from 'react';
import Logo from './LandingLogo';
import './journal-home.css';

const dishes = [
  ['baked-salmon', 'Baked salmon'],
  ['roasted-vegetables', 'Roasted vegetables'],
  ['apple-muffin', 'Apple muffin'],
];

function servings(n) {
  return n + (n === 1 ? ' serving' : ' servings');
}

export default function JournalHome({ link, google }) {
  const [index, setIndex] = useState(0);
  const [size, setSize] = useState(1);
  const [entries, setEntries] = useState([]);
  const journal = useRef(null);
  const addButton = useRef(null);
  const serial = useRef(0);
  const [slug, name] = dishes[index];
  const image = '/recipes/' + slug + '.webp';

  function change(step) {
    setIndex(i => (i + step + dishes.length) % dishes.length);
    setSize(1);
  }
  function add() {
    const entry = { id: ++serial.current, name, size };
    setEntries(previous => [entry, ...previous]);
    requestAnimationFrame(() => journal.current?.querySelector('.records')?.scrollIntoView({block:'nearest'}));
  }
  function remove(id) {
    setEntries(previous => previous.filter(entry => entry.id !== id));
    addButton.current?.focus({ preventScroll: true });
  }
  return <div className="journal-home">
    <header>
      {link('home', <Logo />, 'home-mark')}
      <nav aria-label="Public navigation">
        {link('how-it-works', 'How it works')}
        {link('signin', 'Sign in')}
        {link('signup', 'Get started', 'account-link')}
      </nav>
    </header>
    <main>
      <section className="hero">
        <div className="intro">
          <span className="label">Food journal for ADPKD</span>
          <h1>What did you<br />eat today?</h1>
          <p>Find recipes that fit your preferences, record your portions and review your food log with your dietitian.</p>
          <div className="actions">
            <button type="button" className="btn" onClick={() => {
              journal.current.focus({preventScroll:true});
              journal.current.scrollIntoView({block:'start'});
            }}>Try a sample entry <span aria-hidden="true">↓</span></button>
            {link('signup', 'Create an account', 'link')}
          </div>
          {google}
        </div>
        <figure aria-label="Recipes from the library">
          <img className="dish" src={image} alt={name} fetchPriority="high" />
          <figcaption className="row">
            <div aria-live="polite"><span className="label">Recipe {String(index + 1).padStart(2,'0')} / 03</span><h3>{name}</h3></div>
            <div className="arrows">
              <button type="button" aria-label="Previous recipe" onClick={() => change(-1)}>←</button>
              <button type="button" aria-label="Next recipe" onClick={() => change(1)}>→</button>
            </div>
          </figcaption>
        </figure>
      </section>
      <section className="journal" ref={journal} tabIndex={-1} aria-label="Interactive example">
        <div>
          <span className="label">Interactive example</span>
          <h2>One meal at a time</h2>
          <p>Choose a recipe above, then adjust the serving size. Your sample log stays on this page and clears when you leave or refresh.</p>
        </div>
        <div>
          <div className="entry">
            <img src={image} alt="" />
            <div><small>Selected recipe</small><b>{name}</b></div>
            <div className="step">
              <button type="button" aria-label="Decrease servings" disabled={size <= 0.5} onClick={() => setSize(n => Math.max(0.5,n - 0.5))}>−</button>
              <output aria-label="Servings">{size}</output>
              <button type="button" aria-label="Increase servings" onClick={() => setSize(n => n + 0.5)}>+</button>
            </div>
          </div>
          <div className="row log">
            <span>{servings(size)}</span>
            <button type="button" ref={addButton} className="btn" onClick={add}>Add to sample log</button>
          </div>
          <div className="records" aria-live="polite">
            {entries.length > 0 && <h3>Sample log</h3>}
            {entries.map(entry => <div className="row" key={entry.id}>
              <span>{entry.name} · {servings(entry.size)}</span>
              <button type="button" aria-label={'Remove ' + entry.name + ' · ' + servings(entry.size)} onClick={() => remove(entry.id)}>Remove</button>
            </div>)}
          </div>
        </div>
      </section>
    </main>
    <footer><span>Nepholio</span>{link('how-it-works', 'How it works')}{link('rd-signin', 'For dietitians →')}</footer>
  </div>;
}
