import { validNutrientValue } from './nutrientCatalog.js';

// FDA, Sodium: Look at the Label (https://www.fda.gov/media/84316/download).
// This approximation applies to plain table salt, measured in level teaspoons.
const TABLE_SALT_SODIUM_MG_PER_TSP = 2300;

export function applyCookingSalt(food, { teaspoons, scope, batchServings, eatenServings }) {
  if (!Number.isFinite(teaspoons) || teaspoons < 0) throw Error('Enter a nonnegative amount of extra table salt.');
  if (!['batch', 'portion'].includes(scope)) throw Error('Choose where the table salt was added.');
  if (![batchServings, eatenServings].every(value => Number.isFinite(value) && value > 0)) {
    throw Error('Enter positive cooking and eating portions.');
  }
  if (eatenServings > batchServings) throw Error('The portion exceeds the cooking batch. Adjust the batch size in the recipe first.');
  const model = food.recipeCustomization;
  if (!model) throw Error('Choose a recipe before recording extra table salt.');
  // On edits always start from the stored recipe estimate before added salt.
  // An unknown food contribution remains unknown even if the extra salt is measured.
  const prior = model.cookingSalt ? model.cookingSalt.baseSodium : food.sodium;
  const baseSodium = validNutrientValue(prior) ? Number(prior) : null;
  const sodiumMgPerServing = teaspoons * TABLE_SALT_SODIUM_MG_PER_TSP / (scope === 'batch' ? batchServings : eatenServings);
  if (!Number.isFinite(sodiumMgPerServing)) throw Error('Check the salt amount and serving counts.');
  return {
    ...food,
    sodium: baseSodium === null ? null : baseSodium + sodiumMgPerServing,
    recipeCustomization: {
      ...model,
      cookingSalt: { teaspoons, scope, batchServings, eatenServings, sodiumMgPerServing, baseSodium },
    },
  };
}

// Early voice reuses stored one whole eaten portion alongside an unscaled
// ingredient model. Its source ratio cannot be recovered reliably.
export function foldedVoiceRecipe(entry) {
  const food = entry?.customFood;
  if (entry?.inputMethod !== 'voice-conversation' || !food?.recipeCustomization) return false;
  const salt = food.recipeCustomization.cookingSalt;
  return food.servingDescription?.startsWith('Previously:') === true
    || Boolean(salt && salt.eatenServings !== entry.servings);
}
