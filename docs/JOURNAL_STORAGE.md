# Saving and sharing a Nepholio journal

## Choose a storage mode

The API serves a small public configuration from `/api/care-config`. A working configuration requires the project's HTTPS Supabase origin and a browser-safe publishable key. A positive configuration check does not test database readiness. Server secrets and credentials stay outside the repository.

| Server setting | Read path | Save path |
| --- | --- | --- |
| `NEPHOLIO_JOURNAL_V2` absent or disabled | Direct legacy record and directory queries | Existing single JSON record. This client recognizes already converted markers and reopens those journals through the RPC. |
| `NEPHOLIO_JOURNAL_V2=read` | Projected journal RPC for owners, directories and authorized readers | Preserve each journal's format. New and unconverted journals use the legacy writer. Converted journals continue daily saves. |
| `NEPHOLIO_JOURNAL_V2=true` | Projected journal RPC | The first successful save creates or converts one journal. Subsequent saves write changed partitions. |

The local preview uses its own browser storage key and an origin-wide lock. The key has no connection to an authenticated account. The development demo does not exercise database permissions.

## Data and consistency

- Legacy records are limited to 2,000,000 bytes in PostgreSQL's UTF-8 representation of `jsonb::text`. Preflight includes separators and expanded numeric exponents. The client also checks the shape, dates, amounts and supported field lengths.
- The daily format keeps the profile, revision and format marker in `public.care_records`. The entry order and private recipe collection live in `renalsync_private.journal_headers`. Individual days live in `renalsync_private.journal_days`. An order array preserves interleaved backdated entries. No history is pruned to make room.
- One day may contain up to 2,000,000 stored bytes. The private library is capped at 5,000,000 bytes and 500 recipes. Each account supports up to 100,000 food entries across 36,525 days. A large day, a full library or browser quota can still block a save. Repeated conversation turns are stored once for groups of up to 12 foods in the same day, then restored as independent snapshots.
- A save checks the owner and expected revision and updates all affected partitions in one transaction. A stale write cannot replace a newer journal. Deletions require an explicit removed day or changed collection. A client that only understands the old format cannot replace a converted journal.
- Opening a daily journal reads the full date index, ordering and private library. Day documents are limited to the current month, the past seven days and the months containing the newest food and newest saved day. The date index still grows with history. Other months load when selected or before a backdated edit. The original complete read remains available for recovery and an explicit cloud refresh. A voice request for usual foods can read the full food history without changing the open editor.
- Unloaded dates stay outside the edit set. A saved change preserves global entry order, including interleaved older dates. An immutable baseline prevents an in-place edit from disappearing during comparison. An expansion checks the owner, revision and current window before the editor can use it. A mismatch leaves the previous snapshot in place.
- Dietitian review starts with seven days and requests the selected range. Export stays unavailable until all pages arrive for that range. A page contains up to 64 dates and targets 1,500,000 stored bytes, with a single larger day allowed. Each page checks authorization and revision. A concurrent change restarts a fresh read once. The visible directory and open chart continue to check access every 15 seconds.
- The projected directory contains a display name, owner ID and revision. Only a permitted reader can open the full shared journal. An unlogged custom recipe stays private under the projected API. A logged item can contain a source link, ingredient snapshot, and saved conversation. Legacy direct access on an older database may include the imported library. The UI describes the active behavior. Exported files remain under the recipient's control.

## Multiple tabs and unsaved input

A successful save sends the revision alone over an account-specific browser channel. Another tab reads its own authorized journal window, including months it already opened. An idle tab can adopt the new window. An editor retains its initial revision and draft until the change is resolved. A delayed preview cannot replace a newer save. Without browser channels, removal of a staged draft triggers a fresh read. Server revision checks remain in force.

The editor can apply a change to one existing food on a newer revision when the original row, its linked drinks, profile and library are unchanged. Moves, deletions and changes to the same food require review. The original comparison is held in memory. Reloading removes that comparison, so recovery after a reload is more conservative.

Unsaved form input stays on the page. Returning through browser history asks before discarding a draft. An open drink or food conversation retains its date at midnight. Closing it starts the next entry on the current day. Only an attempted save creates a recovery receipt.

## Failed saves

An operation has its own account-scoped browser key. The draft contains the changed data and revision, plus addition identifiers when a safe merge is possible. Storage can contain private journal data. Successful operations remove only their own matching copy. An interrupted response can be retried against the latest revision. New independent foods and unlinked drinks can be replayed once. Divergent edits, moves, deletions and linked items require explicit resolution.

Retrying an unchanged editor reuses the receipt and expected revision. **Retry unsynced save** checks the latest revision first. An isolated change without an order, library, profile or addition patch only needs the current window and affected months. More complex receipts require the full ordered record. **Download retained draft** saves a local JSON copy that can contain private data. A patch is recovery evidence and may need its original record to reconstruct it. There is no automatic upload of a downloaded patch. **Use cloud version** requires confirmation before discarding a draft.

A persistent draft stays in that browser after sign-out until saved or discarded. Private browsing, clearing site data and device loss can remove it. If the quota or browser rules prevent durable storage, only the current tab holds the draft. Download it before leaving. The app requests a browser exit warning, which the browser may suppress. Use a private browser profile on shared computers.

## Staged release for an authorized operator

1. Confirm the intended test project and compare its applied migration history and existing RPC definitions with the repository. Check the journal migrations by name independently of later features. Resolve any pre-existing, separately installed objects before running them. Take a restorable database backup and verify restoration in isolation.
2. Run `pnpm test:sql` against the in-memory test environment. Exercise the actual target's authentication, grants, REST schema cache and limits separately in a staging environment with synthetic accounts. Use the complete ordered migration set under `supabase/migrations`, including the reviewed-dietitian prerequisite. The journal migration also adds the boolean health RPC. Food review is a separate migration and reviewer assignment.
3. Prepare a client that understands both formats. Coordinate the database change and the `read` setting. The journal migration immediately prevents a legacy reader from receiving an unconverted record with a nonempty private recipe collection. Such patients may disappear from an old client's directory until projected reads are active. The migration does not automatically convert any patient.
4. In `read` mode, compare owned records, original confirmation states, order, grants, private imports and export fields. Check that stale clients cannot overwrite converted accounts. Then enable `true` in the test environment and confirm one conversion, a subsequent single-day edit, a revision conflict and a revocation. Only a separately approved production rollout should repeat those steps in production.

## Stop or roll back

Before the first conversion, leave the setting at `read` to suspend conversion while preserving the projected reads. After any conversion, switch from `true` to `read` to stop **new** conversions. Keep the compatible client, RPC and all journal tables. Removing the flag or reverting to an older client alone cannot reconstruct the journal from the profile marker.

For a full database restore, pause writes, preserve subsequent changes and verify a proposed restore in an isolated environment first. Reconcile every affected revision, order, attachment, grant and revocation with the owner before switching. Some journals are too large for the legacy format. Retain the daily data until recovery is verified. Never remove the restrictive access policies to restore compatibility.
