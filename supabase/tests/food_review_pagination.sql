-- Roll back all fixtures. No external accounts or label photos.
begin;
insert into auth.users(id,email,email_confirmed_at)
select ('a4000000-1111-4111-8111-11111111111'||n)::uuid,'queue'||n||'@example.invalid',now()
from generate_series(1,3) n;
insert into renalsync_private.rd_applications(user_id,email,name,institution,qualification,issuer,status,qualification_checked)
values('a4000000-1111-4111-8111-111111111112','queue2@example.invalid','RD','Test','Test','Test','approved',true);
insert into renalsync_private.food_reviewers values ('a4000000-1111-4111-8111-111111111112');
insert into renalsync_private.food_submissions(owner_id,food,status,updated_at)
select 'a4000000-1111-4111-8111-111111111111',jsonb_build_object('name','Sample '||n),
  case when n<=100 then 'needs-info' else 'pending' end,
  '2026-01-01'::timestamptz+(n/60)*interval '1 day'
from generate_series(1,201) n;
insert into renalsync_private.food_submissions(owner_id,food,status)
values('a4000000-1111-4111-8111-111111111112','{"name":"My label"}','needs-info');
set local role anon;
do $$ begin
  perform public.food_review_page();
  raise exception 'Anonymous read';
exception when insufficient_privilege then null; end $$;
set local role authenticated;
do $$
declare
  owner text := '{"sub":"a4000000-1111-4111-8111-111111111111"}';
  reviewer text := '{"sub":"a4000000-1111-4111-8111-111111111112"}';
  page jsonb; seen uuid[]; q text; item jsonb;
begin
  perform set_config('request.jwt.claims',owner,true);
  if public.food_review_page()->>'queue'<>'reply' then raise exception 'Needs reply hidden'; end if;
  begin
    perform public.food_review_page('{"queue":"pending"}');
    raise exception 'Reviewer role required';
  exception when insufficient_privilege then null; end;
  foreach q in array array['mine','reply','reviewed','waiting','pending'] loop
    perform set_config('request.jwt.claims',case when q in ('pending','waiting') then reviewer else owner end,true);
    seen:='{}';
    page:=public.food_review_page(jsonb_build_object('queue',q));
    loop
      if jsonb_array_length(page->'rows')>50 then raise exception 'Unbounded page'; end if;
      for item in select jsonb_array_elements(page->'rows') loop
        if item ?| array['owner_id','photo','reviewed_by'] or (item->>'id')::uuid=any(seen)
          then raise exception 'Unexpected row'; end if;
        seen:=array_append(seen,(item->>'id')::uuid);
      end loop;
      exit when page->'next'='null';
      page:=public.food_review_page(jsonb_build_object('queue',q,'after',page->'next'));
    end loop;
    if cardinality(seen)<>(page->'counts'->>q)::int or cardinality(seen)<>
      (case q when 'mine' then 201 when 'reply' then 100 when 'waiting' then 100 when 'pending' then 101 else 0 end)
      then raise exception 'Incomplete queue %',q; end if;
  end loop;
  page:=public.food_review_page();
  if page->>'queue'<>'reply' or page->'rows'->0->'food'->>'name'<>'My label'
    then raise exception 'Reviewer cannot find own label'; end if;
  begin
    perform public.food_review_action('reject',(page->'rows'->0)||'{"reason":"Own label"}'::jsonb);
    raise exception 'Self-review permitted';
  exception when insufficient_privilege then null; end;
end $$;
-- Exercise exact boundaries of the old list and the new cursor.
reset role;
do $$
declare
  n integer; prior integer := 0; seen uuid[]; item jsonb; page jsonb;
begin
  perform set_config('request.jwt.claims','{"sub":"a4000000-1111-4111-8111-111111111113"}',true);
  foreach n in array array[99,100,101,200] loop
    insert into renalsync_private.food_submissions(owner_id,food,status,updated_at)
    select 'a4000000-1111-4111-8111-111111111113',jsonb_build_object('name','Boundary '||i),
      'pending', '2026-01-01 12:00:00.123456+00'::timestamptz
    from generate_series(prior+1,n) i;
    prior := n;
    seen := '{}';
    page := public.food_review_page('{"queue":"mine"}');
    loop
      for item in select jsonb_array_elements(page->'rows') loop
        if (item->>'id')::uuid=any(seen) then raise exception 'Duplicate at %', n; end if;
        seen := array_append(seen,(item->>'id')::uuid);
      end loop;
      exit when page->'next'='null';
      page := public.food_review_page(jsonb_build_object('queue','mine','after',page->'next'));
    end loop;
    if cardinality(seen)<>n then raise exception 'Incomplete page at %',n; end if;
  end loop;
end $$;
rollback;
