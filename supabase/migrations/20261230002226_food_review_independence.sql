-- Fresh installs already block self-review in the public implementation.
-- Earlier deployments delegate to a private function with different tables.
-- Patch only the audited definition, preserving its owner, grants, API and
-- unrelated behavior. Fingerprints ignore CRLF differences in SQL sources.
do $migration$
declare
  target regprocedure := to_regprocedure('renalsync_private.food_review_action(text,jsonb)');
  fingerprint text;
  definition text;
  anchor constant text := $match$ if not found or row.status not in ('pending','needs-info') or row.version<>$match$;
  guard constant text := $guard$ if found and row.owner_id=uid then raise exception 'Independent review required' using errcode='42501'; end if;$guard$ || chr(10);
begin
  if target is null then
    select md5(replace(prosrc,chr(13),'')) into fingerprint from pg_proc
      where oid=to_regprocedure('public.food_review_action(text,jsonb)');
    if fingerprint is distinct from '5b4100c870dffb837ba322e4ba17f4a7' then
      raise exception 'Unexpected food review installation. Check its existing decision guard.';
    end if;
    return;
  end if;

  select md5(replace(prosrc,chr(13),'')), pg_get_functiondef(oid)
    into fingerprint, definition from pg_proc where oid=target;
  if fingerprint='00728853136f34ec534d92c034391ee6' then return; end if;
  if fingerprint is distinct from '6348a443c0992235e36639b0be79d0d6' then
    raise exception 'Food review function changed. Refusing to overwrite it.';
  end if;

  -- Here the decision branch has verified the reviewer and locked the
  -- submission. Deny all four self-decisions before any catalog/audit write.
  -- Do not block an owner replying to a request for more information.
  execute replace(definition,anchor,guard||anchor);
  select md5(replace(prosrc,chr(13),'')) into fingerprint from pg_proc where oid=target;
  if fingerprint is distinct from '00728853136f34ec534d92c034391ee6' then
    raise exception 'Unexpected food review function after migration.';
  end if;
end $migration$;
