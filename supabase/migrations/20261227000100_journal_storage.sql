-- Additive setup. No existing record is rewritten by this migration.
-- A user switches formats only on a version-checked journal_action('save').
-- The public row is the single lock and revision for both storage formats.
create table renalsync_private.journal_headers (
  owner_id uuid primary key references public.care_records(owner_id) on delete cascade,
  entry_order jsonb not null check (jsonb_typeof(entry_order) = 'array' and jsonb_array_length(entry_order) <= 100000),
  library jsonb not null check (
    jsonb_typeof(library) = 'object' and library ?& array['customRecipes','customRecipeDetails']
    and jsonb_typeof(library->'customRecipes') = 'array' and jsonb_array_length(library->'customRecipes') <= 500
    and jsonb_typeof(library->'customRecipeDetails') = 'object' and octet_length(library::text) <= 5000000
  )
);
create table renalsync_private.journal_days (
  owner_id uuid not null references renalsync_private.journal_headers(owner_id) on delete cascade,
  day_key date not null,
  document jsonb not null check (
    jsonb_typeof(document) = 'object' and document ? 'entries' and jsonb_typeof(document->'entries') = 'array'
    and (not (document ? 'day') or jsonb_typeof(document->'day') in ('object','null'))
  ),
  byte_count integer generated always as (octet_length(document::text)) stored check (byte_count <= 2000000),
  item_count integer generated always as (jsonb_array_length(document->'entries')) stored,
  primary key(owner_id,day_key)
);
alter table renalsync_private.journal_headers enable row level security;
alter table renalsync_private.journal_days enable row level security;
revoke all on renalsync_private.journal_headers,renalsync_private.journal_days from public,anon,authenticated;

-- Old clients may not insert a format marker, delete a converted journal,
-- or overwrite it with a stale single-document save.
create policy journal_legacy_insert on public.care_records as restrictive for insert to authenticated
  with check (not (record ? 'storageVersion'));
create policy journal_legacy_update on public.care_records as restrictive for update to authenticated
  using (not (record ? 'storageVersion')) with check (not (record ? 'storageVersion'));
create policy journal_legacy_delete on public.care_records as restrictive for delete to authenticated
  using (not (record ? 'storageVersion'));

-- Readers of unconverted accounts must use the projected RPC when a private
-- recipe collection is present. The owner can still read and upgrade it.
alter policy care_records_read on public.care_records using (
  owner_id=(select auth.uid()) or (
    renalsync_private.can_review_patient(owner_id)
    and coalesce(record->'customRecipes','[]'::jsonb) = '[]'::jsonb
    and coalesce(record->'customRecipeDetails','{}'::jsonb) = '{}'::jsonb
  )
);

create function public.journal_action(action text, payload jsonb default '{}')
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  target uuid := coalesce((payload->>'owner')::uuid,actor);
  anchor public.care_records%rowtype;
  header renalsync_private.journal_headers%rowtype;
  expected timestamptz := (payload->>'version')::timestamptz;
  stamp timestamptz;
  patch jsonb := payload->'patch';
  part record;
  result jsonb;
  initial boolean;
  new_profile jsonb;
begin
  if actor is null or jsonb_typeof(payload) is distinct from 'object' then
    raise exception 'Sign in required' using errcode='42501';
  end if;
  if action='list' then
    select coalesce(jsonb_agg(jsonb_build_object(
      'owner_id',c.owner_id,'updated_at',c.updated_at,
      'profile',jsonb_build_object('name',left(c.record->'profile'->>'name',200)))
      order by c.updated_at desc),'[]') into result
    from public.care_grants g join public.care_records c on c.owner_id=g.owner_id
    where g.reader_id=actor and c.owner_id<>actor and renalsync_private.can_review_patient(c.owner_id);
    return result;
  end if;
  if action='save' then
    if target<>actor then raise exception 'Owner required' using errcode='42501'; end if;
    if jsonb_typeof(patch) is distinct from 'object' or jsonb_typeof(patch->'days') is distinct from 'object'
      or (patch - array['profile','order','library','days']) <> '{}' then
      raise exception 'Invalid journal patch' using errcode='22023';
    end if;
    if expected is null then
      insert into public.care_records(owner_id,record) values(actor,'{"profile":{},"entries":[],"dayRecords":{}}')
        on conflict do nothing returning * into anchor;
      if not found then return '{"conflict":true}'; end if;
    else
      select * into anchor from public.care_records where owner_id=actor for update;
      if not found or anchor.updated_at is distinct from expected then return '{"conflict":true}'; end if;
    end if;
    initial := not (anchor.record ? 'storageVersion');
    if initial and not (patch ?& array['profile','order','library']) then
      raise exception 'Complete initial journal required' using errcode='22023';
    end if;
    new_profile := coalesce(patch->'profile',anchor.record->'profile');
    if jsonb_typeof(new_profile) is distinct from 'object' then
      raise exception 'Invalid profile' using errcode='22023';
    end if;
    if initial then
      insert into renalsync_private.journal_headers(owner_id,entry_order,library)
        values(actor,patch->'order',patch->'library') returning * into header;
    else
      select * into strict header from renalsync_private.journal_headers where owner_id=actor;
      if patch ?| array['order','library'] then
        update renalsync_private.journal_headers
           set entry_order=coalesce(patch->'order',entry_order),library=coalesce(patch->'library',library)
         where owner_id=actor returning * into header;
      end if;
    end if;
    for part in select * from jsonb_each(patch->'days') loop
      if part.key !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' or to_char(part.key::date,'YYYY-MM-DD')<>part.key then
        raise exception 'Invalid day' using errcode='22023';
      end if;
      if part.value='null'::jsonb then
        delete from renalsync_private.journal_days where owner_id=actor and day_key=part.key::date;
      else
        if exists(select from jsonb_array_elements(part.value->'entries') e
           where (e->>'date') is distinct from part.key or jsonb_typeof(e) <> 'object') then
          raise exception 'Entry assigned to wrong day' using errcode='22023';
        end if;
        insert into renalsync_private.journal_days(owner_id,day_key,document) values(actor,part.key::date,part.value)
          on conflict(owner_id,day_key) do update set document=excluded.document;
      end if;
    end loop;
    -- Reject incomplete or reordered partitions atomically. Do not read or
    -- decompress old meal documents to validate the day counts.
    if exists(select from jsonb_array_elements(header.entry_order) r where
        jsonb_typeof(r)<>'array' or jsonb_array_length(r)<>2
        or jsonb_typeof(r->0)<>'string' or jsonb_typeof(r->1)<>'number'
        or (r->>0) !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' or (r->>1) !~ '^[1-9][0-9]{0,5}$')
      or exists(
        with expected_counts as (
          select r->>0 as key,sum((r->>1)::integer) as amount from jsonb_array_elements(header.entry_order) r group by r->>0
        ), actual_counts as (
          select to_char(day_key,'YYYY-MM-DD') as key,item_count as amount
          from renalsync_private.journal_days where owner_id=actor and item_count>0
        )
        select from expected_counts e full join actual_counts a using(key) where e.amount is distinct from a.amount
      ) or (select count(*)>36525 or coalesce(sum(item_count),0)>100000 from renalsync_private.journal_days where owner_id=actor)
      then raise exception 'Journal order mismatch' using errcode='22023';
    end if;
    stamp := greatest(clock_timestamp(),anchor.updated_at+interval '1 microsecond');
    update public.care_records set updated_at=stamp,
      record=jsonb_build_object('profile',new_profile,'storageVersion',2,'entries','[]'::jsonb,'dayRecords','{}'::jsonb)
      where owner_id=actor;
    return jsonb_build_object('owner_id',actor,'updated_at',stamp,'storageVersion',2);
  end if;

  if action not in ('own','read','days') or action is null then
    raise exception 'Invalid journal action' using errcode='22023';
  end if;
  if target<>actor and (action='own' or not renalsync_private.can_review_patient(target)) then
    raise exception 'Journal unavailable' using errcode='42501';
  end if;
  select * into anchor from public.care_records where owner_id=target for share;
  if not found then return null; end if;
  result := jsonb_build_object('owner_id',target,'updated_at',anchor.updated_at);
  if not (anchor.record ? 'storageVersion') then
    if action='days' then return '{"conflict":true}'; end if;
    return result || jsonb_build_object('record',case when actor=target then anchor.record
      else anchor.record - 'customRecipes' - 'customRecipeDetails' end);
  end if;
  if action='days' then
    if expected is distinct from anchor.updated_at then return '{"conflict":true}'; end if;
    if jsonb_typeof(payload->'dates') is distinct from 'array' or jsonb_array_length(payload->'dates') not between 1 and 64 then
      raise exception 'Invalid day request' using errcode='22023';
    end if;
    return result || jsonb_build_object('days',(select coalesce(jsonb_object_agg(to_char(day_key,'YYYY-MM-DD'),document),'{}')
      from renalsync_private.journal_days where owner_id=target
        and day_key in (select value::date from jsonb_array_elements_text(payload->'dates'))));
  end if;
  select * into strict header from renalsync_private.journal_headers where owner_id=target;
  result := result || jsonb_build_object('storageVersion',2,'profile',anchor.record->'profile','order',header.entry_order,
    'sizes',(select coalesce(jsonb_object_agg(to_char(day_key,'YYYY-MM-DD'),byte_count),'{}')
      from renalsync_private.journal_days where owner_id=target));
  if actor=target then result := result || jsonb_build_object('library',header.library); end if;
  return result;
end;
$$;
revoke all on function public.journal_action(text,jsonb) from public,anon,authenticated;
grant execute on function public.journal_action(text,jsonb) to authenticated;

create or replace function public.cloud_healthcheck() returns boolean
language sql stable security invoker set search_path='' as $$ select true $$;
revoke all on function public.cloud_healthcheck() from public;
grant execute on function public.cloud_healthcheck() to anon,authenticated;
notify pgrst,'reload schema';
