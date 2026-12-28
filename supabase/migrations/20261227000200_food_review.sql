-- A food reviewer needs both an approved current RD application and explicit
-- assignment. No staff member is provisioned by this migration.
create table renalsync_private.food_reviewers(
  user_id uuid primary key references auth.users(id) on delete cascade
);
create table renalsync_private.food_catalog(
  id uuid primary key default gen_random_uuid(),
  food jsonb not null,
  version integer not null default 1,
  reviewed_by uuid references auth.users(id) on delete set null,
  approved_at timestamptz not null default clock_timestamp()
);
create unique index reviewed_barcode on renalsync_private.food_catalog
  (lpad(food->>'barcode',14,'0')) where food->>'barcode'<>'';
create table renalsync_private.food_submissions(
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  food jsonb not null,
  photo text not null default '',
  status text not null default 'pending' check(status in ('pending','needs-info','rejected','merged','approved')),
  version integer not null default 1,
  review_note text not null default '',
  reviewed_by uuid references auth.users(id) on delete set null,
  catalog_id uuid references renalsync_private.food_catalog(id),
  created_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp()
);
create index food_by_owner on renalsync_private.food_submissions(owner_id,created_at desc);
create index food_queue on renalsync_private.food_submissions(updated_at) where status in ('pending','needs-info');
create table renalsync_private.food_review_log(
  submission_id uuid references renalsync_private.food_submissions(id) on delete cascade,
  version integer not null,
  actor_id uuid references auth.users(id) on delete set null,
  action text not null,
  reason text not null,
  food jsonb not null,
  created_at timestamptz not null default clock_timestamp(),
  primary key(submission_id,version)
);
alter table renalsync_private.food_reviewers enable row level security;
alter table renalsync_private.food_submissions enable row level security;
alter table renalsync_private.food_catalog enable row level security;
alter table renalsync_private.food_review_log enable row level security;
revoke all on renalsync_private.food_reviewers,renalsync_private.food_submissions,
  renalsync_private.food_catalog,renalsync_private.food_review_log from public,anon,authenticated;

create function renalsync_private.valid_label(food jsonb) returns boolean
language plpgsql immutable set search_path='' as $$
declare
  allowed constant text[] := array['calories','protein','sodium','potassium','phosphorus','carbs','fat','fiber','sugars','addedSugars','saturatedFat','cholesterol','calcium','magnesium','iron','zinc','selenium','vitaminA','vitaminC','vitaminD','vitaminE','vitaminK','thiamin','riboflavin','niacin','vitaminB6','folate','vitaminB12'];
  fields constant text[] := array['name','brand','barcode','servingDescription','nutrients'];
  code text := food->>'barcode';
  i integer; total integer := 0;
begin
  if jsonb_typeof(food) is distinct from 'object' or not (food ?& fields)
     or (food - fields)<>'{}' or octet_length(food::text)>12000
     or jsonb_typeof(food->'name')<>'string' or length(trim(food->>'name')) not between 1 and 150
     or jsonb_typeof(food->'servingDescription')<>'string' or length(trim(food->>'servingDescription')) not between 1 and 200
     or jsonb_typeof(food->'brand')<>'string' or length(food->>'brand')>150
     or jsonb_typeof(food->'barcode')<>'string' or jsonb_typeof(food->'nutrients')<>'object'
    then return false; end if;
  if code<>'' then
    if code !~ '^[0-9]+$' or length(code) not in (8,12,13,14) then return false; end if;
    for i in 1..length(code) loop
      total:=total+substr(code,i,1)::integer * case when (length(code)-i)%2=1 then 3 else 1 end;
    end loop;
    if total%10<>0 then return false; end if;
  end if;
  return not exists(select from jsonb_each(food->'nutrients') n
    where not (n.key=any(allowed)) or case jsonb_typeof(n.value)
      when 'null' then false when 'number' then n.value::numeric<0 or n.value::numeric>1e308 else true end);
end;
$$;
revoke all on function renalsync_private.valid_label(jsonb) from public,anon,authenticated;

create function public.food_review_action(action text,payload jsonb default '{}')
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  actor uuid := auth.uid();
  reviewer boolean;
  submitted jsonb := payload->'food';
  image text := coalesce(payload->>'photo','');
  note text := trim(coalesce(payload->>'reason',''));
  item renalsync_private.food_submissions%rowtype;
  chosen uuid;
  result jsonb;
  term text;
begin
  if actor is null or jsonb_typeof(payload) is distinct from 'object' then
    raise exception 'Authentication required' using errcode='42501';
  end if;
  reviewer:=exists(select from renalsync_private.food_reviewers where user_id=actor)
    and renalsync_private.approved_rd(actor);
  if action='status' then
    return jsonb_build_object('reviewer',reviewer,
      'needsInfo',(select count(*) from renalsync_private.food_submissions where owner_id=actor and status='needs-info'),
      'reviewed',(select count(*) from renalsync_private.food_submissions where owner_id=actor and status in ('approved','merged','rejected')),
      'pending',case when reviewer then (select count(*) from renalsync_private.food_submissions
        where owner_id<>actor and status in ('pending','needs-info')) else 0 end);
  elsif action='search' then
    term:=trim(payload->>'query');
    if term is null or length(term) not between 1 and 150 then raise exception 'Invalid search' using errcode='22023'; end if;
    return (select coalesce(jsonb_agg(to_jsonb(hit)),'[]') from (
      select c.id,c.version,c.food from renalsync_private.food_catalog c
        where strpos(lower(c.food->>'name'),lower(term))>0
           or (term ~ '^[0-9]{8,14}$' and c.food->>'barcode'<>'' and lpad(c.food->>'barcode',14,'0')=lpad(term,14,'0'))
        order by c.approved_at desc limit 30
    ) hit);
  elsif action='list' then
    -- Do not return owner identities, label photos or account information.
    return (select coalesce(jsonb_agg(to_jsonb(row_data)),'[]') from (
      select s.id,s.version,s.food,s.status,s.review_note,s.catalog_id,s.updated_at,(s.photo<>'') as "hasPhoto"
      from renalsync_private.food_submissions s
      where case when reviewer then s.status in ('pending','needs-info') and s.owner_id<>actor else s.owner_id=actor end
      order by case when reviewer then s.updated_at end asc,s.updated_at desc,s.id limit 100
    ) row_data);
  elsif action='photo' then
    select * into item from renalsync_private.food_submissions s where s.id=(payload->>'id')::uuid
      and s.version=(payload->>'version')::integer
      and (s.owner_id=actor or (reviewer and s.status in ('pending','needs-info')));
    if not found then raise exception 'Submission unavailable' using errcode='42501'; end if;
    return jsonb_build_object('photo',item.photo);
  elsif action='submit' then
    if not renalsync_private.valid_label(submitted) or length(image)>480000
       or (image<>'' and image !~ '^data:image/(jpeg|png|webp);base64,[A-Za-z0-9+/]+={0,2}$') then
      raise exception 'Invalid label or photo' using errcode='22023';
    end if;
    if payload->>'id' is null then
      -- Serialize the daily count for simultaneous submissions by one user.
      perform 1 from auth.users where id=actor for update;
      if (select count(*) from renalsync_private.food_submissions where owner_id=actor and created_at>now()-interval '1 day')>=20
        then raise exception 'Daily submission limit' using errcode='54000'; end if;
      insert into renalsync_private.food_submissions(owner_id,food,photo)
        values(actor,submitted,image) returning * into item;
    else
      select * into item from renalsync_private.food_submissions where id=(payload->>'id')::uuid and owner_id=actor for update;
      if not found then raise exception 'Submission unavailable' using errcode='42501'; end if;
      if item.status<>'needs-info' or item.version is distinct from (payload->>'version')::integer then
        raise exception 'Submission changed' using errcode='40001'; end if;
      update renalsync_private.food_submissions set food=submitted,photo=image,status='pending',version=version+1,
        updated_at=clock_timestamp() where id=item.id returning * into item;
    end if;
    note:='';
  elsif action in ('approve','reject','needs-info','merge') and reviewer then
    select * into item from renalsync_private.food_submissions where id=(payload->>'id')::uuid for update;
    if not found or item.owner_id=actor then raise exception 'Independent review required' using errcode='42501'; end if;
    if item.status not in ('pending','needs-info') or item.version is distinct from (payload->>'version')::integer
      then raise exception 'Submission changed' using errcode='40001'; end if;
    if length(note) not between 1 and 1000 then raise exception 'Enter a review note' using errcode='22023'; end if;
    if action='approve' then
      if not renalsync_private.valid_label(submitted) or not exists(
        select from jsonb_each(submitted->'nutrients') n where jsonb_typeof(n.value)='number'
      ) then raise exception 'Reviewed nutrients required' using errcode='22023'; end if;
      insert into renalsync_private.food_catalog(food,reviewed_by) values(submitted,actor) returning id into chosen;
    elsif action='merge' then
      select id into chosen from renalsync_private.food_catalog where id=(payload->>'mergeId')::uuid;
      if not found then raise exception 'Missing merge target' using errcode='22023'; end if;
    end if;
    update renalsync_private.food_submissions set
      status=case action when 'approve' then 'approved' when 'merge' then 'merged' when 'reject' then 'rejected' else 'needs-info' end,
      food=case when action='approve' then submitted else food end,review_note=note,reviewed_by=actor,catalog_id=chosen,
      version=version+1,updated_at=clock_timestamp() where id=item.id returning * into item;
  else raise exception 'Food review unavailable' using errcode='42501';
  end if;
  insert into renalsync_private.food_review_log(submission_id,version,actor_id,action,reason,food)
    values(item.id,item.version,actor,action,note,item.food);
  return jsonb_build_object('id',item.id,'status',item.status,'version',item.version,'catalogId',item.catalog_id);
end;
$$;
revoke all on function public.food_review_action(text,jsonb) from public,anon,authenticated;
grant execute on function public.food_review_action(text,jsonb) to authenticated;
notify pgrst,'reload schema';
