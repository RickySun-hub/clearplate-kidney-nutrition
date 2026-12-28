-- Synthetic labels and accounts only. Run in disposable PostgreSQL.
begin;
insert into auth.users (id,email,email_confirmed_at) values
('71111111-1111-4111-8111-111111111111','submitter@example.invalid',now()),
('72222222-2222-4222-8222-222222222222','food-reviewer@example.invalid',now()),
('73333333-3333-4333-8333-333333333333','other@example.invalid',now());
insert into renalsync_private.rd_applications(user_id,email,name,institution,qualification,issuer,status,qualification_checked)
values ('72222222-2222-4222-8222-222222222222','food-reviewer@example.invalid','RD','Clinic','TEST','Institute','approved',true);
insert into renalsync_private.food_reviewers values ('72222222-2222-4222-8222-222222222222');
set local role anon;
do $$ begin
  if not public.cloud_healthcheck() then raise exception 'Health check failed'; end if;
  begin
    perform public.food_review_action('status','{}');
    raise exception 'Anonymous review access';
  exception when insufficient_privilege then null; end;
  begin
    perform public.journal_action('list','{}');
    raise exception 'Anonymous journal access';
  exception when insufficient_privilege then null; end;
end $$;
set local role authenticated;
do $$
declare
  label jsonb := '{"name":"Sample","brand":"","barcode":"012345678905","servingDescription":"1 cup","nutrients":{"protein":5,"sodium":null}}';
  patient text := '{"sub":"71111111-1111-4111-8111-111111111111"}';
  reviewer text := '{"sub":"72222222-2222-4222-8222-222222222222"}';
  other text := '{"sub":"73333333-3333-4333-8333-333333333333"}';
  draft jsonb; resubmit jsonb; result jsonb; catalog_id text; duplicate jsonb; i integer;
begin
  perform set_config('request.jwt.claims',patient,true);
  if public.food_review_action('status')->>'reviewer' <> 'false' then raise exception 'Unexpected reviewer'; end if;
  begin
    perform public.food_review_action('submit', jsonb_build_object('food',label || '{"barcode":"012345678901"}'));
    raise exception 'Invalid checksum accepted';
  exception when invalid_parameter_value then null; end;
  begin
    perform public.food_review_action('submit', jsonb_build_object('food',label || '{"nutrients":{"protein":-1}}'));
    raise exception 'Negative value accepted';
  exception when invalid_parameter_value then null; end;
  draft:=public.food_review_action('submit',jsonb_build_object('food',label,'photo','data:image/jpeg;base64,YQ=='));
  begin
    perform public.food_review_action('approve',draft || jsonb_build_object('food',label,'reason','Label'));
    raise exception 'Self approval allowed';
  exception when insufficient_privilege then null; end;
  perform set_config('request.jwt.claims',other,true);
  if public.food_review_action('list')<>'[]' or public.food_review_action('search','{"query":"Sample"}')<>'[]' then
    raise exception 'Unreviewed label visible'; end if;
  begin
    perform public.food_review_action('photo',draft);
    raise exception 'Unrelated reader saw a label photo';
  exception when insufficient_privilege then null; end;
  perform set_config('request.jwt.claims',reviewer,true);
  result:=public.food_review_action('list')->0;
  if (result ?| array['owner_id','photo','reviewed_by']) or result->>'hasPhoto'<>'true' then raise exception 'Unexpected list fields'; end if;
  if public.food_review_action('photo',draft)->>'photo' is distinct from 'data:image/jpeg;base64,YQ==' then raise exception 'Reviewer photo missing'; end if;
  perform public.food_review_action('needs-info',draft || '{"reason":"Confirm serving"}');
  perform set_config('request.jwt.claims',patient,true);
  if public.food_review_action('status')->>'needsInfo'<>'1' then raise exception 'Status missing'; end if;
  begin
    perform public.food_review_action('submit',draft || jsonb_build_object('food',label));
    raise exception 'Stale submission accepted';
  exception when serialization_failure then null; end;
  resubmit:=public.food_review_action('submit',draft || jsonb_build_object('version',2,'food',label));
  perform set_config('request.jwt.claims',reviewer,true);
  result:=public.food_review_action('approve',resubmit || jsonb_build_object('reason','Checked','food',label));
  catalog_id:=result->>'catalogId';
  if catalog_id is null then raise exception 'Missing catalog ID'; end if;
  begin
    perform public.food_review_action('reject',resubmit || '{"reason":"stale"}');
    raise exception 'Stale review accepted';
  exception when serialization_failure then null; end;
  perform set_config('request.jwt.claims',other,true);
  result:=public.food_review_action('search','{"query":"012345678905"}')->0;
  if result->>'id' is distinct from catalog_id or result ?| array['reviewed_by','owner_id','photo'] then raise exception 'Invalid public food'; end if;
  duplicate:=public.food_review_action('submit',jsonb_build_object('food',label));
  perform set_config('request.jwt.claims',reviewer,true);
  begin
    perform public.food_review_action('approve',duplicate || jsonb_build_object('reason','Checked','food',label));
    raise exception 'Duplicate barcode approved';
  exception when unique_violation then null; end;
  perform public.food_review_action('merge',duplicate || jsonb_build_object('reason','Duplicate','mergeId',catalog_id));
  duplicate:=public.food_review_action('submit',jsonb_build_object('food',label));
  begin
    perform public.food_review_action('reject',duplicate || '{"reason":"my label"}');
    raise exception 'Reviewer could decide on own submission';
  exception when insufficient_privilege then null; end;
  perform set_config('request.jwt.claims',patient,true);
  for i in 2..20 loop perform public.food_review_action('submit',jsonb_build_object('food',label)); end loop;
  begin
    perform public.food_review_action('submit',jsonb_build_object('food',label));
    raise exception 'Submission cap not enforced';
  exception when program_limit_exceeded then null; end;
  begin
    perform 1 from renalsync_private.food_submissions;
    raise exception 'Raw access to submissions';
  exception when insufficient_privilege then null; end;
end $$;
reset role;
do $$ begin
  if (select count(*) from renalsync_private.food_review_log) <> 26 then raise exception 'Unexpected review audit count'; end if;
end $$;
rollback;
