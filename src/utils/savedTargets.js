import { NUTRIENT_KEYS, normalizeNutrientPreferences, validNutrientValue } from './nutrientCatalog.js';
import { hasValidProteinTargets } from './profile.js';

const specified = value => value != null && String(value).trim() !== '';
const legacyBounds = { sodium: 'sodiumTargetMg', potassium: 'potassiumTargetMg', phosphorus: 'phosphorusTargetMg' };

// Both review screens must compare against the same saved snapshot.
// Do not silently substitute a fallback for an invalid explicit range.
export function savedTargets(profile = {}) {
  const targets = normalizeNutrientPreferences(profile).nutrientTargets;
  const invalidTargets = new Set();
  for (const key of NUTRIENT_KEYS) {
    const raw = profile.nutrientTargets?.[key];
    if (!raw) continue;
    if ([raw.min, raw.max].some(v => specified(v) && !validNutrientValue(v))
      || (validNutrientValue(raw.min) && validNutrientValue(raw.max) && Number(raw.min) > Number(raw.max))) {
      invalidTargets.add(key);
      delete targets[key];
    }
  }
  for (const [key, field] of Object.entries(legacyBounds)) {
    if (targets[key] || invalidTargets.has(key) || !specified(profile[field])) continue;
    if (validNutrientValue(profile[field])) targets[key] = { max: Number(profile[field]) };
    else invalidTargets.add(key);
  }
  if (!targets.protein && !invalidTargets.has('protein')) {
    if (hasValidProteinTargets(profile)) targets.protein = { min: Number(profile.proteinMinG), max: Number(profile.proteinMaxG) };
    else if ([profile.proteinMinG, profile.proteinMaxG].some(specified)) invalidTargets.add('protein');
  }
  return { targets, invalidTargets };
}

export function compareSavedTarget(amount, target) {
  if (!validNutrientValue(amount)) return 'unknown';
  if (target?.max != null && Number(amount) > target.max) return 'above';
  if (target?.min != null && Number(amount) < target.min) return 'below';
  return target?.min != null || target?.max != null ? 'within' : 'unset';
}
