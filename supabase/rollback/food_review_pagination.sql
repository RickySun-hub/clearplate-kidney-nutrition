-- After reverting the frontend, remove only the two read-only functions.
begin;
drop function if exists public.food_review_page(jsonb);
drop function if exists renalsync_private.food_review_page(jsonb);
notify pgrst, 'reload schema';
commit;
