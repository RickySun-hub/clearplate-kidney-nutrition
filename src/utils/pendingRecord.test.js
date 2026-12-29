import test from 'node:test';
import assert from 'node:assert/strict';
import { appendIntent, rebaseFoodEdit, replayAdditions } from './pendingRecord.js';

const date = '2026-12-12';
const profile = { accountRole: 'patient' };
const food = id => ({ id, date, meal: 'Lunch', sortOrder: 0, source: 'custom', customFood: { name: id }, servings: 1 });
const drink = (id, amountMl) => ({ id, name: 'Water', time: '12:30', amountMl });
const empty = { profile, entries: [], dayRecords: {} };

test('retry adds only new food and never restores a deletion or overwrites a remote edit', () => {
  const original = [food('deleted'), food('edited')];
  const record = { ...empty, entries: [...original, food('new')] };
  const draft = { record, intent: appendIntent(original, empty.dayRecords, record) };
  const remote = { ...empty, entries: [{ ...food('edited'), servings: 2 }] };
  const merged = replayAdditions(draft, remote);
  assert.deepEqual(merged.entries, [remote.entries[0], { ...food('new'), sortOrder: 1 }]);
  assert.equal(replayAdditions(draft, merged), merged);
  assert.equal(replayAdditions(draft, { ...empty, entries: [{ ...food('new'), servings: 5 }] }), null);
  assert.equal(appendIntent(original, empty.dayRecords, remote), undefined);
  assert.equal(replayAdditions({ record }, remote), null);
});

test('separate drinks survive a reload and repeated retry, reopening confirmation just once', () => {
  const record = { ...empty, dayRecords: { [date]: { fluids: [drink('local', 500)] } } };
  const draft = JSON.parse(JSON.stringify({ record, intent: appendIntent(empty.entries, empty.dayRecords, record) }));
  const day = { profile, fluids: [drink('cloud', 250)], completedAt: date, signature: 'prior' };
  const remote = { ...empty, dayRecords: { [date]: day } };
  const merged = replayAdditions(draft, remote);
  assert.deepEqual(merged.dayRecords[date], { profile, fluids: [drink('cloud', 250), drink('local', 500)], completedAt: null, signature: null });
  assert.equal(replayAdditions(draft, merged), merged);
  assert.equal(replayAdditions(draft, { ...remote, profile: { accountRole: 'dietitian' } }), null);
  assert.equal(replayAdditions(draft, { ...empty, dayRecords: { [date]: { fluids: [drink('local', 150)] } } }), null);
});

test('edits, removals and linked drinks require manual conflict resolution', () => {
  const days = { [date]: { fluids: [drink('d', 100)] } };
  for (const fluids of [[], [drink('d', 150)], [...days[date].fluids, { ...drink('linked', 200), entryId: 'meal' }]]) {
    assert.equal(appendIntent(empty.entries, days, { ...empty, dayRecords: { [date]: { fluids } } }), undefined);
  }
});

test('merge only an unchanged existing food with unrelated updates on a newer revision', () => {
  const base = { profile, entries: [food('a'), food('b')], dayRecords: {} };
  const next = structuredClone(base);
  next.entries[1].servings = 1.5;
  const latest = structuredClone(base);
  latest.entries[0].servings = 2;
  latest.dayRecords[date] = { fluids: [{ id: 'drink', amountMl: 150 }] };
  const combined = rebaseFoodEdit(base, next, latest);
  assert.deepEqual(combined.entries.map(entry => entry.servings), [2, 1.5]);
  assert.equal(combined.dayRecords, latest.dayRecords);
  assert.equal(rebaseFoodEdit(base, next, combined), combined);
  for (const mutate of [
    row => { row.entries[1].servings = 3; },
    row => { row.entries.splice(1); },
    row => { row.entries.push(food('b')); },
    row => { row.profile.accountRole = 'dietitian'; },
    row => { row.dayRecords[date].fluids[0].entryId = 'b'; },
    row => { row.customRecipes = [{ id: 'other' }]; },
  ]) {
    const changed = structuredClone(latest);
    mutate(changed);
    assert.equal(rebaseFoodEdit(base, next, changed), null);
  }
  assert.equal(rebaseFoodEdit(base, { ...next, entries: next.entries.toReversed() }, latest), null);
  next.entries[1].date = '2026-12-11';
  assert.equal(rebaseFoodEdit(base, next, latest), null);
});
