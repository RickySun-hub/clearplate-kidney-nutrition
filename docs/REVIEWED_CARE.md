# Dietitian approval and patient sharing

The formal dietitian sign-in uses the reviewed workspace. The fictional demo and loopback preview do not test cloud access. A dietitian maintains an application. An administrator independently verifies qualifications and records a decision. The patient owns and edits the food log. The dietitian can only read it after the patient accepts an invitation under the matching verified email.

## Before activation

- Check existing policies, functions and migrations against the intended Supabase project. Take a restorable backup and test the migration in staging before applying it to a live database. Deploy the database changes before enabling the new UI.
- Apply the care connection, care invitation and reviewed dietitian migrations in chronological order. The reviewed migration disables direct grants by account ID. Old grants and patient records are retained. Earlier invitations and grants alone do not authorize access. Existing connections require a fresh invitation and consent.
- A database operator must independently verify and provision the first reviewer. Use the confirmed account UUID in the private reviewer table. Never derive this role from user-editable profile metadata. The reviewer uses dietitian sign-in and **Review RD applications**. They cannot approve their own application. Reviewer access alone gives no access to patient records.
- Configure invitation email separately as described in [invitation setup](invitation-email-setup.md). A generated link or QR code also works without email delivery.

Example for an authorized operator after confirming the project and user

```sql
insert into renalsync_private.rd_reviewers(user_id)
select id from auth.users
where id = '<CONFIRM_REVIEWER_UUID>'::uuid and email_confirmed_at is not null;
```

## Verification

Run the Vite development server on 127.0.0.1 port 4317. With Playwright and @electric-sql/pglite available to Node, run `node scripts/browser-reviewed-care.mjs` from the project root. These are optional test tools. The browser test uses Chrome by default and accepts CHROME_CHANNEL. It runs the SQL tests inside disposable PostgreSQL, intercepts authentication and REST requests locally, and uses three isolated browser contexts. It does not call the email provider. For staging, separately validate real auth redirects, REST privileges, delivery and revocation with authorized test accounts.

While visible, the RD workspace checks access and refreshes data every 15 seconds and on focus. Revocation blocks further database reads. A previously loaded view clears on refresh. Downloaded copies cannot be recalled. Suspension blocks reads and cancels pending invitations. Reapproval restores previously accepted grants unless the patient revoked them. Revocation of professional access is terminal in the review UI.

If activation fails, disable the new workspace and retain the restrictive database policies. A UI rollback alone must not restore direct grants. Reconcile record changes before any database restore.

## Journal and label review

Coordinate the journal and health migration with [the storage rollout](JOURNAL_STORAGE.md). A projected journal read omits the patient's private recipe collection. A legacy reader can still see details of recipes recorded as meals. A directory refresh uses profile names and revisions, along with invitation data for names and contact details. A read of an actual patient file checks authorization again. Exports include the selected nutrient columns and omit conversation text by default.

The food-label migration is independent of patient invitations. It creates the private submission, catalog, reviewer and action log tables plus `food_review_action`. The migration provisions no reviewers. An authorized operator must separately verify the approved dietitian and add that account to `renalsync_private.food_reviewers`. Approval of dietitian applications alone does not grant label review, and label assignment does not grant patient access.

A signed-in user can submit at most 20 new labels in a rolling day. The reviewer queue omits submitter IDs and photos. A reviewer can load the photo for a selected pending submission. Decisions require an independent reviewer, the current version and a review note. An approved item becomes searchable. Logging it preserves a food snapshot and catalog version. Review photos remain attached to the submission and are excluded from food logs. The migration does not automatically expire old submissions or photos. Define the retention and removal process before inviting real users to upload images.

### Paged submissions

The additive `food_review_pagination` migration installs `public.food_review_page(jsonb)` and its private implementation. It leaves the existing status, photo and decision functions in place. The page size is 50 and the cursor contains the exact update time and ID of the last returned row. Requests recheck the signed-in account and reviewer role. Personal replies appear before assigned work. A reviewer cannot decide their own submission in the paged workspace.

The same read RPC handles the notification counts (no rows) and a separate single-photo request with the current submission version. A photo is readable by its owner or by a qualified reviewer of an open submission. On installations with the earlier active-assignment function, the page, counts and photo require its approval in addition to an approved dietitian application. This keeps inactive assignments out of every review queue. Submission and decision writes still use the original action RPC.

Before applying, verify the target, the earlier food review migration and the absence of both new functions. Run the SQL tests and the rollback rehearsal on an isolated database. The client falls back to a labeled limited list only if the page function is missing from the REST schema. Access failures do not use this fallback. After installation, confirm both signatures, execution grants and the schema refresh. To revert, switch back to the prior frontend and run [the scoped rollback](../supabase/rollback/food_review_pagination.sql). It removes the two new functions and refreshes the schema cache. It leaves existing tables and decisions intact.

### Independent food review

The write RPC checks the signed-in reviewer against the locked submission owner before any approval, rejection, merge or request for more information. A reviewer can still submit a label and respond to another reviewer's request. Filtering the queue is a separate UI measure.

The `food_review_independence` migration updates only the older private decision function. The current single-function schema already contains this check and is left unchanged. The migration checks the expected function body before and after the edit. If it reports a different version, stop and compare the installed implementation before proceeding. Preserve the current function definition and grants before applying.

Run `pnpm test:sql` in the disposable test environment. The independence regression uses two qualified reviewers, valid versions and a real merge target, then checks both directions of independent review. For an older installation also rehearse the migration and its [scoped rollback](../supabase/rollback/food_review_independence.sql) on a restored copy. Rolling back on that installation removes the additional write guard, so pause review decisions until the guard is restored. The rollback does not remove the existing guard on a current single-function installation.

### Local reports

The JSON exporter and preview share limits of 10,000 items and 5 MiB in UTF-8. Ordinary reports retain version 1. If repeated patient conversations would exceed the byte limit, version 2 stores each distinct conversation once and uses zero-based references from foods and meal reviews. The current viewer accepts both versions. For an older viewer, shorten the reporting period or omit conversations. Conversations remain opt-in. If neither encoding fits, no JSON file is downloaded. Choose a shorter range or turn off conversations before trying again.

## Extended checks

Run `pnpm test:sql` for the full migration sequence and SQL tests. Use `pnpm test:care` for daily storage, `TEST_LEGACY=read pnpm test:care` for projected reads with original-format saves, and `TEST_LEGACY=1 pnpm test:care` for the direct legacy client. The scripts use temporary synthetic users and never request a project URL or service credentials.
