import { visibleRefresh } from '../utils/visibleRefresh.js';
import {useEffect,useState} from 'react';
import { foodReviewUpdateCount } from '../utils/foodReviewUpdates.js';
import './workspace-navigation.css';
export default function FoodReviewNotice({client,onOpen}){
 const [status,setStatus]=useState(null),[error,setError]=useState(false);
 useEffect(()=>{
  let alive = true;
  setStatus(null);
  setError(false);
  async function refresh() {
    try {
      const next = await client.foodReview('status');
      if (alive) { setStatus(next); setError(false); }
    } catch {
      if (alive) { setStatus(null); setError(true); }
    }
  }
  const stop = visibleRefresh(refresh, 60000, { events: ['food-review-updated'] });
  return () => { alive = false; stop(); };
 },[client]);
 const count=foodReviewUpdateCount(status);
 return <aside className="food-review-entry" aria-label="Food review updates">
  <button type="button" className="food-review-entry-link" onClick={onOpen}>Food submissions{count>0&&<span className="food-review-count" aria-label={`${count} food review updates`}>{count}</span>}</button>
  <details className="food-review-entry-details"><summary>{error?'Updates unavailable':'Updates'}</summary><p role="status">{error?'Review updates unavailable. Open submissions to retry.':status?`${status.needsInfo||0} of your submissions need more information · ${status.reviewed||0} reviewed submissions.${status.reviewer?` ${status.pending||0} in the review queue, including requests for more information.`:''} Updated every minute while this page is visible.`:'Checking food review updates…'}</p></details>
 </aside>;
}
