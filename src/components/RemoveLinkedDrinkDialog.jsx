import { useRef, useState } from 'react';
import useDialogFocus from '../hooks/useDialogFocus';
import { formatAmount } from '../utils/nutrition.js';

export default function RemoveLinkedDrinkDialog({ drink, onChoose, onClose }) {
  const saving = useRef(false);
  const [busy, setBusy] = useState(false);
  const ref = useDialogFocus(true, () => { if (!saving.current) onClose(); });
  async function choose(choice) {
    if (saving.current) return;
    saving.current = true;
    setBusy(true);
    try { await onChoose(choice); } finally { saving.current = false; setBusy(false); }
  }
  return <div className="modal-backdrop">
    <section className="modal edit-food-dialog" ref={ref} role="dialog" aria-modal="true" aria-labelledby="linked-drink-title" tabIndex={-1}>
      <h2 id="linked-drink-title">Keep the linked drink?</h2>
      <p>This food is linked to {drink.name} ({formatAmount(drink.amountMl, 2)} mL). Keep the volume as a separate drink or remove both records.</p>
      <footer>
        <button className="secondary-button" disabled={busy} onClick={onClose}>Cancel</button>
        <button className="secondary-button" disabled={busy} onClick={() => choose('remove')}>Remove both</button>
        <button className="primary-button" disabled={busy} onClick={() => choose('keep')}>Remove food and keep drink</button>
      </footer>
    </section>
  </div>;
}
