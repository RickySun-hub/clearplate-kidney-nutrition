import test from 'node:test';
import assert from 'node:assert/strict';
import { splitJournal, joinJournal, journalPatch, applyJournalPatch, jsonbBytes } from './journalStore.js';
import { createDraftQueue, resolveDraft } from './draftQueue.js';
import { appendIntent } from './pendingRecord.js';

const date = '2026-10-04';
const next = '2026-10-05';
const profile = { accountRole: 'patient' };
const empty = { profile, entries: [], dayRecords: {}, customRecipes: [], customRecipeDetails: {} };
const item = (id, day = date) => ({ id, date: day, source: 'custom', servings: 1, meal: 'Lunch', sortOrder: 0, customFood: { name: id } });
const drink = (id, amountMl) => ({ id, time: '12:15', amountMl, name: 'Water' });
const withDrink = (id, amount) => ({ ...empty, dayRecords: { [date]: { fluids: [drink(id, amount)], completedAt: null, signature: null } } });
function storage() {
  const data = new Map();
  return { get length() { return data.size; }, key: n => Array.from(data.keys())[n],
    getItem: k => data.get(k) ?? null, setItem: (k, v) => data.set(k, v), removeItem: k => data.delete(k) };
}

test('journal split preserves interleaved entry order, days without foods, missing days, and private library', () => {
  const source = { ...empty, entries: [item('1'), item('2', next), item('3')], dayRecords: { [next]: null, '2026-10-03': { fluids: [drink('a', 150)] } },
    customRecipes: [{ id: 'a', name: 'My private recipe' }], customRecipeDetails: { a: { steps: ['Private'] } } };
  const parts = splitJournal(source);
  assert.deepEqual(joinJournal(JSON.parse(JSON.stringify(parts))), source);
  const { library, ...shared } = parts;
  assert.equal(JSON.stringify(joinJournal(shared)).includes('Private'), false);
  assert.throws(() => joinJournal({ ...parts, order: [] }));
  assert.throws(() => joinJournal({ ...parts, days: {} }));
  const changed = { ...source, entries: [source.entries[1]], dayRecords: { [next]: null } };
  const patch = journalPatch(source, changed);
  assert.deepEqual(patch.days, { [date]: null, '2026-10-03': null });
  assert.deepEqual(applyJournalPatch(source, patch), changed);
});
test('journal changes omit unedited snapshots including library and permit day-only updates', () => {
  const base = { ...empty, entries: [item('one'), item('two', next)] };
  const changed = { ...base, entries: [base.entries[0], { ...base.entries[1], servings: 3 }] };
  const patch = journalPatch(structuredClone(base), changed);
  assert.deepEqual(Object.keys(patch), ['days']);
  assert.deepEqual(Object.keys(patch.days), [next]);
  assert.deepEqual(applyJournalPatch(base, patch), changed);
});
test('legacy size estimate counts PostgreSQL separators, decimal notation, escaped quotes and UTF-8', () => {
  const value = { a: ['茶', 1e-7, 1e+21, 'x"y', false, null], b: {} };
  const serialized = '{"a": ["茶", 0.0000001, 1000000000000000000000, "x\\"y", false, null], "b": {}}';
  assert.equal(jsonbBytes(JSON.stringify(value)), Buffer.byteLength(serialized));
});
test('two tabs can save independently and retry the first failed addition exactly once after reload', () => {
  const disk = storage();
  const a = createDraftQueue('A', disk), b = createDraftQueue('A', disk);
  const first = withDrink('first', 150), second = withDrink('second', 250);
  const enqueue = (tab, data) => tab.stage(empty, data, 'v1', appendIntent(empty.entries, empty.dayRecords, data));
  const one = enqueue(a, first), two = enqueue(b, second);
  assert.ok(one.durable && two.durable);
  assert.equal(a.list().length, 2);
  assert.equal(createDraftQueue('B', disk).list().length, 0);
  assert.equal(b.clear(two), true);
  const afterReload = createDraftQueue('A', disk);
  const [pending] = afterReload.list();
  const recovered = resolveDraft(pending, second, 'v2');
  assert.deepEqual(recovered.dayRecords[date].fluids.map(r => r.amountMl), [250, 150]);
  assert.equal(resolveDraft(pending, recovered, 'v3'), recovered);
  assert.equal(afterReload.clear(pending), true);
  assert.deepEqual(a.list(), []);
});
test('missing storage and quota produce memory-only receipts, never false durability', () => {
  for (const disk of [null, { ...storage(), setItem() { throw Error('Full'); } }, { ...storage(), setItem() {} }]) {
    const queue = createDraftQueue('A', disk);
    const draft = queue.stage(empty, withDrink('a', 200), 'v1');
    assert.equal(draft.durable, false);
    assert.equal(resolveDraft(draft, empty, 'v1').dayRecords[date].fluids[0].amountMl, 200);
    assert.equal(queue.clear(draft), true);
  }
});
test('read legacy single-key drafts, refuse to overwrite concurrent records and clear only exact matches', () => {
  const disk = storage(), key = 'renalsync-pending:A';
  disk.setItem(key, JSON.stringify({ version: 'v1', record: { ...empty, profile: { name: 'First' } } }));
  const queue = createDraftQueue('A', disk), [legacy] = queue.list();
  assert.equal(resolveDraft(legacy, empty, 'v1').profile.name, 'First');
  assert.equal(resolveDraft(legacy, empty, 'v2'), null);
  disk.setItem(key, JSON.stringify({ version: 'v1', record: empty }));
  assert.equal(queue.clear(legacy), false);
  assert.equal(queue.list().length, 1);
});
test('non-additive changes are never replayed over a newer version and unchanged history stays off disk', () => {
  const disk = storage();
  const queue = createDraftQueue('A', disk);
  const base = { ...empty, entries: [item('private yesterday', next)] };
  const update = { ...base, profile: { ...profile, name: 'New' } };
  const draft = queue.stage(base, update, 'v1');
  assert.equal(disk.getItem(draft.key).includes('private yesterday'), false);
  assert.deepEqual(resolveDraft(draft, base, 'v1'), update);
  assert.equal(resolveDraft(draft, base, 'v2'), null);
  assert.equal(resolveDraft(draft, update, 'v2'), update);
});

test('a 12-item voice confirmation stores the conversation once per day and restores independent snapshots', async () => {
  const { packJournalPatch, unpackJournalPatch } = await import('./journalStore.js');
  const conversation = [{ role:'user', content:'🍚 一碗米饭'.repeat(120), source:'voice', at:'2026-10-04T18:00:00Z' }];
  const entries = Array.from({length:12}, (_,i) => ({...item('voice-' + i), conversation:structuredClone(conversation)}));
  const value = {...empty, entries};
  const patch = journalPatch(empty, value);
  const packed = packJournalPatch(patch);
  assert.ok(JSON.stringify(packed).length < JSON.stringify(patch).length / 3);
  assert.equal(entries[0].conversation[0].content, conversation[0].content);
  const unpacked = unpackJournalPatch(JSON.parse(JSON.stringify(packed)));
  const result = applyJournalPatch(empty, unpacked);
  assert.deepEqual(result, value);
  assert.notEqual(result.entries[0].conversation, result.entries[1].conversation);
  const disk = storage(), queue = createDraftQueue('A',disk);
  const receipt = queue.stage(empty,value,'v1',appendIntent(empty.entries,empty.dayRecords,value));
  assert.ok(receipt.serialized.length < JSON.stringify(patch).length / 3);
  const [pending] = queue.list();
  assert.deepEqual(resolveDraft(pending,empty,'v1'), value);
  assert.deepEqual(resolveDraft(pending,value,'v2'), value);
  assert.equal(unpackJournalPatch(patch).days[date], patch.days[date]);
});
test('conversation references cannot overwrite a value, point outside a day or claim the same row twice', async () => {
  const { unpackJournalPatch } = await import('./journalStore.js');
  for (const indexes of [[0,0],[-1,1],[0,9],[0,1,2],[1,'0']]) {
    const doc = { entries: [item('a'), item('b'), {...item('c'),conversation:[]}], sharedConversations: [{indexes, turns:[]}] };
    assert.throws(() => unpackJournalPatch({days:{[date]:doc}}), /Incomplete journal/);
  }
});
