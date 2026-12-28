-- Apply after care_invitations. Provision reviewers separately using privileged SQL.
create table renalsync_private.rd_reviewers (
  user_id uuid primary key references auth.users(id) on delete cascade
);
create table renalsync_private.rd_applications (
  user_id uuid primary key references auth.users(id) on delete cascade,
  email text not null,
  name text not null check (length(name) between 1 and 100),
  institution text not null check (length(institution) between 1 and 200),
  qualification text not null check (length(qualification) between 1 and 200),
  issuer text not null check (length(issuer) between 1 and 200),
  status text not null default 'pending' check (status in ('pending','approved','rejected','suspended','revoked')),
  qualification_checked boolean not null default false,
  version integer not null default 1,
  updated_at timestamptz not null default now()
);
create table renalsync_private.rd_invites (
  id uuid primary key default gen_random_uuid(),
  creator uuid not null references auth.users(id) on delete cascade,
  email text not null, name text not null, institution text not null, qualification text not null, issuer text not null,
  status text not null default 'pending' check (status in ('pending','accepted','cancelled')),
  expires_at timestamptz not null default now()+interval '7 days'
);
create table renalsync_private.rd_audit (
  id bigint generated always as identity primary key, created_at timestamptz not null default now(),
  actor_id uuid not null, subject_id uuid, invitation_id uuid, action text not null,
  from_status text, to_status text, reason text
);
alter table renalsync_private.rd_reviewers enable row level security;
alter table renalsync_private.rd_applications enable row level security;
alter table renalsync_private.rd_invites enable row level security;
alter table renalsync_private.rd_audit enable row level security;
revoke all on renalsync_private.rd_reviewers, renalsync_private.rd_applications,
  renalsync_private.rd_invites, renalsync_private.rd_audit from public, anon, authenticated;

create function renalsync_private.approved_rd(subject uuid)
returns boolean language sql stable security definer set search_path='' as $$
  select exists (
    select from renalsync_private.rd_applications a join auth.users u on u.id=a.user_id
    where a.user_id=subject and a.status='approved' and a.qualification_checked
      and u.email_confirmed_at is not null and lower(trim(u.email))=a.email
  )
$$;
revoke all on function renalsync_private.approved_rd(uuid) from public,anon,authenticated;

create function public.rd_access_action(action text, payload jsonb default '{}')
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  actor uuid:=auth.uid(); subject uuid; actor_email text; reviewer boolean;
  app renalsync_private.rd_applications%rowtype;
  invitation renalsync_private.rd_invites%rowtype;
  previous text; decision text:=payload->>'status'; reason_text text:=trim(payload->>'reason');
  checked boolean:=coalesce(payload->'qualificationChecked'='true'::jsonb,false);
  recipient text:=lower(trim(payload->>'email')); result jsonb;
begin
  if actor is null then raise exception 'Sign in required' using errcode='42501'; end if;
  select lower(trim(email)) into actor_email from auth.users where id=actor and email_confirmed_at is not null;
  reviewer:=coalesce(actor_email,'')<>'' and exists(select from renalsync_private.rd_reviewers where user_id=actor);
  if action='status' then
    select * into app from renalsync_private.rd_applications where user_id=actor;
    return jsonb_build_object('approved',renalsync_private.approved_rd(actor),'isAdmin',reviewer,
      'email',actor_email,'emailVerified',coalesce(actor_email,'')<>'','application',case when app.user_id is not null then to_jsonb(app) end);
  end if;
  if coalesce(actor_email,'')='' or (not reviewer and action not in ('submit','accept_invite')) then
    raise exception 'Verified access required' using errcode='42501';
  end if;
  if action='list' then
    select jsonb_agg(to_jsonb(a)||jsonb_build_object('email_verified',
      coalesce(u.email_confirmed_at is not null and lower(trim(u.email))=a.email,false)) order by a.updated_at desc)
      into result from renalsync_private.rd_applications a join auth.users u on u.id=a.user_id;
    return coalesce(result,'[]');
  elsif action='audit' then
    select jsonb_agg(to_jsonb(e) order by e.id desc) into result from
      (select * from renalsync_private.rd_audit order by id desc limit 200) e;
    return coalesce(result,'[]');
  elsif action='invitations' then
    select jsonb_agg(to_jsonb(i)||jsonb_build_object('status',case when i.status='pending'
      and i.expires_at<=now() then 'expired' else i.status end) order by i.expires_at desc)
      into result from renalsync_private.rd_invites i;
    return coalesce(result,'[]');
  end if;
  if action in ('submit','invite') then
    if not (coalesce(length(trim(payload->>'name')),0) between 1 and 100
      and coalesce(length(trim(payload->>'institution')),0) between 1 and 200
      and coalesce(length(trim(payload->>'qualification')),0) between 1 and 200
      and coalesce(length(trim(payload->>'issuer')),0) between 1 and 200)
    then raise exception 'Incomplete application' using errcode='22023'; end if;
  end if;
  if action in ('invite','decide') and coalesce(length(reason_text),0) not between 1 and 500 then
    raise exception 'Review reason required' using errcode='22023';
  end if;
  if action='submit' then
    subject:=actor;
    select * into app from renalsync_private.rd_applications where user_id=actor for update;
    previous:=app.status;
    if found then
      if previous not in ('pending','rejected') or app.version is distinct from (payload->>'version')::integer
      then raise exception 'Application changed or locked' using errcode='42501'; end if;
      update renalsync_private.rd_applications set email=actor_email,name=trim(payload->>'name'),
        institution=trim(payload->>'institution'),qualification=trim(payload->>'qualification'),issuer=trim(payload->>'issuer'),
        version=version+1,status='pending',qualification_checked=false,updated_at=now() where user_id=actor;
    else
      insert into renalsync_private.rd_applications(user_id,email,name,institution,qualification,issuer)
        values(actor,actor_email,trim(payload->>'name'),trim(payload->>'institution'),trim(payload->>'qualification'),trim(payload->>'issuer'));
    end if;
    decision:='pending';
  elsif action='decide' then
    subject:=(payload->>'userId')::uuid;
    select * into app from renalsync_private.rd_applications where user_id=subject for update;
    previous:=app.status;
    if not found or actor=subject or app.version is distinct from (payload->>'version')::integer
      or decision is null or not ((previous='pending' and decision in ('approved','rejected'))
        or (previous='approved' and decision in ('suspended','revoked'))
        or (previous='suspended' and decision in ('approved','revoked'))) then
      raise exception 'Invalid or stale review' using errcode='42501';
    end if;
    if decision='approved' and (not checked or not exists(select from auth.users
      where id=subject and email_confirmed_at is not null and lower(trim(email))=app.email)) then
      raise exception 'Identity check required' using errcode='42501';
    end if;
    update renalsync_private.rd_applications set status=decision,qualification_checked=decision='approved',
      version=version+1,updated_at=now() where user_id=subject;
    if decision in ('suspended','revoked') then
      update renalsync_private.care_invitations set status='cancelled',responded_at=now()
        where reader_id=subject and status='pending';
    end if;
  elsif action='invite' then
    if not checked or recipient is null or length(recipient)>254 or recipient=actor_email
      or recipient !~ '^[^[:space:]@]+@[^[:space:]@]+[.][^[:space:]@]+$'
    then raise exception 'Verified recipient required' using errcode='42501'; end if;
    insert into renalsync_private.rd_invites(creator,email,name,institution,qualification,issuer)
      values(actor,recipient,trim(payload->>'name'),trim(payload->>'institution'),trim(payload->>'qualification'),trim(payload->>'issuer'))
      returning * into invitation;
    decision:='pending';
  elsif action in ('cancel_invite','accept_invite') then
    select * into invitation from renalsync_private.rd_invites where id=(payload->>'id')::uuid for update;
    if not found or invitation.status<>'pending' or invitation.expires_at<=now()
    then raise exception 'Unavailable invitation' using errcode='42501'; end if;
    previous:='pending';
    if action='accept_invite' then
      if invitation.email<>actor_email or invitation.creator=actor or not exists(
        select from renalsync_private.rd_reviewers where user_id=invitation.creator)
        or exists(select from renalsync_private.rd_applications where user_id=actor)
      then raise exception 'Cannot accept invitation' using errcode='42501'; end if;
      subject:=actor;
      insert into renalsync_private.rd_applications(user_id,email,name,institution,qualification,issuer,status,qualification_checked)
        values(actor,actor_email,invitation.name,invitation.institution,invitation.qualification,invitation.issuer,'approved',true);
      decision:='accepted';
    else decision:='cancelled'; end if;
    update renalsync_private.rd_invites set status=decision where id=invitation.id;
  else raise exception 'Unknown action' using errcode='22023'; end if;
  insert into renalsync_private.rd_audit(actor_id,subject_id,invitation_id,action,from_status,to_status,reason)
    values(actor,subject,invitation.id,action,previous,decision,case when action in ('invite','decide') then reason_text end);
  return jsonb_build_object('status',decision,'id',invitation.id);
end $$;
revoke all on function public.rd_access_action(text,jsonb) from public,anon,authenticated;
grant execute on function public.rd_access_action(text,jsonb) to authenticated;

-- Keep the original invitation state machine private. Only a reviewed RD can
-- issue an invitation and only its verified recipient can create the grant.
revoke all on function renalsync_private.invitation_action(text,jsonb) from public,anon,authenticated;
revoke insert on public.care_grants from authenticated;
drop policy care_grants_owner_insert on public.care_grants;
alter table renalsync_private.care_invitations add column reviewed_sender boolean not null default false;
create index care_invitation_pair on renalsync_private.care_invitations(reader_id,owner_id) where status='accepted';

create or replace function public.care_invitation_action(action text,payload jsonb default '{}')
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  actor uuid:=auth.uid(); rd uuid; verified_name text; result jsonb;
begin
  if action in ('create','claim_email','accept') then
    if action='create' then rd:=actor;
    else
      select reader_id into rd from renalsync_private.care_invitations
        where id=(payload->>'id')::uuid and reviewed_sender;
    end if;
    select name into verified_name from renalsync_private.rd_applications
      where user_id=rd and status='approved' for share;
    if not found or not renalsync_private.approved_rd(rd) then
      raise exception 'Reviewed sender required' using errcode='42501';
    end if;
    if action='accept' and payload->'consent' is distinct from 'true'::jsonb then
      raise exception 'Explicit consent required' using errcode='22023';
    end if;
    if action='create' then
      payload:=payload||jsonb_build_object('readerName',verified_name);
      -- Old unreviewed links cannot become valid through a subsequent retry.
      update renalsync_private.care_invitations set status='cancelled',responded_at=now()
        where reader_id=actor and not reviewed_sender and status='pending'
          and recipient_email=lower(trim(payload->>'email'));
    end if;
  end if;
  result:=renalsync_private.invitation_action(action,payload);
  if action='create' then
    update renalsync_private.care_invitations set reviewed_sender=true where id=(result->>'id')::uuid;
    result:=result||jsonb_build_object('reviewed_sender',true);
  elsif action='list' then
    select coalesce(jsonb_agg(item),'[]') into result from jsonb_array_elements(result) item
      where item->>'status'<>'pending' or item->>'reviewed_sender'='true';
  elsif action='get' and result->>'status'='pending' and result->>'reviewed_sender'<>'true' then
    raise exception 'Request a new invitation' using errcode='42501';
  end if;
  return result;
end $$;

-- No role or status supplied by a client authorizes patient reads.
create function renalsync_private.can_review_patient(patient uuid)
returns boolean language sql stable security definer set search_path='' as $$
  select renalsync_private.approved_rd(auth.uid()) and exists(
    select from public.care_grants g join renalsync_private.care_invitations i
      on i.owner_id=g.owner_id and i.reader_id=g.reader_id
    where g.owner_id=patient and g.reader_id=auth.uid() and i.status='accepted' and i.reviewed_sender
  )
$$;
revoke all on function renalsync_private.can_review_patient(uuid) from public,anon,authenticated;
grant execute on function renalsync_private.can_review_patient(uuid) to authenticated;
alter policy care_grants_read on public.care_grants using (
  owner_id=(select auth.uid()) or (reader_id=(select auth.uid()) and renalsync_private.can_review_patient(owner_id))
);
alter policy care_records_read on public.care_records using (
  owner_id=(select auth.uid()) or renalsync_private.can_review_patient(owner_id)
);
notify pgrst,'reload schema';
