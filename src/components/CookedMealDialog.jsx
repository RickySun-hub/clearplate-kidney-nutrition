import { useEditorGuard } from '../hooks/useEditorGuard';
import { useMemo, useRef, useState } from 'react';
import { X } from 'lucide-react';
import useDialogFocus from '../hooks/useDialogFocus';
import { editableMealTime } from '../utils/entryEditing';
import { suggestedMeal, isMeal, validateMealMoment } from '../utils/meals';
import { formatAmount, localDateKey, nutritionFor } from '../utils/nutrition';
import { applyCookingSalt, recipeRecordingBase } from '../utils/recipeRecording';
import recipeAudits from '../data/usdaRecipeAudit.json';
import usdaFoods from '../data/usdaFoods.json';
import MealMomentFields from './MealMomentFields';
import './mealRecording.css';

export default function CookedMealDialog({ recipe, details, entry, batchServings, onClose, onSave, saveError }) {
  const base = useMemo(() => recipeRecordingBase(entry?.customFood || recipe, details, recipeAudits[recipe.id], usdaFoods), [recipe, details, entry]);
  const savedSalt = base.recipeCustomization.cookingSalt;
  const [eaten, setEaten] = useState(String(entry?.servings ?? Math.min(batchServings, 1)));
  const [salt, setSalt] = useState(String(savedSalt?.teaspoons ?? ''));
  const [scope, setScope] = useState(savedSalt?.scope || '');
  const [moment, setMoment] = useState(() => {
    const now = new Date().toTimeString().slice(0, 5);
    const time = entry ? editableMealTime(entry) : now;
    return { date: entry?.date || localDateKey(), time, meal: isMeal(entry?.meal) ? entry.meal : suggestedMeal(time || now), mealManuallyChosen: isMeal(entry?.meal) };
  });
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const lock = useRef(false);
  const recordedAt = useRef(null);
  const guard = useEditorGuard({ busy: pending, message: 'Discard this serving and meal draft?' });
  const close = () => { if (!lock.current && guard.canClose()) onClose(); };
  const dialog = useDialogFocus(true, close);

  const eatenServings = Number(eaten);
  const teaspoons = Number(salt);
  const portionValid = eatenServings > 0 && eatenServings <= batchServings;
  const saltValid = Number.isFinite(teaspoons) && teaspoons >= 0 && (!teaspoons || scope);
  const prepared = useMemo(() => {
    if (!portionValid || !saltValid) return {};
    try {
      return { food: applyCookingSalt(base, { batchServings, eatenServings, teaspoons, scope: scope || 'batch' }) };
    } catch (e) {
      return { error: e.message };
    }
  }, [base, batchServings, eatenServings, teaspoons, scope, portionValid, saltValid]);
  const sodium = nutritionFor(prepared.food, eatenServings).sodium;

  async function save(event) {
    event.preventDefault();
    if (lock.current || !prepared.food) return;
    try {
      validateMealMoment(moment, localDateKey());
      lock.current = true;
      setPending(true);
      setError('');
      recordedAt.current ??= new Date().toISOString();
      await onSave({ recipeId: recipe.id, customFood: prepared.food, servings: eatenServings, meal: moment.meal, time: moment.time, date: moment.date }, recordedAt.current);
    } catch (e) {
      setError(e.message || 'Unable to save this meal.');
    } finally {
      lock.current = false;
      setPending(false);
    }
  }

  return <div className="modal-backdrop"><form onChangeCapture={guard.markChanged} ref={dialog} className="meal-modal recording-modal cooked-meal-modal" role="dialog" aria-modal="true" aria-labelledby="cooked-title" tabIndex={-1} onSubmit={save}>
    <header className="modal-header"><div><h2 id="cooked-title">{entry ? 'Update this food record' : 'Record what I ate'}</h2><p>{recipe.name}</p></div><button type="button" className="icon-button" aria-label="Close food recorder" disabled={pending} onClick={close}><X /></button></header>
    <div className="recording-body">
      <fieldset className="meal-moment"><legend>Your portion</legend>
        <p className="field-note">You prepared {formatAmount(batchServings, 2)} servings. {details.servingSize && `One serving is ${details.servingSize}.`}</p>
        <div className="meal-moment-grid">
          <label>Servings eaten<input data-dialog-initial-focus type="number" inputMode="decimal" min="0.000001" max={batchServings} step="any" required disabled={pending} value={eaten} onChange={e => setEaten(e.target.value)} /></label>
          <label>Extra table salt (tsp)<input type="number" inputMode="decimal" min="0" step="any" placeholder="0" disabled={pending} value={salt} onChange={e => setSalt(e.target.value)} /></label>
        </div>
        {teaspoons > 0 && <label className="cooked-salt-scope">Where was the salt added?<select required disabled={pending} value={scope} onChange={e => setScope(e.target.value)}><option value="">Select where</option><option value="batch">Whole batch</option><option value="portion">My portion only</option></select></label>}
        {prepared.food && <p className="field-note" aria-live="polite">Estimated sodium for your portion: {sodium == null ? 'Unknown' : `${formatAmount(sodium, 2)} mg`}.</p>}
        {eatenServings > batchServings && <p role="alert" className="field-note">The portion exceeds this batch. Check the cooking batch size or servings eaten.</p>}
      </fieldset>
      <MealMomentFields value={moment} onChange={setMoment} disabled={pending} />
    </div>
    <footer className="meal-modal-footer">{(error || prepared.error || saveError) && <p role="alert" className="storage-alert">{error || prepared.error || saveError}</p>}
      <div className="modal-actions"><button type="button" className="secondary-button" disabled={pending} onClick={close}>Cancel</button><button className="primary-button" type="submit" disabled={pending || !prepared.food}>{pending ? 'Saving…' : entry ? 'Save changes' : 'Save food record'}</button></div>
    </footer>
  </form></div>;
}
