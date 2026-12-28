import test from 'node:test';
import assert from 'node:assert/strict';
import { appendIntent, replayAdditions } from './pendingRecord.js';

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
