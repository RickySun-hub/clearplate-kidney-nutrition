-- Run against a disposable Supabase database after migrations. All fixtures roll back.
begin;
insert into auth.users(id) values
 ('11111111-1111-4111-8111-111111111111'),
 ('22222222-2222-4222-8222-222222222222'),
 ('33333333-3333-4333-8333-333333333333');
update auth.users set email_confirmed_at=now(), email=case id
 when '11111111-1111-4111-8111-111111111111' then 'patient@example.invalid'
 when '22222222-2222-4222-8222-222222222222' then 'rd@example.invalid' else 'reviewer@example.invalid' end
 where id in ('11111111-1111-4111-8111-111111111111','22222222-2222-4222-8222-222222222222','33333333-3333-4333-8333-333333333333');
insert into renalsync_private.rd_reviewers values ('33333333-3333-4333-8333-333333333333');
set local role authenticated;
set local request.jwt.claims = '{"sub":"11111111-1111-4111-8111-111111111111","role":"authenticated"}';
insert into public.care_records(owner_id,record) values ('11111111-1111-4111-8111-111111111111','{"profile":{},"entries":[],"dayRecords":{}}');
do $$ begin
  insert into public.care_grants(owner_id,reader_id) values ('11111111-1111-4111-8111-111111111111','22222222-2222-4222-8222-222222222222');
  raise exception 'Direct grant was allowed';
exception when insufficient_privilege then null; end $$;
set local request.jwt.claims = '{"sub":"22222222-2222-4222-8222-222222222222","role":"authenticated"}';
do $$ begin
  perform public.care_invitation_action('create','{"email":"patient@example.invalid","readerName":"Untrusted"}');
  raise exception 'Unexpected permission';
exception when insufficient_privilege or invalid_parameter_value then null; end $$;
do $$ begin
 if public.rd_access_action('status')->'application' is distinct from 'null'::jsonb then
   raise exception 'New account incorrectly has an application';
 end if;
end $$;
select public.rd_access_action('submit','{"name":"Local RD","qualification":"TEST","institution":"Clinic","issuer":"Example"}');
do $$ begin
  perform public.care_invitation_action('create','{"email":"patient@example.invalid","readerName":"Untrusted"}');
  raise exception 'Unexpected permission';
exception when insufficient_privilege or invalid_parameter_value then null; end $$;
do $$ begin
  perform public.rd_access_action('decide','{"userId":"22222222-2222-4222-8222-222222222222","version":1,"reason":"Synthetic review","qualificationChecked":true,"status":"approved"}');
  raise exception 'Unexpected permission';
exception when insufficient_privilege or invalid_parameter_value then null; end $$;
set local request.jwt.claims = '{"sub":"33333333-3333-4333-8333-333333333333","role":"authenticated"}';
do $$ begin
  perform public.rd_access_action('decide','{"userId":"22222222-2222-4222-8222-222222222222","version":1,"reason":"Synthetic review","qualificationChecked":false,"status":"approved"}');
  raise exception 'Unexpected permission';
exception when insufficient_privilege or invalid_parameter_value then null; end $$;
select public.rd_access_action('decide','{"userId":"22222222-2222-4222-8222-222222222222","version":1,"reason":"Synthetic review","qualificationChecked":true,"status":"approved"}');
do $$ begin
  perform public.rd_access_action('decide','{"userId":"22222222-2222-4222-8222-222222222222","version":1,"reason":"Synthetic review","qualificationChecked":true,"status":"revoked"}');
  raise exception 'Unexpected permission';
exception when insufficient_privilege or invalid_parameter_value then null; end $$;
set local request.jwt.claims = '{"sub":"22222222-2222-4222-8222-222222222222","role":"authenticated"}';
select set_config('test.invite',(public.care_invitation_action('create','{"email":"patient@example.invalid","readerName":"Untrusted"}'))->>'id',true);
do $$ begin
  if exists(select from public.care_records) then raise exception 'Approval without consent'; end if;
  if public.care_invitation_action('list')->0->>'reader_name' is distinct from 'Local RD' then raise exception 'Wrong name'; end if;
end $$;
set local request.jwt.claims = '{"sub":"33333333-3333-4333-8333-333333333333","role":"authenticated"}';
do $$ begin
  perform public.care_invitation_action('accept',jsonb_build_object('id',current_setting('test.invite'),'consent',true));
  raise exception 'Unexpected permission';
exception when insufficient_privilege or invalid_parameter_value then null; end $$;
set local request.jwt.claims = '{"sub":"11111111-1111-4111-8111-111111111111","role":"authenticated"}';
do $$ begin
  perform public.care_invitation_action('accept',jsonb_build_object('id',current_setting('test.invite'),'consent',false));
  raise exception 'Unexpected permission';
exception when insufficient_privilege or invalid_parameter_value then null; end $$;
select public.care_invitation_action('accept',jsonb_build_object('id',current_setting('test.invite'),'consent',true));
select public.care_invitation_action('accept',jsonb_build_object('id',current_setting('test.invite'),'consent',true));
do $$ begin
 if (select count(*) from public.care_records) <> 1 then raise exception 'Owner cannot read own record'; end if;
 update public.care_records set updated_at = now();
 if not found then raise exception 'Owner update failed'; end if;
 begin
  update public.care_records set owner_id = '33333333-3333-4333-8333-333333333333';
  raise exception 'Owner reassignment was allowed';
 exception when insufficient_privilege then null; end;
end $$;
set local request.jwt.claims = '{"sub":"22222222-2222-4222-8222-222222222222","role":"authenticated"}';
do $$ begin
 if (select count(*) from public.care_records) <> 1 then raise exception 'Granted reader cannot read'; end if;
 begin
  insert into public.care_records(owner_id,record) values ('11111111-1111-4111-8111-111111111111','{"profile":{},"entries":[],"dayRecords":{}}');
  raise exception 'Reader insertion into owner record was allowed';
 exception when insufficient_privilege then null; end;
 update public.care_records set record = '{"profile":{},"entries":[],"dayRecords":{}}';
 if found then raise exception 'Reader write was allowed'; end if;
 delete from public.care_records;
 if found then raise exception 'Reader delete was allowed'; end if;
 delete from public.care_grants;
 if found then raise exception 'Reader revoked owner permission'; end if;
 begin
  insert into public.care_grants(owner_id,reader_id) values ('11111111-1111-4111-8111-111111111111','33333333-3333-4333-8333-333333333333');
  raise exception 'Reader granted another reader';
 exception when insufficient_privilege then null; end;
end $$;
set local request.jwt.claims = '{"sub":"33333333-3333-4333-8333-333333333333","role":"authenticated"}';
do $$ begin
 if exists(select 1 from public.care_records) then raise exception 'Unrelated account saw a record'; end if;
 if exists(select 1 from public.care_grants) then raise exception 'Unrelated account saw grants'; end if;
end $$;
set local request.jwt.claims = '{"sub":"33333333-3333-4333-8333-333333333333","role":"authenticated"}';
select public.rd_access_action('decide','{"userId":"22222222-2222-4222-8222-222222222222","version":2,"reason":"Synthetic review","qualificationChecked":true,"status":"suspended"}');
set local request.jwt.claims = '{"sub":"22222222-2222-4222-8222-222222222222","role":"authenticated"}';
do $$ begin
  perform public.care_invitation_action('create','{"email":"patient@example.invalid","readerName":"Untrusted"}');
  raise exception 'Unexpected permission';
exception when insufficient_privilege or invalid_parameter_value then null; end $$;
do $$ begin
  if exists(select from public.care_records) then raise exception 'Suspended reader saw a record'; end if;
end $$;
set local request.jwt.claims = '{"sub":"33333333-3333-4333-8333-333333333333","role":"authenticated"}';
select public.rd_access_action('decide','{"userId":"22222222-2222-4222-8222-222222222222","version":3,"reason":"Synthetic review","qualificationChecked":true,"status":"approved"}');
set local request.jwt.claims = '{"sub":"11111111-1111-4111-8111-111111111111","role":"authenticated"}';
delete from public.care_grants;
do $$ begin
  perform public.care_invitation_action('accept',jsonb_build_object('id',current_setting('test.invite'),'consent',true));
  raise exception 'Unexpected permission';
exception when insufficient_privilege or invalid_parameter_value then null; end $$;
set local request.jwt.claims = '{"sub":"22222222-2222-4222-8222-222222222222","role":"authenticated"}';
do $$ begin
 if exists(select 1 from public.care_records) then raise exception 'Revoked reader still saw record'; end if;
end $$;
set local request.jwt.claims = '{"sub":"11111111-1111-4111-8111-111111111111","role":"authenticated"}';
do $$ begin
 delete from public.care_records;
 if not found then raise exception 'Owner delete failed'; end if;
end $$;
set local request.jwt.claims = '{"sub":"22222222-2222-4222-8222-222222222222","role":"authenticated"}';
select set_config('test.expired',(public.care_invitation_action('create','{"email":"patient@example.invalid"}'))->>'id',true);
reset role;
update renalsync_private.care_invitations set expires_at=now()-interval '1 day'
 where id=current_setting('test.expired')::uuid;
set local role authenticated;
set local request.jwt.claims = '{"sub":"11111111-1111-4111-8111-111111111111","role":"authenticated"}';
do $$ begin
  perform public.care_invitation_action('accept',jsonb_build_object('id',current_setting('test.expired'),'consent',true));
  raise exception 'Expired invitation accepted';
exception when invalid_parameter_value then null; end $$;
set local request.jwt.claims = '{"sub":"33333333-3333-4333-8333-333333333333","role":"authenticated"}';
select set_config('test.rd_invite',(public.rd_access_action('invite',
 '{"email":"newrd@example.invalid","name":"New RD","institution":"Test clinic","issuer":"Institute","qualification":"Example","qualificationChecked":true,"reason":"Synthetic verification"}'))->>'id',true);
do $$ begin
 if jsonb_array_length(public.rd_access_action('audit'))<4 then raise exception 'Missing review audit'; end if;
 if public.rd_access_action('invitations')->0->>'status' is distinct from 'pending' then raise exception 'Missing admin invitation'; end if;
end $$;
reset role;
insert into auth.users(id,email,email_confirmed_at) values ('44444444-4444-4444-8444-444444444444','newrd@example.invalid',now());
set local role authenticated;
set local request.jwt.claims = '{"sub":"44444444-4444-4444-8444-444444444444","role":"authenticated"}';
select public.rd_access_action('accept_invite', jsonb_build_object('id',current_setting('test.rd_invite')));
do $$ begin
 if public.rd_access_action('status')->>'approved' is distinct from 'true' then raise exception 'Verified invite did not activate'; end if;
 if exists(select from public.care_grants) then raise exception 'RD invitation created patient grants'; end if;
 begin
   perform public.rd_access_action('accept_invite',jsonb_build_object('id',current_setting('test.rd_invite')));
   raise exception 'Replayed admin invitation';
 exception when insufficient_privilege then null; end;
end $$;
set local role anon;
set local request.jwt.claims = '{}';
do $$ begin
 begin
  perform 1 from public.care_records;
  raise exception 'Anonymous record access was allowed';
 exception when insufficient_privilege then null; end;
 begin
  perform 1 from public.care_grants;
  raise exception 'Anonymous grant access was allowed';
 exception when insufficient_privilege then null; end;
end $$;
rollback;
