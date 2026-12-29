import {
  Apple,
  CalendarDays,
  ChevronDown,
  Coffee,
  Info,
  MoonStar,
  Package,
  SunMedium,
} from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { buildCalendarMonth, historyDayStatus } from "../utils/history";
import { formatAmount, formatNutrientCoverage, localDateKey, nutrientCoverage, nutrientDisplay, nutrientProgressState } from "../utils/nutrition";
import { NUTRIENTS, normalizeNutrientPreferences } from '../utils/nutrientCatalog';
import { mealSections, mealLabel } from '../utils/meals';
import { useRecipeReturn } from '../hooks/useRecipeReturn';
import { foldedVoiceRecipe } from '../utils/cookingSalt';
import { ingredientAmount } from '../utils/recipeRecording';

import { isEstimatedFoodEntry, reviewDays } from '../utils/rdReview';
import { activeFluids } from '../utils/fluids';
import HistoryCalendar from './HistoryCalendar';
import FluidTracker from './FluidTracker';
import { profileForDate } from '../utils/historicalProfile.js';
import './history.css';

const mealOrder = [...mealSections.map(({name}) => name), 'Other meals'];
const mealIcons = {
  Breakfast: Coffee,
  Brunch: SunMedium,
  Lunch: SunMedium,
  Dinner: MoonStar,
  Snack: Apple,
};

const dateFromKey = (dateKey) => new Date(`${dateKey}T12:00:00`);
function calendarStatus(day, profile, recipesById) {
  if (!day.items.length) return day.drinks.length ? 'drinks' : 'empty';
  if (day.items.some(item => item.source === 'recipe' && !recipesById[item.recipeId])) return 'review';
  if (!day.confirmedComplete || day.items.some(item => isEstimatedFoodEntry(item, recipesById))) return 'review';
  const { trackedNutrients } = normalizeNutrientPreferences(profile);
  if (!trackedNutrients.every(key => day.nutrients[key].complete)) return 'review';
  const totals = Object.fromEntries(Object.entries(day.nutrients).map(([key, value]) => [key, value.total]));
  return historyDayStatus(totals, day.items.length, profile);
}

function nutrientNote(coverage, unit) {
  const notes = [];
  if (!coverage.complete) notes.push(nutrientDisplay(coverage).note);
  const { min, max } = coverage.target;
  if (coverage.targetNeedsReview) notes.push('Targets need review');
  else if (min != null && max != null) notes.push(`Saved range: ${min}–${max} ${unit}/day`);
  else if (min != null) notes.push(`Saved minimum: ${min} ${unit}/day`);
  else if (max != null) notes.push(`Saved limit: ${max} ${unit}/day`);
  return notes.join(' · ');
}

function NutritionCard({ label, value, progress, status }) {
  return (
    <article className="history-nutrition-card">
      <span>{label}</span>
      <strong>{value}</strong>
      {typeof progress === "number" ? (
        <div className="history-report-progress" aria-hidden="true">
          <span style={{ width: `${Math.min(Math.max(progress, 0), 100)}%` }} />
        </div>
      ) : null}
      {status && <small>{status}</small>}
    </article>
  );
}

function RecordedFood({ entry, food, onEdit, onOpenRecipe, trigger }) {
  const model = food?.recipeCustomization;
  const timeNote = entry.timeSource === 'recording-time' ? ' (logging time)' : ' (scheduled time)';
  return (
    <article>
      <div>
        {onOpenRecipe ? <button type="button" ref={trigger} className="history-view-recipe"
          onClick={() => onOpenRecipe(entry)} aria-label={'View ' + food.name + ' recipe'}>{food.name}</button>
          : <strong>{food?.name || 'Recipe unavailable'}</strong>}
        <small>
          {mealLabel(entry)} · {entry.time || 'Time not recorded'}
          {entry.time && entry.timeSource !== 'user-recorded' && timeNote} · {formatAmount(entry.servings, 2)} servings
        </small>
        {model && Object.keys(model.overrides).length > 0 && (
          <details className="recorded-ingredients-preview">
            <summary>Ingredients recorded for this meal</summary>
            <ul>
              {model.ingredients.map((row, index) => {
                const current = ingredientAmount(row, model.overrides[index], entry.servings);
                return <li key={index}>{row.text}: {formatAmount(current.amount, 2)} {current.unit === 'count' ? 'pieces' : current.unit}</li>;
              })}
            </ul>
          </details>
        )}
      </div>
      <button className="secondary-button" type="button" disabled={!food} onClick={() => onEdit?.(entry)}>
        Edit<span className="sr-only"> {food?.name || 'food'}</span>
      </button>
    </article>
  );
}

export default function HistoryView({ returnState, onOpenRecipe, fluidForm: sharedFluidForm, needsMonth, loadMonth, entries, recipesById, profile: currentProfile, dayRecords = {}, onEdit, onSaveFluids, onToggleComplete }) {
  const today = localDateKey();
  const recentDays = useMemo(() => {
    const weekStart = dateFromKey(today);
    weekStart.setDate(weekStart.getDate() - 6);
    return reviewDays(entries, recipesById, currentProfile, dayRecords, localDateKey(weekStart), today);
  }, [entries, recipesById, currentProfile, dayRecords, today]);
  const trigger = useRecipeReturn(returnState);
  const [selectedDate, setSelectedDate] = useState(() => {
    if (returnState?.date && !needsMonth?.(returnState.date)) return returnState.date;
    const latestFood = entries.reduce((latest, entry) => entry.date > latest ? entry.date : latest, '');
    // A day with only an unlinked drink is still a real journal day.
    return Object.keys(dayRecords).reduce((latest, key) =>
      key > latest && activeFluids(dayRecords[key]?.fluids).length ? key : latest, latestFood) || today;
  });
  const profile = profileForDate(currentProfile, dayRecords, selectedDate, today);
  const preferences = normalizeNutrientPreferences(profile);

  const entriesByDate = useMemo(() => entries.reduce((byDate, entry) => {
    (byDate[entry.date] ??= []).push(entry);
    return byDate;
  }, {}), [entries]);

  const ownFluidForm = useRef(null);
  const fluidForm = sharedFluidForm || ownFluidForm;
  const [opening, setOpening] = useState('');
  function selectDate(next) {
    if (opening || next === selectedDate || fluidForm.current?.canChangeDate() === false) return false;
    if (!needsMonth?.(next)) setSelectedDate(next);
    else {
      setOpening(next);
      loadMonth(next).then(loaded => {
        if (loaded) setSelectedDate(next);
      }).finally(() => setOpening(''));
    }
    return true;
  }

  const month = selectedDate.slice(0, 7);
  const calendarCells = useMemo(() => {
    const [year, monthNumber] = month.split('-').map(Number);
    return buildCalendarMonth(year, monthNumber - 1);
  }, [month]);
  const dayReports = useMemo(() => {
    const dates = calendarCells.filter(Boolean).map(cell => cell.dateKey);
    const items = dates.flatMap(date => entriesByDate[date] || []);
    const days = reviewDays(items, recipesById, currentProfile, dayRecords, dates[0], dates.at(-1));
    return Object.fromEntries(days.map(day => {
      const targets = profileForDate(currentProfile, dayRecords, day.date, today);
      return [day.date, { ...day, status: calendarStatus(day, targets, recipesById) }];
    }));
  }, [calendarCells, entriesByDate, currentProfile, recipesById, dayRecords, today]);

  const selectedReport = dayReports[selectedDate];
  const selectedComplete = selectedReport.confirmedComplete;
  const hasFood = selectedReport.items.length > 0;
  const hasTargetContext = selectedDate === today || Boolean(dayRecords[selectedDate]?.profile);
  const reportTitle = dateFromKey(selectedDate).toLocaleDateString('en-US', {
    weekday: 'long', month: 'long', day: 'numeric',
    year: selectedDate.slice(0, 4) === today.slice(0, 4) ? undefined : 'numeric',
  });
  const selectedMeals = useMemo(() => mealOrder.map((meal) => {
    const items = selectedReport.items.filter((entry) => mealLabel(entry) === meal);
    return items.length ? { meal, items, coverage: nutrientCoverage(items, recipesById) } : null;
  }).filter(Boolean), [recipesById, selectedReport.items]);

  const sodiumState = nutrientProgressState({ type: 'sodium', coverage: selectedReport.nutrients.sodium, target: profile.sodiumTargetMg, complete: selectedComplete });
  const proteinState = nutrientProgressState({ type: 'protein', coverage: selectedReport.nutrients.protein, range: { min: profile.proteinMinG, max: profile.proteinMaxG }, complete: selectedComplete });

  return (
    <main className="history-page history-calendar-page">
      <section className="history-calendar-panel" aria-labelledby="history-title">
        <header className="history-panel-heading">
          <h1 id="history-title">Food history</h1>
        </header>
        {opening && <p role="status">Opening {dateFromKey(opening).toLocaleDateString('en-US', {month:'long',year:'numeric'})}…</p>}
        <HistoryCalendar cells={calendarCells} reports={dayReports} selectedDate={selectedDate}
          today={today} onSelect={selectDate} />

        <details className="history-recent-trend">
          <summary>Last 7 days <ChevronDown size={18} aria-hidden="true" /></summary>
          <p>Missing days and unknown values are not zero. Unconfirmed days contain only part of the record. Subtotals include only foods with nutrient data.</p>
          <table>
            <thead><tr><th>Date</th><th>Sodium (mg)</th><th>Protein (g)</th><th>Record</th></tr></thead>
            <tbody>
              {recentDays.map(day => (
                <tr key={day.date}>
                  <th scope="row">{day.date.slice(5)}</th>
                  <td>{formatNutrientCoverage(day.nutrients.sodium)}</td>
                  <td>{formatNutrientCoverage(day.nutrients.protein)}</td>
                  <td>{day.items.length ? (day.confirmedComplete ? 'Confirmed' : 'Partial') : (day.drinks.length ? 'Drinks only' : 'No records')}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </details>
      </section>

      <section className="history-report-panel" inert={Boolean(opening)} aria-labelledby="history-report-title">
        <header className="history-report-heading" aria-live="polite">
          <span>{selectedDate === today ? "Today" : "Daily report"}</span>
          <h2 id="history-report-title">{reportTitle}</h2>
          {hasFood && (
            <p>{selectedComplete ? 'Recording confirmed' : 'Unconfirmed · recorded foods only'} · {selectedReport.targetSource}</p>
          )}
        </header>

        {selectedReport.items.some(e => e.source === 'recipe') && <p className="field-note">Older recipe records use the current recipe values. Their original nutrition was not saved separately.</p>}
        {hasFood && preferences.trackedNutrients.length > 0 && <div className="history-nutrition-grid">
          {preferences.trackedNutrients.includes('calories') && <NutritionCard
            label="Calories"
            value={formatNutrientCoverage(selectedReport.nutrients.calories, 'kcal', 0)}
            status={nutrientNote(selectedReport.nutrients.calories, 'kcal')}
          />}
          {preferences.trackedNutrients.includes('sodium') && <NutritionCard
            label="Sodium"
            value={formatNutrientCoverage(selectedReport.nutrients.sodium, 'mg', 0)}
            progress={sodiumState.ratio}
            status={!hasTargetContext && selectedReport.nutrients.sodium.complete ? null : `${sodiumState.status}${sodiumState.hasValidTarget ? ` · Saved limit: ${formatAmount(profile.sodiumTargetMg)} mg` : ''}`}
          />}
          {preferences.trackedNutrients.includes('protein') && <NutritionCard
            label="Protein"
            value={formatNutrientCoverage(selectedReport.nutrients.protein, 'g', 1)}
            progress={proteinState.ratio}
            status={!hasTargetContext && selectedReport.nutrients.protein.complete ? null : `${proteinState.status}${proteinState.hasValidTarget ? ` · Saved range: ${formatAmount(profile.proteinMinG)}–${formatAmount(profile.proteinMaxG)} g` : ''}`}
          />}
          {NUTRIENTS.filter(nutrient => preferences.trackedNutrients.includes(nutrient.key) && !['calories', 'sodium', 'protein'].includes(nutrient.key)).map(nutrient => {
            const info = selectedReport.nutrients[nutrient.key];
            return <NutritionCard key={nutrient.key} label={nutrient.label}
              value={formatNutrientCoverage(info, nutrient.unit, 2)} status={nutrientNote(info, nutrient.unit)} />;
          })}
        </div>}

        {selectedDate <= today && hasFood && onToggleComplete && (
          <button type="button" className="secondary-button" onClick={() => onToggleComplete(selectedDate)}>
            {selectedComplete ? 'Reopen this day' : 'Confirm food and drinks for this day'}
          </button>
        )}
        {selectedDate > today && <p className="field-note">Food and drinks can be recorded through today.</p>}
        <FluidTracker ref={fluidForm} key={selectedDate} date={selectedDate} records={dayRecords[selectedDate]?.fluids || []} entries={selectedReport.items} targetMl={profile.fluidTargetMl} onSave={selectedDate <= today ? onSaveFluids : undefined} />

        <section className="history-meals-report" aria-labelledby="history-meals-title">
          <header>
            <h3 id="history-meals-title">Meals logged</h3>
            {selectedReport.items.length ? <span>{selectedReport.items.length} item{selectedReport.items.length === 1 ? "" : "s"}</span> : null}
          </header>
          {selectedMeals.length ? (
            <div className="history-meal-report-list">
              {selectedMeals.map(({ meal, items, coverage }) => {
                const MealIcon = mealIcons[meal] || Package;
                return (
                  <article className="history-meal-report-row" key={meal}>
                    <span className="history-meal-report-icon"><MealIcon aria-hidden="true" /></span>
                    <div><strong>{meal}</strong><small>{items.length} item{items.length === 1 ? "" : "s"}</small></div>
                    <span><strong>{formatNutrientCoverage(coverage.calories, 'kcal', 0)}</strong><small>calories</small></span>
                    <span><strong>{formatNutrientCoverage(coverage.sodium, 'mg', 0)}</strong><small>sodium</small></span>
                    <span><strong>{formatNutrientCoverage(coverage.protein, 'g', 1)}</strong><small>protein</small></span>
                  </article>
                );
              })}
            </div>
          ) : (
            <div className="history-report-empty workspace-empty">
              <CalendarDays aria-hidden="true" />
              <strong>No foods logged for this day</strong>
              <p>Select another date to review its recorded nutrition.</p>
            </div>
          )}
        </section>

        {hasFood && (
          <section className="history-food-items" aria-label="Foods recorded on selected date">
            <h3>Food details & corrections</h3>
            {selectedReport.items.map(entry => (
              <RecordedFood key={entry.id} entry={entry} onEdit={onEdit}
                onOpenRecipe={entry.recipeId && recipesById[entry.recipeId] && (entry.source !== 'custom' || entry.customFood) && !foldedVoiceRecipe(entry) ? onOpenRecipe : null}
                trigger={entry.id === returnState?.entryId ? trigger : null}
                food={entry.source === 'custom' ? entry.customFood : recipesById[entry.recipeId]} />
            ))}
            <p className="history-report-note">
              <Info aria-hidden="true" />
              Totals cover recorded foods only. Review includes incomplete logs, estimates and values outside saved targets.
              A green check does not certify nutritional adequacy.
            </p>
          </section>
        )}
        <p className="history-privacy">A connected dietitian can read your food log, including unconfirmed days, while you share it with them.</p>
      </section>
    </main>
  );
}
