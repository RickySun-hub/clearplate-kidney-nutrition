import test from 'node:test';
import assert from 'node:assert/strict';
import { visibleRefresh } from './visibleRefresh.js';

function fixture(t) {
  let now = 0, timer;
  t.mock.method(Date, 'now', () => now);
  const host = Object.assign(new EventTarget(), {
    document: Object.assign(new EventTarget(), { hidden: false }),
    clearTimeout() { timer = null; },
    setTimeout(run, delay) { timer = { run, at: now + delay }; },
  });
  function advance(ms) {
    now += ms;
    if (timer && now >= timer.at) {
      const { run } = timer;
      timer = null;
      void run();
    }
    return Promise.resolve();
  }
  function hidden(value) {
    host.document.hidden = value;
    host.document.dispatchEvent(new Event('visibilitychange'));
  }
  return { host, advance, hidden, send: type => host.dispatchEvent(new Event(type)) };
}

test('focus, visibility and reconnect coalesce without slowing the next 15-second check', async t => {
  const { host, advance, send, hidden } = fixture(t);
  const calls = [];
  const stop = visibleRefresh(() => calls.push(Date.now()), 15000, { host });
  await advance(14990);
  send('focus');
  await advance(10);
  send('online');
  hidden(false);
  await advance(14990);
  assert.deepEqual(calls, [0, 14990, 29990]);
  hidden(true);
  await advance(60000);
  send('focus');
  assert.equal(calls.length, 3);
  hidden(false);
  send('focus');
  assert.equal(calls.length, 4);
  stop();
  send('online');
  await advance(60000);
  assert.equal(calls.length, 4);
});

test('overlapping requests queue one refresh after a change and stop on unmount', async t => {
  const { host, advance, send } = fixture(t);
  let calls = 0, resume;
  const stop = visibleRefresh(() => {
    calls++;
    return new Promise(resolve => { resume = resolve; });
  }, 60000, { host, events: ['updated'] });
  await advance(60000);
  send('updated');
  send('updated');
  assert.equal(calls, 1);
  resume();
  await advance(1);
  assert.equal(calls, 2);
  send('updated');
  stop();
  resume();
  await advance(60000);
  send('updated');
  assert.equal(calls, 2);
});

test('an initially hidden or busy tab resumes when available', async t => {
  const { host, advance, hidden } = fixture(t);
  let calls = 0, busy = true;
  hidden(true);
  const stop = visibleRefresh(() => calls++, 15000, { host, blocked: () => busy });
  assert.equal(calls, 0);
  hidden(false);
  assert.equal(calls, 0);
  busy = false;
  await advance(15000);
  assert.equal(calls, 1);
  hidden(true);
  await advance(500);
  hidden(false);
  await advance(14500);
  assert.equal(calls, 2);
  stop();
});
