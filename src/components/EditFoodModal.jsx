import { useEditorGuard } from '../hooks/useEditorGuard';
import { useRef, useState } from 'react';
import { X } from 'lucide-react';
import useDialogFocus from '../hooks/useDialogFocus';
import { foldedVoiceRecipe } from '../utils/cookingSalt';
import { editFoodEntry, editableMealTime } from '../utils/entryEditing';
import { formatAmount, localDateKey, nutritionFor } from '../utils/nutrition';
import { isMeal, suggestedMeal, updateMealTime, mealSections } from '../utils/meals';
import { applyCookingSalt, recipeRecordingBase, customizeRecipe } from '../utils/recipeRecording';
import RecipePortionEditor from './RecipePortionEditor';
import './mealRecording.css';

export default function EditFoodModal({ incoming, onCheck, entry, recipesById, recipeDetails = {}, onSave, onClose }) {
  const [draft, setDraft] = useState({ date: entry.date, meal: isMeal(entry.meal) ? entry.meal : suggestedMeal(editableMealTime(entry)), mealManuallyChosen: isMeal(entry.meal), time: editableMealTime(entry), amount: entry.servings, unit: 'servings', recipeId: '', customFood: entry.customFood?.recipeCustomization ? entry.customFood : undefined });
  const [error, setError] = useState(''), [busy, setBusy] = useState(false);
  const [loadingRecipe, setLoadingRecipe] = useState(false);
  const [retryRecipe, setRetryRecipe] = useState('');
  const lock = useRef(false), editSnapshot = useRef(null);
  const guard = useEditorGuard({ busy, message: 'Discard your changes to this food?' });
  const close = () => { if (!busy && guard.canClose()) onClose(); };
  const ref = useDialogFocus(true, close);
  const otherEntry = incoming?.record?.entries.find(row => row.id === entry.id);
  const food = draft.customFood || (draft.recipeId ? recipesById[draft.recipeId] : entry.source === 'custom' ? entry.customFood : recipesById[entry.recipeId]);
  const set = (key, value) => setDraft(current => ({ ...current, [key]: value }));
  async function replaceFood(recipeId) {
    if (lock.current) return;
    const recipe = recipesById[recipeId];
    setRetryRecipe('');
    setError('');
    lock.current = true;
    setLoadingRecipe(true);
    try {
      let customFood = entry.customFood?.recipeCustomization ? entry.customFood : undefined;
      if (recipe) {
        const [{ default: audits }, { default: foods }] = await Promise.all([
          import('../data/usdaRecipeAudit.json'), import('../data/usdaFoods.json'),
        ]);
        customFood = recipeRecordingBase(recipe, recipeDetails[recipe.id], audits[recipe.id], foods);
      }
      setDraft(current => ({ ...current, recipeId, unit: 'servings', amount: recipe ? 1 : entry.servings, customFood }));
    } catch {
      setRetryRecipe(recipeId);
      setError('Couldn’t load the replacement recipe. Your original selection and portion are unchanged.');
    } finally {
      lock.current = false;
      setLoadingRecipe(false);
    }
  }
  async function save(event) {
    event.preventDefault();
    if (lock.current) return;
    setError('');
    try {
      // Preserve the original edit timestamp and identity for a retry.
      const snapshot = editSnapshot.current;
      const next = snapshot?.draft === draft && snapshot.entry === entry
        ? snapshot.record : editFoodEntry(entry, draft, recipesById);
      editSnapshot.current = { draft, entry, record: next };
      lock.current = true;
      setBusy(true);
      if (await onSave(next) === false) {
        setError('Not saved. Retry without changing this draft. If you changed it after a failed save, close this editor and use Retry unsynced save to save the retained version first.');
      }
    } catch (problem) {
      setError(problem.message);
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  const grams = Number(food?.grams);
  const servings = draft.unit === 'g' ? Number(draft.amount) / grams : Number(draft.amount);
  const folded = !draft.recipeId && foldedVoiceRecipe(entry);
  const canEditRecipe = !!food?.recipeCustomization && !folded;
  const salt = canEditRecipe && food.recipeCustomization.cookingSalt;
  let previewFood = food;
  let portionError = '';
  if (salt && Number.isFinite(servings) && servings > 0 && servings <= 1000) {
    try {
      previewFood = applyCookingSalt(food, { ...salt, eatenServings: servings });
    } catch (err) {
      portionError = err.message;
    }
  }
  const nutrition = nutritionFor(previewFood, servings);
  return <div className="modal-backdrop"><section className="modal edit-food-dialog" ref={ref} role="dialog" aria-modal="true" aria-labelledby="edit-food-title" tabIndex={-1}>
    <header><div><h2 id="edit-food-title">Edit food record</h2><p>{food?.name || 'Food source unavailable'}</p></div><button className="icon-button" aria-label="Close food editor" disabled={busy} onClick={close}><X /></button></header>
    {incoming && <div role="status" className="journal-changed">
      <strong>Another tab saved changes.</strong>
      {incoming.failed ? <button type="button" onClick={onCheck}>Check saved changes</button> :
        <p>{otherEntry ? 'Saved portion: ' + formatAmount(otherEntry.servings, 2) + (otherEntry.servings === 1 ? ' serving · ' : ' servings · ') + otherEntry.date + ' · ' + otherEntry.meal : 'This food is no longer on the original day.'} Your draft is still here. Close it to review the saved version.</p>}
    </div>}
    <form onChangeCapture={guard.markChanged} onSubmit={save}>
      <fieldset className="edit-food-fields" disabled={busy || loadingRecipe}>
        <label>Food<select aria-label="Food" value={draft.recipeId} disabled={busy || loadingRecipe} onChange={e => replaceFood(e.target.value)}><option value="">Keep recorded food</option>{Object.values(recipesById).map(r => <option key={r.id} value={r.id}>{r.name}</option>)}</select></label>
        {loadingRecipe && <p role="status">Loading replacement recipe…</p>}
        {retryRecipe && <button type="button" className="secondary-button" onClick={() => replaceFood(retryRecipe)}>Retry replacement</button>}
        <p className="field-note">Choose a recipe to replace the food. For a different USDA match or nutrition label, add the correct food, then remove this record. Changing a name would not change its nutrition.</p>
        {folded && <p className="field-note">This older voice record uses the entire reported portion as one serving. Choose a replacement recipe to change ingredients or salt.</p>}
        {canEditRecipe && <RecipePortionEditor portionError={portionError} food={previewFood} servings={draft.amount} disabled={busy} onServingsChange={amount => setDraft(current => ({ ...current, amount, unit: 'servings' }))} onOverridesChange={overrides => setDraft(current => ({ ...current, customFood: customizeRecipe(food, overrides) }))} />}
        <div className="edit-food-grid">{!canEditRecipe && <><label>Amount<input data-dialog-initial-focus required type="number" min="0.000001" step="any" value={draft.amount} onChange={e => set('amount', e.target.value)} /></label><label>Unit<select aria-label="Unit" value={draft.unit} onChange={e => { const unit = e.target.value; setDraft({ ...draft, unit, amount: unit === 'g' ? Number(draft.amount) * grams : Number(draft.amount) / grams }); }}><option value="servings">Source servings</option>{grams > 0 && Number.isFinite(grams) && <option value="g">Grams (g)</option>}</select></label></>}<label>Date eaten<input required type="date" max={localDateKey()} value={draft.date} onChange={e => set('date', e.target.value)} /></label><label>Meal<select aria-label="Meal" value={draft.meal} onChange={e => setDraft({ ...draft, meal: e.target.value, mealManuallyChosen: true })}>{mealSections.map(({name}) => <option key={name}>{name}</option>)}</select></label><label>Time eaten (optional)<input type="time" value={draft.time} onChange={e => setDraft({ ...updateMealTime(draft, e.target.value), timeConfirmed: true })} /></label></div>
        <p>{food?.servingDescription || (grams > 0 ? `1 source serving = ${formatAmount(grams, 2)} g` : 'Use the serving size in the original recipe or food label; no gram conversion is available.')}</p>
        {entry.timeSource !== 'user-recorded' && <p className="field-note">The previous time was a logging or scheduled time. Leave meal time blank unless you know when you ate.</p>}
        <p>Use the same raw or cooked state as the selected food source. Grams and servings describe that source only.</p>
        {!canEditRecipe && <p className="edit-food-preview">Preview: {formatAmount(nutrition.calories, 1)} kcal · {formatAmount(nutrition.sodium, 1)} mg sodium · {formatAmount(nutrition.protein, 1)} g protein</p>}
        <p className="field-note">Changes reopen the affected day’s recording confirmation. Saved target snapshots are retained.</p>
      </fieldset>
      {error && <p role="alert">{incoming?.record && error.startsWith('Not saved.')
        ? 'Not saved. Close this editor and review the retained draft before choosing which changes to keep.' : error}</p>}
      <footer><button type="button" className="secondary-button" disabled={busy} onClick={close}>Cancel</button><button className="primary-button" disabled={busy || loadingRecipe || !!portionError}>{busy ? 'Saving…' : 'Save changes'}</button></footer>
    </form></section></div>;
}
