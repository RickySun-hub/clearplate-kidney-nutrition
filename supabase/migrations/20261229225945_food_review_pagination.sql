-- Additive, read-only companion to food_review_action. Old clients still use
-- list/status. Never include owner identifiers, reviewers or images in pages.
create function renalsync_private.food_review_page(payload jsonb)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  reviewer boolean;
  queue text := coalesce(payload->>'queue','auto');
  cursor_at timestamptz := (payload->'after'->>'updated_at')::timestamptz;
  cursor_id uuid := (payload->'after'->>'id')::uuid;
  counts jsonb;
  items jsonb;
begin
  if actor is null then raise exception 'Authentication required' using errcode='42501'; end if;
  if jsonb_typeof(payload) is distinct from 'object'
    or queue not in ('auto','mine','reply','reviewed','pending','waiting')
    or (cursor_at is null) <> (cursor_id is null)
    or (queue='auto' and cursor_at is not null) then
    raise exception 'Invalid page' using errcode='22023';
  end if;
  reviewer := exists(select from renalsync_private.food_reviewers where user_id=actor)
    and renalsync_private.approved_rd(actor);
  if queue in ('pending','waiting') and not reviewer then
    raise exception 'Reviewer required' using errcode='42501';
  end if;
  select jsonb_build_object(
    'mine',count(*) filter(where owner_id=actor),
    'reply',count(*) filter(where owner_id=actor and status='needs-info'),
    'reviewed',count(*) filter(where owner_id=actor and status in ('approved','merged','rejected')),
    'pending',count(*) filter(where owner_id<>actor and status='pending'),
    'waiting',count(*) filter(where owner_id<>actor and status='needs-info'))
  into counts from renalsync_private.food_submissions
  where owner_id=actor or (reviewer and status in ('pending','needs-info'));
  if queue='auto' then
    queue := case when (counts->>'reply')::bigint>0 then 'reply'
      when reviewer and (counts->>'pending')::bigint>0 then 'pending'
      when reviewer and (counts->>'waiting')::bigint>0 then 'waiting'
      when reviewer and (counts->>'mine')::bigint=0 then 'pending'
      else 'mine' end;
  end if;

  -- Use a unique tie-breaker and the exact server timestamp (including
  -- microseconds). A decision on the previous page cannot shift the cursor.
  select coalesce(jsonb_agg(to_jsonb(hit) order by
    case when queue in ('pending','waiting') then hit.updated_at end asc,
    hit.updated_at desc, hit.id asc),'[]'::jsonb) into items
  from (
    select s.id,s.version,s.food,s.status,s.review_note,s.catalog_id,s.updated_at,
      (s.photo<>'') as "hasPhoto"
    from renalsync_private.food_submissions s
    where case queue
      when 'mine' then s.owner_id=actor
      when 'reply' then s.owner_id=actor and s.status='needs-info'
      when 'reviewed' then s.owner_id=actor and s.status in ('approved','merged','rejected')
      when 'pending' then reviewer and s.owner_id<>actor and s.status='pending'
      when 'waiting' then reviewer and s.owner_id<>actor and s.status='needs-info'
    end and (cursor_at is null
      or (s.updated_at=cursor_at and s.id>cursor_id)
      or case when queue in ('pending','waiting')
        then s.updated_at>cursor_at else s.updated_at<cursor_at end)
    order by case when queue in ('pending','waiting') then s.updated_at end asc,
      s.updated_at desc,s.id asc limit 51
  ) hit;
  return jsonb_build_object('reviewer',reviewer,'counts',counts,'queue',queue,
    'rows',items - 50,
    'next',case when jsonb_array_length(items)>50 then
      jsonb_build_object('updated_at',items->49->'updated_at','id',items->49->'id') end);
end $$;
revoke all on function renalsync_private.food_review_page(jsonb) from public,anon,authenticated;
grant execute on function renalsync_private.food_review_page(jsonb) to authenticated;

-- Bind the implementation at creation time without opening the private schema.
create function public.food_review_page(payload jsonb default '{}')
returns jsonb language sql stable security invoker set search_path=''
begin atomic
  select renalsync_private.food_review_page(payload);
end;
revoke all on function public.food_review_page(jsonb) from public,anon,authenticated;
grant execute on function public.food_review_page(jsonb) to authenticated;
notify pgrst, 'reload schema';
