import { useRecipeReturn } from '../hooks/useRecipeReturn';
import { useMemo, useState } from 'react';
import { Mic, CalendarDays, ChevronRight, CircleUserRound, Plus, Scale, Target } from 'lucide-react';
import FluidTracker from './FluidTracker';
import NutrientProgress from './NutrientProgress';
import TodayMeals from './TodayMeals';
import MealIdeas from './MealIdeas';
import { NUTRIENTS, normalizeNutrientPreferences } from '../utils/nutrientCatalog';
import { isDayComplete } from '../utils/recording';
import { mealTotalBounds, nutrientCoverage, formatNutrientCoverage, formatAmount } from '../utils/nutrition';

export default function TodayView({
  returnState, fluidForm, today, dayRecords, allEntries, profile, recipes, recipeDetails, recipesById, recipeImages, cookbookReady,
  onSaveFluids, onHistory, onToggleComplete, onOpenMeal, onOpenCustom, onOpenProfile,
  onOpenRecipe, onRemove, onReorder, onEdit, onVoice, onUsda,
}) {
  const trigger = useRecipeReturn(returnState);
  const entries = useMemo(() => allEntries.filter(entry => entry.date === today), [allEntries, today]);
  const complete = useMemo(() => isDayComplete(dayRecords, entries, today), [dayRecords, entries, today]);
  const [editingDate, setEditingDate] = useState(null);
  const fluidDate = editingDate || today;
  const fluidRecords = dayRecords[fluidDate]?.fluids || [];
  const fluidEntries = fluidDate === today ? entries : allEntries.filter(entry => entry.date === fluidDate);
  const totals = useMemo(() => mealTotalBounds(entries, recipesById), [entries, recipesById]);
  const hour = new Date().getHours();
  const greeting = hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";
  const displayDate = new Date().toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric" });
  const preferences = normalizeNutrientPreferences(profile);
  const coverage = useMemo(() => nutrientCoverage(entries, recipesById), [entries, recipesById]);

  return (
    <main className="dashboard-layout patient-today">
      <section className="dashboard-main">
        <header className="dashboard-heading">
          <button className="today-date" onClick={onHistory}><CalendarDays size={20} /> {displayDate}<ChevronRight size={17} /></button>
          <div><h1>{greeting}{profile.name ? `, ${profile.name}` : ""}.</h1><p>A little awareness, one meal at a time.</p></div>
        </header>
        <section className="record-entry" aria-label="Record what you ate">
          <div className="record-entry-title"><h2>What did you eat?</h2><p>Speak or choose a food. Review before saving.</p></div>
          <div className="record-entry-buttons"><button className="primary-button voice-entry-highlight" type="button" onClick={onVoice}><Mic size={20} /> Speak</button><button className="primary-button" type="button" disabled={!cookbookReady} onClick={() => onOpenMeal()}><Plus size={20} /> Record food</button></div>
          <div className="record-entry-links"><button type="button" onClick={onUsda}>Search USDA foods</button><button type="button" onClick={onOpenCustom}>Enter a food label</button></div>
        </section>
        <section className="today-overview tracked-nutrition-overview" aria-label="Today’s recorded nutrition">
          {preferences.trackedNutrients.includes('sodium') && <NutrientProgress empty={!entries.length} type="sodium" coverage={coverage.sodium} value={entries.length ? coverage.sodium.total : null} target={profile.sodiumTargetMg} complete={complete} estimated={totals.estimatedCount > 0} />}
          {preferences.trackedNutrients.includes('protein') && <NutrientProgress empty={!entries.length} type="protein" coverage={coverage.protein} value={entries.length ? coverage.protein.total : null} range={{ min: profile.proteinMinG, max: profile.proteinMaxG }} complete={complete} estimated={totals.estimatedCount > 0} />}
          {NUTRIENTS.filter(n=>preferences.trackedNutrients.includes(n.key)&&!['sodium','protein'].includes(n.key)).map(n=>{const info=coverage[n.key];const target=preferences.nutrientTargets[n.key];return <section className="additional-nutrient" key={n.key}><strong>{n.label}</strong><span>{formatNutrientCoverage(info,n.unit,2)}</span><small>{entries.length&&!info.complete?info.knownCount ? `Known subtotal ${formatAmount(info.knownSubtotal,2)} ${n.unit} · ${info.knownCount}/${info.itemCount} items have data` : 'No nutrient data for recorded foods':'Recorded foods only'}{target && ` · Saved target: ${target.min ?? '—'}–${target.max ?? '—'} ${n.unit}/day`}</small></section>;})}
          {!preferences.trackedNutrients.length && <p>No nutrients selected. <button type="button" className="text-button" onClick={onOpenProfile}>Choose nutrients in your profile</button></p>}
        </section>
        {fluidDate !== today && <p className="action-notice" role="status">A new day has started. Save this drink for {fluidDate} or cancel to start a new drink for today.</p>}
        <FluidTracker ref={fluidForm} key={'fluids-' + fluidDate} date={fluidDate} onEditDate={setEditingDate} records={fluidRecords} entries={fluidEntries} targetMl={profile.fluidTargetMl} onSave={onSaveFluids} />
        <TodayMeals returnEntry={returnState?.entryId} trigger={trigger} recipeDetails={recipeDetails} recipeImages={recipeImages} entries={entries} recipesById={recipesById} onAddMeal={cookbookReady ? meal => onOpenMeal(null, meal) : null} onOpenRecipe={onOpenRecipe} onRemove={onRemove} onReorder={onReorder} onEdit={onEdit} />
        <section className="record-completeness"><div><strong>{complete ? 'Day confirmed' : 'Still recording your day?'}</strong><p>{complete ? 'You confirmed all food and drinks. You can reopen this day to make changes.' : 'Include snacks, drinks and sauces before confirming.'}</p></div><button className="secondary-button" disabled={!entries.length} onClick={() => onToggleComplete(today)}>{complete ? 'Reopen today' : "I’ve logged everything"}</button></section>
        {cookbookReady && <MealIdeas returnIdea={returnState?.entryId ? null : returnState} trigger={trigger} recipeImages={recipeImages} key={'ideas-' + today} coverage={coverage} upper={totals.upper} recipes={recipes} recipeDetails={recipeDetails} profile={profile} onOpenRecipe={onOpenRecipe} onRecord={recipe => onOpenMeal(recipe.id)} />}
        {totals.estimatedCount > 0 && <p className="estimate-note">Includes estimated food matches. Actual preparation and portions may differ. Unknown nutrients are not counted as zero.{entries.some(entry=>entry.customFood?.method==='unpackaged') && <> User-set ranges: sodium {formatAmount(totals.lower.sodium, 2)}–{formatAmount(totals.upper.sodium, 2)} mg; protein {formatAmount(totals.lower.protein, 2)}–{formatAmount(totals.upper.protein, 2)} g. These are planning assumptions, not measured confidence intervals.</>}</p>}

      </section>

      <aside className="dashboard-rail"><details className="saved-targets-details"><summary>Your saved targets & profile</summary>
        <section className="plan-summary">
          <header><h2>Your saved targets</h2><button type="button" onClick={onOpenProfile}>Edit</button></header>
          <p className="field-note">{profile.useGuidelineProteinRange ? "Guideline starting values" : "User-entered values"} · care-team review is not verified.</p>
          <p className="plan-context">{profile.condition} · CKD {profile.stage} · {formatAmount(profile.weightKg, 1)} kg</p>
          <div className="plan-detail"><span className="plan-icon"><Target size={21} /></span><div><strong>Sodium maximum</strong><small>Daily upper limit</small></div><b>{formatAmount(profile.sodiumTargetMg)} mg/day</b></div>
          <div className="plan-detail protein-detail"><span className="plan-icon"><Scale size={21} /></span><div><strong>Protein range</strong><small>{profile.useGuidelineProteinRange ? "Weight-based starting point" : "Custom saved target"}</small></div><b>{formatAmount(profile.proteinMinG)}–{formatAmount(profile.proteinMaxG)} g/day</b></div>
          <div className="plan-detail"><span className="plan-icon"><CircleUserRound size={21} /></span><div><strong>Treatment status</strong><small>Changes target logic</small></div><b>{profile.treatment === "dialysis" ? "Dialysis" : profile.treatment === "not-dialysis" ? "Not on dialysis" : "Not recorded"}</b></div>
          <a className="source-button" href="https://kdigo.org/guidelines/autosomal-dominant-polycystic-kidney-disease-adpkd/" target="_blank" rel="noreferrer">Review source guidance <ChevronRight size={18} /></a>
        </section>
      </details></aside>
    </main>
  );
}
