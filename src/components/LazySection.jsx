import { Component, lazy, Suspense, useRef, useState } from 'react';
import './lazy-section.css';

function SectionError({ name, retry, back }) {
  return <section className="section-error" role="alert">
    <strong>Couldn’t open {name}.</strong>
    <p>Check your connection and try again. Save any open drafts before refreshing the page.</p>
    <div>
      <button type="button" className="primary-button" autoFocus onClick={retry}>Try again</button>
      {back && <button type="button" className="secondary-button" onClick={back}>Go back</button>}
    </div>
  </section>;
}

// A rejection is cached by React.lazy. Keep the successful module, but
// create a new lazy component on retry. Never reload the document on error.
export function lazySection(name, load) {
  let request, resolved;
  function preload() {
    request ??= load().then(module => {
      resolved = module.default;
      return module;
    }).catch(error => {
      request = undefined;
      throw error;
    });
    return request;
  }

  return class LazySection extends Component {
    static preload = preload;
    static sectionName = name;
    state = { failed: false, View: resolved || lazy(preload) };
    static getDerivedStateFromError() { return { failed: true }; }
    render() {
      const { onLoadBack, ...props } = this.props;
      const { View, failed } = this.state;
      if (failed) return <SectionError name={name} back={onLoadBack || props.onClose || props.onBack}
        retry={() => this.setState({ failed: false, View: resolved || lazy(preload) })} />;
      return <Suspense fallback={<p className="section-loading" role="status">Opening {name}…</p>}>
        <View {...props} />
      </Suspense>;
    }
  };
}

// Load before changing the route so a failed request leaves the current
// editor, keyboard position and journal mounted. Only the last intent wins.
export function useSectionNavigation() {
  const ticket = useRef(0);
  const [attempt, setAttempt] = useState(null);
  function cancel() {
    ticket.current++;
    setAttempt(null);
  }
  async function open(section, enter) {
    const id = ++ticket.current;
    const name = section.sectionName;
    setAttempt({ name });
    try { await section.preload(); }
    catch {
      if (id === ticket.current) setAttempt({ name, retry: () => open(section, enter) });
      return false;
    }
    if (id !== ticket.current) return false;
    setAttempt(null);
    return enter() !== false;
  }
  const message = attempt && (attempt.retry
    ? <SectionError name={attempt.name} retry={attempt.retry} back={cancel} />
    : <p className="section-loading" role="status">Opening {attempt.name}…</p>);
  return { open, cancel, message };
}
