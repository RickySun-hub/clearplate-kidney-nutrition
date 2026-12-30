-- Disposable database only. Both accounts can review other people's labels.
begin;
insert into auth.users(id,email,email_confirmed_at) values
  ('ba000001-8888-4444-8888-000000000001','label-a@example.invalid',now()),
  ('ba000001-8888-4444-8888-000000000002','label-b@example.invalid',now());
insert into renalsync_private.rd_applications(user_id,email,name,institution,qualification,issuer,status,qualification_checked)
select id,email,'QA','Test','Test','Test','approved',true from auth.users
where email in ('label-a@example.invalid','label-b@example.invalid');
insert into renalsync_private.food_reviewers(user_id)
select id from auth.users where email in ('label-a@example.invalid','label-b@example.invalid');
set local qa_test.a='ba000001-8888-4444-8888-000000000001';
set local qa_test.b='ba000001-8888-4444-8888-000000000002';
set local role authenticated;
do $test$
declare
  a text:=jsonb_build_object('sub',current_setting('qa_test.a'),'role','authenticated')::text;
  b text:=jsonb_build_object('sub',current_setting('qa_test.b'),'role','authenticated')::text;
  prefix text:='Review test '||gen_random_uuid()::text;
  label jsonb:='{"brand":"QA","barcode":"","servingDescription":"1 cup","nutrients":{"protein":6}}';
  owner_claim text; other_claim text;
  seed jsonb; target jsonb; food jsonb; item jsonb; other_item jsonb; prior jsonb; snapshot jsonb;
  decision text; request jsonb; stage text; blocked integer:=0; total integer:=0;
begin
  foreach owner_claim in array array[a,b] loop
    perform set_config('request.jwt.claims',owner_claim,true);
    if current_user<>'authenticated' or auth.uid() is distinct from (owner_claim::jsonb->>'sub')::uuid
       or public.food_review_action('status')->>'reviewer' is distinct from 'true'
       or public.food_review_page('{"queue":"status"}')->>'reviewer' is distinct from 'true' then
      raise exception 'The test needs two active reviewers';
    end if;
  end loop;
  -- Use a real, independently approved merge target. Neither a missing target
  -- nor a missing review note should account for a rejected decision.
  perform set_config('request.jwt.claims',a,true);
  food:=label||jsonb_build_object('name',prefix||' approved seed');
  seed:=public.food_review_action('submit',jsonb_build_object('food',food));
  perform set_config('request.jwt.claims',b,true);
  target:=public.food_review_action('approve',seed||jsonb_build_object('food',food,'reason','Verified'));
  if target->>'catalogId' is null then raise exception 'Independent approval failed'; end if;

  foreach owner_claim in array array[a,b] loop
    other_claim:=case when owner_claim=a then b else a end;
    perform set_config('request.jwt.claims',owner_claim,true);
    food:=label||jsonb_build_object('name',prefix||' label '||blocked);
    item:=public.food_review_action('submit',jsonb_build_object('food',food));
    foreach stage in array array['pending','needs-info'] loop
      if stage='needs-info' then
        perform set_config('request.jwt.claims',other_claim,true);
        perform public.food_review_action('needs-info',item||'{"reason":"Confirm serving"}');
        perform set_config('request.jwt.claims',owner_claim,true);
      end if;
      select x into strict prior from jsonb_array_elements(public.food_review_page('{"queue":"mine"}')->'rows') x
        where x->>'id'=item->>'id';
      if prior->>'status' is distinct from stage then raise exception 'Wrong submission state'; end if;
      item:=jsonb_build_object('id',prior->'id','version',prior->'version');
      foreach decision in array array['approve','reject','merge','needs-info'] loop
        request:=item||'{"reason":"Synthetic review"}';
        if decision='approve' then request:=request||jsonb_build_object('food',food); end if;
        if decision='merge' then request:=request||jsonb_build_object('mergeId',target->'catalogId'); end if;
        begin
          perform public.food_review_action(decision,request);
          raise exception 'Self decision accepted for % in %',decision,stage;
        exception when insufficient_privilege then
          if sqlerrm<>'Independent review required' then raise; end if;
          blocked:=blocked+1;
        end;
        select x into strict snapshot from jsonb_array_elements(public.food_review_page('{"queue":"mine"}')->'rows') x
          where x->>'id'=item->>'id';
        if snapshot is distinct from prior then raise exception 'Rejected self decision changed the label'; end if;
      end loop;
    end loop;

    -- An owner can still answer a clarification, then another reviewer can
    -- approve it. Also exercise both remaining legitimate decision paths.
    food:=food||'{"servingDescription":"1 cup prepared"}';
    item:=public.food_review_action('submit',item||jsonb_build_object('food',food));
    if item->>'version' is distinct from '3' or item->>'status' is distinct from 'pending'
      then raise exception 'Owner reply failed'; end if;
    perform set_config('request.jwt.claims',other_claim,true);
    perform public.food_review_action('approve',item||jsonb_build_object('food',food,'reason','Verified serving'));
    foreach decision in array array['merge','reject'] loop
      perform set_config('request.jwt.claims',owner_claim,true);
      other_item:=public.food_review_action('submit',jsonb_build_object('food',food||jsonb_build_object('name',prefix||decision)));
      perform set_config('request.jwt.claims',other_claim,true);
      perform public.food_review_action(decision,other_item||jsonb_build_object('mergeId',target->'catalogId','reason','Checked'));
    end loop;
    perform set_config('request.jwt.claims',owner_claim,true);
    select count(*) into total from jsonb_array_elements(public.food_review_page('{"queue":"reviewed"}')->'rows') x
      where (x->>'id'=item->>'id' and x->>'status'='approved' and x->>'version'='4')
         or (x#>>'{food,name}'=prefix||'merge' and x->>'status'='merged' and x->>'catalog_id'=target->>'catalogId')
         or (x#>>'{food,name}'=prefix||'reject' and x->>'status'='rejected');
    if total<>3 then raise exception 'Independent decisions did not reach the owner'; end if;
  end loop;
  if blocked<>16 or jsonb_array_length(public.food_review_action('search',jsonb_build_object('query',prefix)))<>3 then
    raise exception 'Unexpected number of denials or approved foods';
  end if;
  perform set_config('qa_test.denials',blocked::text,true);
end $test$;
reset role;
do $audit$
begin
  if (select count(*) from renalsync_private.food_review_log
      where actor_id in (current_setting('qa_test.a')::uuid,current_setting('qa_test.b')::uuid))<>18
    then raise exception 'Unexpected review log'; end if;
end $audit$;
rollback;
