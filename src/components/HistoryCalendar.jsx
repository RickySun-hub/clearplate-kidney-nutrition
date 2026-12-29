import { Check, ChevronLeft, ChevronRight, Droplet } from 'lucide-react';
import { useRef } from 'react';
import { formatNutrientCoverage, localDateKey } from '../utils/nutrition';

const weekdays = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const monthFormat = new Intl.DateTimeFormat('en-US', { month: 'long', year: 'numeric' });
const dateFormat = new Intl.DateTimeFormat('en-US', { dateStyle: 'full' });
const asDate = key => new Date(key + 'T12:00:00');

function shiftMonth(key, offset) {
  const date = asDate(key);
  const last = new Date(date.getFullYear(), date.getMonth() + offset + 1, 0);
  last.setDate(Math.min(date.getDate(), last.getDate()));
  return localDateKey(last);
}

function dateLabel(day) {
  const date = dateFormat.format(asDate(day.date));
  if (!day.items.length) return date + (day.drinks.length ? '. Drinks only' : '. No foods logged');
  const { calories, sodium, protein } = day.nutrients;
  return [
    date,
    day.status === 'within' ? 'Within recorded limits' : 'Review recorded nutrition',
    'Calories ' + formatNutrientCoverage(calories, 'kcal', 0),
    'Sodium ' + formatNutrientCoverage(sodium, 'mg', 0),
    'Protein ' + formatNutrientCoverage(protein, 'g', 1),
  ].join('. ');
}

function Marker({ status }) {
  if (status === 'within') return <Check className="calendar-check" aria-hidden="true" />;
  if (status === 'review') return <span className="calendar-review" aria-hidden="true" />;
  if (status === 'drinks') return <Droplet className="calendar-drop" aria-hidden="true" />;
  return null;
}

export default function HistoryCalendar({ cells, reports, selectedDate, today, onSelect }) {
  const month = monthFormat.format(asDate(selectedDate));
  const counts = { within: 0, review: 0, drinks: 0, empty: 0 };
  for (const day of Object.values(reports)) counts[day.status]++;
  const logged = counts.within + counts.review + counts.drinks;
  const focusDate = useRef(null);

  function move(event) {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const date = asDate(selectedDate);
    const offsets = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7,
      Home: -date.getDay(), End: 6 - date.getDay() };
    let next;
    if (Object.hasOwn(offsets, event.key)) {
      date.setDate(date.getDate() + offsets[event.key]);
      next = localDateKey(date);
    } else if (event.key === 'PageUp' || event.key === 'PageDown') {
      next = shiftMonth(selectedDate, event.key === 'PageUp' ? -1 : 1);
    } else return;
    event.preventDefault();
    focusDate.current = next !== selectedDate && onSelect(next) ? next : null;
  }

  function restoreFocus(button) {
    if (button && focusDate.current === selectedDate) {
      focusDate.current = null;
      button.focus();
    }
  }

  return (
    <>
      <div className="history-month-controls">
        <div>
          <h2 aria-live="polite">{month}</h2>
          <span>{logged === 0 ? 'No entries this month' : `${logged} ${logged === 1 ? 'day' : 'days'} logged`}</span>
        </div>
        <button type="button" className="history-today-button" onClick={() => onSelect(today)}>Today</button>
        <button type="button" aria-label="Previous month" onClick={() => onSelect(shiftMonth(selectedDate, -1))}><ChevronLeft /></button>
        <button type="button" aria-label="Next month" onClick={() => onSelect(shiftMonth(selectedDate, 1))}><ChevronRight /></button>
      </div>
      <table className="history-calendar-grid" role="grid" aria-label={month} onKeyDown={move}>
        <thead>
          <tr>{weekdays.map(name => <th scope="col" key={name}>{name}</th>)}</tr>
        </thead>
        <tbody>
          {Array.from({ length: cells.length / 7 }, (_, week) => (
            <tr key={week}>
              {cells.slice(week * 7, week * 7 + 7).map((cell, column) => {
                if (!cell) return <td key={column} />;
                const day = reports[cell.dateKey];
                const selected = day.date === selectedDate;
                const label = dateLabel(day);
                return (
                  <td key={day.date} aria-selected={selected}>
                    <button className={selected ? 'history-calendar-day selected' : 'history-calendar-day'}
                      type="button" data-status={day.status} aria-label={label} title={label} aria-pressed={selected}
                      aria-current={day.date === today ? 'date' : undefined}
                      tabIndex={selected ? 0 : -1} ref={selected ? restoreFocus : null}
                      onClick={() => onSelect(day.date)}>
                      <b>{cell.day}</b>
                      <Marker status={day.status} />
                    </button>
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
      {logged > 0 && (
        <div className="history-calendar-legend" aria-label="Monthly summary" role="group">
          {counts.within > 0 && <span><Marker status="within" />Within limits ({counts.within})</span>}
          {counts.review > 0 && <span><Marker status="review" />Review ({counts.review})</span>}
          {counts.drinks > 0 && <span><Marker status="drinks" />Drinks only ({counts.drinks})</span>}
        </div>
      )}
    </>
  );
}
