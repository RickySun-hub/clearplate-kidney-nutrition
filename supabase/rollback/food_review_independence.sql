-- Explicit rollback only for the reviewed legacy implementation.
-- The current single-function schema already enforces independent review.
begin;
do $migration$
declare
  target regprocedure := to_regprocedure('renalsync_private.food_review_action(text,jsonb)');
  fingerprint text;
  definition text;
  anchor constant text := $match$ if not found or row.status not in ('pending','needs-info') or row.version<>$match$;
  guard constant text := $guard$ if found and row.owner_id=uid then raise exception 'Independent review required' using errcode='42501'; end if;$guard$ || chr(10);
begin
  if target is null then
    return;
  end if;

  select md5(replace(prosrc,chr(13),'')), pg_get_functiondef(oid)
    into fingerprint, definition from pg_proc where oid=target;
  if fingerprint='6348a443c0992235e36639b0be79d0d6' then return; end if;
  if fingerprint is distinct from '00728853136f34ec534d92c034391ee6' then
    raise exception 'Food review function changed. Refusing to overwrite it.';
  end if;

  execute replace(definition,guard||anchor,anchor);
  select md5(replace(prosrc,chr(13),'')) into fingerprint from pg_proc where oid=target;
  if fingerprint is distinct from '6348a443c0992235e36639b0be79d0d6' then
    raise exception 'Unexpected food review function after rollback.';
  end if;
end $migration$;
commit;
