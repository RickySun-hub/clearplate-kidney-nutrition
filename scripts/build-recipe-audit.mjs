import fs from 'node:fs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { fileURLToPath } from 'node:url';
import { calculateRecipeAudit, auditNutrients } from '../src/utils/recipeAudit.js';
import { resolveIngredientWeight } from '../src/utils/usdaPortions.js';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => JSON.parse(fs.readFileSync(path.join(root, p), 'utf8').replace(/^\uFEFF/, ''));
const mode = process.argv[2] || '--check';
if (!['--check', '--write', '--write-manifest'].includes(mode)) throw Error('Use --check, --write or --write-manifest.');
const generated = new Map();
const write = (name, value) => generated.set(name, value);
// The server catalog is the release input. An older raw import only contains
// SR Legacy and Foundation and cannot replace the search catalog on its own.
const catalog = read('server/data/usdaCatalog.json');
const foods = Object.fromEntries(catalog.foods.map((f) => [f.fdcId, f]));
const matches = read('src/data/usdaIngredientMatches.json');
const recipes = read('src/data/recipes.json');
const details = read('src/data/recipeDetails.json');
const audits = {}, selectedFoods = {}, ingredientRows = [], comparisons = [];
for (const recipe of recipes) {
  const detail = details[recipe.id];
  const ingredients = (detail?.ingredients || []).map((original) => {
    const match = matches[original];
    const food = foods[match?.fdcId];
    const weight = resolveIngredientWeight(original, food, match);
    if (food) selectedFoods[food.fdcId] = food;
    const item = { ...weight, fdcId: food?.fdcId ?? null, foodDescription: food?.description ?? null, sourceUrl: food?.sourceUrl ?? null, dataType: food?.dataType ?? null, release: food?.release ?? null, matchNote: match?.matchNote ?? null };
    ingredientRows.push({ recipeId: recipe.id, recipeName: recipe.name, sourceYield: detail.servings, ...item });
    return item;
  });
  const audit = calculateRecipeAudit(detail, ingredients.filter((i) => i.kind !== 'heading'), foods);
  const workbook = Object.fromEntries(auditNutrients.map((n) => [n, recipe[n] ?? null]));
  audits[recipe.id] = { ingredients, audit, workbook, sourceServingSize: detail?.servingSize ?? null, source: detail?.source ?? null, reviewStatus: 'needs-review' };
  comparisons.push({ recipeId: recipe.id, name: recipe.name, sourceYield: audit.yieldServings, status: audit.status, ingredients: audit.ingredientCount, weighted: audit.weightedIngredientCount, ...Object.fromEntries(auditNutrients.flatMap((n) => [[`workbook_${n}`, workbook[n]], [`usda_${n}`, audit.perServing[n]], [`known_lower_${n}`, audit.knownPerServing[n]], [`missing_${n}`, audit.missingByNutrient[n]]])) });
}
write('src/data/usdaFoods.json', selectedFoods);
write('src/data/usdaRecipeAudit.json', audits);
function counts(items) {
  const result = {};
  for (const item of items) {
    if (!catalog.sources.some(source => source.dataType === item.dataType && source.release === item.release))
      throw Error('Unknown dataset for FDC ' + item.fdcId);
    result[item.dataType] = (result[item.dataType] || 0) + 1;
  }
  return result;
}
const selectedFoodCounts = counts(Object.values(selectedFoods));
const sources = catalog.sources.filter(source => selectedFoodCounts[source.dataType]);
const archiveFiles = {
  'SR Legacy': 'sr-legacy-2018-04.zip',
  'Foundation': 'foundation-2026-04.zip',
  'Survey (FNDDS)': 'fndds-2021-2023.zip',
};
for (const source of catalog.sources) {
  const archive = catalog.archives.find(a => a.file === archiveFiles[source.dataType]);
  if (!archive || !/^[0-9a-f]{64}$/.test(archive.sha256)) throw Error('Missing archive for ' + source.dataType);
}
if (Object.keys(foods).length !== catalog.foods.length) throw Error('Duplicate FDC identifier in catalog.');
const manifest = {
  schemaVersion: 2,
  catalog: { foodCount: catalog.foods.length, counts: counts(catalog.foods), sources: catalog.sources, archives: catalog.archives },
  sources, archives: catalog.archives.filter(a => sources.some(s => a.file === archiveFiles[s.dataType])),
  selectedFoodCounts,
  method: 'Ingredient mass (g) × USDA nutrient per100g / 100; sum then divide by original recipe yield. No retention or cooking-yield adjustment.',
  reviewStatus: 'needs-review',
  recipeCount: recipes.length, recipesWithIngredients: Object.keys(details).length,
  uniqueTextMatches: Object.keys(matches).length, selectedFoodCount: Object.keys(selectedFoods).length,
  ingredientRows: ingredientRows.length, weightedRows: ingredientRows.filter(i => i.grams !== null).length,
  statuses: Object.fromEntries(['calculated', 'range', 'partial', 'unavailable'].map(status =>
    [status, comparisons.filter(r => r.status === status).length])),
};
write('public/data/usda-manifest.json', manifest);
write('public/data/usda-recipe-audit.json', audits);
const csv = (rows, columns) => '\uFEFF' + [columns, ...rows.map((r) => columns.map((c) => r[c] ?? ''))].map((row) => row.map((v) => '"' + String(v).replaceAll('"', '""') + '"').join(',')).join('\r\n') + '\r\n';
write('public/data/usda-ingredient-review.csv', csv(ingredientRows, ['recipeId','recipeName','sourceYield','original','quantity','quantityMax','unit','fdcId','foodDescription','dataType','release','grams','gramsMax','portionId','weightNote','matchNote','issue','sourceUrl']));
write('public/data/usda-workbook-comparison.csv', csv(comparisons, Object.keys(comparisons[0])));
const manifestPath = 'public/data/usda-manifest.json';
const updates = [];
for (const [name, value] of generated) {
  const file = path.join(root, name);
  const csvFile = typeof value === 'string';
  const matches = fs.existsSync(file) && (csvFile
    ? fs.readFileSync(file, 'utf8').replaceAll('\r\n', '\n') === value.replaceAll('\r\n', '\n')
    : isDeepStrictEqual(read(name), value));
  if (matches) continue;
  if (mode === '--check' || (mode === '--write-manifest' && name !== manifestPath)) {
    throw Error('Dataset is out of date: ' + name + '. Review the source changes before writing.');
  }
  updates.push([file, csvFile ? value : JSON.stringify(value, null, 2) + '\n']);
}
for (const [file, value] of updates) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, value);
}
console.log('Verified ' + generated.size + ' files, updated ' + updates.length +
  '. Search catalog ' + catalog.foods.length + ' foods, recipe audit ' + manifest.selectedFoodCount + ' foods.');
