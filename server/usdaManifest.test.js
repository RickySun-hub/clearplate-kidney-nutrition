import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';

const read = file => JSON.parse(readFileSync(new URL('../' + file, import.meta.url), 'utf8'));
const group = foods => {
  const counts = {};
  for (const {dataType} of foods) counts[dataType] = (counts[dataType] || 0) + 1;
  return counts;
};

test('search catalog and recipe audit declare the exact datasets used by each', () => {
  const manifest = read('public/data/usda-manifest.json');
  const catalog = read('server/data/usdaCatalog.json');
  const selected = Object.values(read('src/data/usdaFoods.json'));
  assert.deepEqual(manifest.catalog.sources, catalog.sources);
  assert.deepEqual(manifest.catalog.archives, catalog.archives);
  assert.deepEqual(manifest.catalog.counts, group(catalog.foods));
  assert.equal(manifest.catalog.foodCount, catalog.foods.length);
  assert.deepEqual(manifest.selectedFoodCounts, group(selected));
  assert.deepEqual(manifest.sources, catalog.sources.filter(source => group(selected)[source.dataType]));
  assert.equal(manifest.archives.length, manifest.sources.length);
  for (const archive of manifest.archives) {
    assert.match(archive.sha256, /^[a-f0-9]{64}$/);
    assert.deepEqual(archive, catalog.archives.find(row => row.file === archive.file));
  }
});

test('the checked-in catalog reproduces all six published and application datasets offline', () => {
  const output = execFileSync(process.execPath, ['scripts/build-recipe-audit.mjs', '--check'], {
    cwd: new URL('..', import.meta.url), encoding: 'utf8',
  });
  assert.match(output, /Verified 6 files/);
});
