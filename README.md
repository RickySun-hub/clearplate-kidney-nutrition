# Nepholio

Nepholio is a food and fluid journal for people with ADPKD and the dietitians they choose to work with. The patient can log meals, import recipes, keep day-specific targets and corrections, and revoke access. Approved dietitians can review authorized records and export selected nutrients. The app does not diagnose disease or verify the suitability of a person's nutrition targets.

## Run the portfolio locally

Use Node.js and pnpm with the committed lockfile. The current app uses React 19 and Vite 8. From the project root, run `pnpm install --frozen-lockfile` if dependencies are missing. Start the two servers in separate terminals.

```sh
pnpm dev:api
pnpm dev --port 4317 --strictPort
```

| Local page | Purpose |
| --- | --- |
| [Patient preview](http://127.0.0.1:4317/?preview=local) | Onboarding, food and fluid logs, history and imported recipes |
| [Dietitian preview](http://127.0.0.1:4317/?preview=local&as=dietitian) | Review the local sample patient after onboarding in the same browser |
| [Fictional dietitian demo](http://127.0.0.1:4317/?preview=local&as=dietitian&demo=1) | Explore prefilled synthetic records |
| [Account sign-in](http://127.0.0.1:4317/#signin) | Requires a configured account backend |

Use synthetic data in the previews. The preview switch is limited to Vite development on loopback. The sample journal is saved in browser storage, where anyone with access to that browser profile can read it. The sample food-review store lives in memory. Production builds ignore the preview switch.

The API listens on 127.0.0.1 port 8787. Vite proxies `/api` to it in development. The bundled USDA search works without a key. Use the manual import form for offline testing. Loading a public URL, provider sign-in, invitation delivery and AI voice involve separate services. No private credentials belong in client code or in a source archive.

## Application map

| Module | Responsibility |
| --- | --- |
| `src/main.jsx`, `src/App.jsx` | Entry, account transitions, navigation and lazy page boundaries |
| `src/hooks/useJournalSync.js`, `src/utils/draftQueue.js` | Immutable records, revisions and recovery of interrupted saves |
| `src/utils/careCloud.js`, `journalClient.js`, `journalStore.js` | Verified sessions, legacy records and optional per-day storage |
| `src/utils/journalActions.js`, `recipeRecording.js`, `entryEditing.js` | Logged portions, source snapshots, edits, fluids and confirmation |
| `src/utils/savedTargets.js`, `rdReview.js`, `rdReport.js` | Target comparisons, day summaries and export fields |
| `src/components/CareConnection.jsx`, `RDWorkspace.jsx`, `FoodReviewWorkspace.jsx` | Consent, reviewed access and the separate label queue |
| `api/`, `server/`, `scripts/api-handlers.mjs` | File-based routes and their local implementations |
| `supabase/migrations/`, `supabase/tests/` | Schema, access controls and database regression checks |

[Storage and recovery](docs/JOURNAL_STORAGE.md) explains the rollout switch and how to stop new conversions. [Dietitian access](docs/REVIEWED_CARE.md) covers independent approval and patient consent. [USDA data](docs/USDA_DATASET.md) separates the search catalog from the recipe audit. The 94 source recipes retain their workbook estimates. Missing nutrient values remain unknown.

## Verification

```sh
pnpm test
pnpm check:usda
python3 -B scripts/import-usda.test.py
pnpm build
```

The extended checks use Playwright, Chrome and PGlite in a separate test environment. The tested versions are Playwright 1.65.1 and `@electric-sql/pglite` 0.5.16. The scripts load these optional modules through Node's `createRequire`. They can be supplied through `NODE_PATH` without changing app dependencies. The SQL suite uses a disposable in-memory database with synthetic authentication. Browser tests intercept the backend and use separate browser contexts.

Run `pnpm test:release` before publishing. It builds into a temporary directory, starts a loopback preview and runs the unit, food data, PostgreSQL and browser checks in all three storage modes. It exits on the first failed suite and prints just the check name, outcome and elapsed milliseconds. Run the individual command locally for diagnosis. No production account, key or deployment is needed.

The authenticated `/api/cloud-health` response reports connectivity only. The fields `scope: "connectivity"` and `journalChecked: false` distinguish its authentication and row-free database requests from the isolated journal release tests.

```sh
pnpm test:sql
# With the loopback development server above running
pnpm test:journal
pnpm test:layout
node scripts/browser-preview.mjs
pnpm test:care
TEST_LEGACY=read pnpm test:care
TEST_LEGACY=1 pnpm test:care
```

The release gate also runs `scripts/browser-navigation.mjs`, `scripts/browser-recovery.mjs` and `scripts/browser-resilience.mjs` against the production build. To repeat a single suite, use `TEST_PRODUCTION=1 TEST_PORT=4318 node scripts/browser-recovery.mjs` or the corresponding script. For production bundle checks, serve the build with `pnpm preview --port 4318 --strictPort` and set `TEST_PORT=4318` for each browser command. For the standalone preview smoke check, use `TEST_PRODUCTION=1 TEST_PORT=4318 node scripts/browser-preview.mjs`. `CHROME_CHANNEL` selects the installed browser channel. These checks do not verify a deployed service, real email delivery, provider sign-in, transcription or clinical content.

## Historical material

The package name, some database and browser storage names, and older documents still refer to RenalSync or ClearPlate. They are retained for compatibility. The earlier standalone planner in `src/components/PlannerView.jsx` and `src/utils/planner.js` has no current navigation entry. Keep its optimization helpers and tests separate from the live meal-ideas workflow. Older `scripts/browser-*.js` CLI scenarios are historical references. Use the `.mjs` suites above for the current application. Older release notes and design plans describe their own versions.
