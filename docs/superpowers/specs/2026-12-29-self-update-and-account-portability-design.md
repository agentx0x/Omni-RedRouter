# Self-Update Notifier & Portable Account Export/Import — Design Spec

**Date:** 2026-12-29
**Status:** Approved
**Target Workspaces:** `@omni/db`, `@omni/gateway`, `@omni/dashboard`

---

## 1. Goals

1. **GitHub Update Notifier & 1-Click Data-Safe Self-Updater**
   - Automatically detect updates published to `agentx0x/Omni-RedRouter` (configurable via `OMNI_UPDATE_REPO`) using a **Hybrid strategy**: check latest GitHub Release first (rich Markdown release notes), falling back to new commits ahead on `main` (commit-based changelog).
   - Provide a **persistent animated bottom-right floating update beacon** visible across all dashboard tabs whenever an update is available, expanding smoothly into a changelog viewer + **1-Click Update** card with live step-by-step progress.
   - Provide a **System Updates** panel in **Settings & Ops** with manual **"Check for updates"**, auto-check toggle, install mode indicator (`git` vs `docker`), changelog viewer, and update trigger even if the floating beacon was dismissed.
   - Guarantee **zero data loss** during updates: `data/omni.sqlite`, `data/master.key`, `.env`, and custom `plugins/` remain untouched, an atomic SQLite `VACUUM INTO` pre-update snapshot is created before pulling, failed builds automatically roll back `git reset --hard <prevSha>`, and the gateway performs a clean port-releasing restart.

2. **Portable Account & Full System Export / Import**
   - Allow users to export their connected accounts (or a full system snapshot: accounts, combos, endpoints, budgets, alert channels) so they can restore everything on the same or a new machine without retyping API keys, OAuth tokens, or settings.
   - Default to **passphrase-encrypted portable files** (AES-256-GCM with `scrypt` key derivation, independent of machine-local `master.key`), plus an optional **plain JSON export** toggle with a clear security warning.
   - Provide an **auto-detecting Import** flow that supports passphrase-encrypted portable bundles, plain JSON bundles, and legacy machine-key `.enc` bundles (`v1:...`), with a **dry-run preview** and selectable conflict policy (`skip`, `overwrite`, `replace`).
   - Surface Export/Import directly in both **Providers & Plugins** (Accounts quick export/import) and **Settings & Ops** (Accounts or Full System backup & restore).

---

## 2. Global Constraints

- **Runtime:** Node.js `>=22.5.0`, native `node:sqlite`, `node:crypto`, `node:child_process`, zero native C++ addons, zero Chromium.
- **TypeScript:** `strict: true`, `noUncheckedIndexedAccess: true`, ESM (`allowImportingTsExtensions: true`), Zod validation on all admin API payloads.
- **Security:** Never log or return decrypted passphrases/credentials in server logs or error messages; preserve AES-256-GCM at-rest encryption in SQLite.
- **UI Standards (`deslop-ui`):** Flat dark-mode-first crimson/obsidian styling with full `html[data-theme="light"]` contrast parity, `motion/react` animations respecting `prefers-reduced-motion`, single primary action per card/modal, no overlapping toasts (`Toaster` positioned `top-right`).

---

## 3. Architecture — Feature A: Self-Update System

### 3.1 Single-Source App Version
- Read version from root `package.json` via a small helper in `apps/gateway/src/version.ts` (cached on startup), replacing hardcoded `'0.1.0'` in `apps/gateway/src/app.ts` and `apps/gateway/src/index.ts`.

### 3.2 `UpdateService` (`apps/gateway/src/updater.ts`)
Encapsulates all GitHub checking, git/build execution, rollback, and restart orchestration with dependency injection for unit testing (`fetchImpl`, `execImpl`, `repoRoot`, `dataDir`, `onBeforeRestart`).

#### State & Types
```ts
export type UpdateChannel = 'release' | 'commits';
export type InstallMode = 'git' | 'docker' | 'unknown';
export type UpdatePhase =
  | 'idle'
  | 'backing_up'
  | 'fetching'
  | 'pulling'
  | 'installing'
  | 'building'
  | 'restarting'
  | 'completed'
  | 'failed';

export interface ChangelogEntry {
  sha?: string;
  message: string;
  author?: string;
  date?: string;
  url?: string;
}

export interface UpdateCheckResult {
  checkedAt: number;
  currentVersion: string;
  currentCommit: string | null;
  currentBranch: string | null;
  installMode: InstallMode;
  canSelfUpdate: boolean;
  repo: string;
  updateAvailable: boolean;
  channel: UpdateChannel | null;
  latestRef: string | null;       // Release tag (e.g. "v0.2.0") or short SHA
  latestVersion: string | null;   // Semver if release, or short SHA
  title: string | null;
  releaseUrl: string | null;
  publishedAt: string | null;
  releaseNotes: string | null;    // Markdown release notes (release channel)
  commits: ChangelogEntry[];      // Commit changelog entries (commits channel or supplemental)
  aheadBy: number;
  dismissed: boolean;
  autoCheckEnabled: boolean;
  error: string | null;
}

export interface UpdateJobState {
  phase: UpdatePhase;
  startedAt: number | null;
  finishedAt: number | null;
  targetRef: string | null;
  backupPath: string | null;
  previousCommit: string | null;
  rolledBack: boolean;
  steps: Array<{ id: string; label: string; status: 'pending' | 'running' | 'done' | 'failed' }>;
  logs: string[];
  error: string | null;
}
```

#### Hybrid Detection Logic
1. Detect `installMode`:
   - If `/.dockerenv` exists or `process.env.OMNI_INSTALL_MODE === 'docker'` → `'docker'`, `canSelfUpdate = false`.
   - Else if `fs.existsSync(path.join(repoRoot, '.git'))` → `'git'`, `canSelfUpdate = true`.
   - Else → `'unknown'`, `canSelfUpdate = false`.
2. Query GitHub Releases: `GET https://api.github.com/repos/{repo}/releases/latest` (headers: `Accept: application/vnd.github+json`, `User-Agent: Omni-RedRouter/{version}`, optional `Authorization: Bearer ${GITHUB_TOKEN}`, ETag caching).
   - Parse semver from `tag_name` (`v0.2.0` → `0.2.0`). Compare against `currentVersion` using numeric semver comparison.
   - If `latestVersion > currentVersion`: `updateAvailable = true`, `channel = 'release'`, populate `releaseNotes = body`, `latestRef = tag_name`, `releaseUrl = html_url`.
3. Fallback to `main` commits if no newer release was found AND `currentCommit` is known:
   - Query `GET https://api.github.com/repos/{repo}/compare/{currentCommit}...main`.
   - If `status === 'ahead'` and `ahead_by > 0`: `updateAvailable = true`, `channel = 'commits'`, `latestRef = commits[commits.length - 1].sha.slice(0, 7)`, populate `commits` (newest first, up to 25 entries), `releaseUrl = html_url`.
4. Check `dismissed`: compare `latestRef` against `repos.getSetting<string>('update_dismissed_ref')`.
5. Emit `eventBus.emit({ type: 'update_available', ... })` when `updateAvailable && !dismissed`.

#### 1-Click Data-Safe Apply Pipeline
1. Reject if another update is already in progress (`409 Conflict`) or `!canSelfUpdate` (`400 Bad Request` with clear Docker instructions).
2. Verify clean git tree (`git status --porcelain`). If dirty and `!autoStash`, fail gracefully with message listing modified tracked files and offering retry with `autoStash: true`.
3. **Step 1 (`backing_up`)**: Create `<dataDir>/backups/omni-pre-update-<YYYYMMDD-HHmmss>.sqlite` via SQLite `VACUUM INTO ?` (safe under WAL mode, atomic snapshot). Keep only the 10 most recent pre-update backups.
4. **Step 2 (`fetching`)**: Run `git fetch origin --tags` (and optional `git stash push -m "omni-auto-update-backup"` if dirty + `autoStash`).
5. **Step 3 (`pulling`)**:
   - If `channel === 'release'` and tag exists: `git merge --ff-only <tag>` (fallback `git pull --ff-only origin main`).
   - If `channel === 'commits'`: `git pull --ff-only origin <currentBranch || 'main'>`.
6. **Step 4 (`installing`)**: Run `pnpm install --frozen-lockfile`, falling back to `pnpm install` if lockfile changed.
7. **Step 5 (`building`)**: Run `pnpm --filter @omni/dashboard build`.
8. **Rollback Guarantee**: If Step 3, 4, or 5 throws, run `git reset --hard <previousCommit>` (and `git stash pop` if stashed), mark `rolledBack = true`, emit `update_progress` with `phase: 'failed'`, and keep the running server completely intact.
9. **Step 6 (`restarting`)**:
   - Emit `update_progress` with `phase: 'restarting'`, wait 350ms so SSE/HTTP responses flush to the browser.
   - Invoke `onBeforeRestart()` which executes `PRAGMA wal_checkpoint(TRUNCATE)`, closes the HTTP server + DB cleanly, and either:
     - Exits `0` if running under a process supervisor (`process.env.PM2_HOME || process.env.INVOCATION_ID || process.env.OMNI_SUPERVISED === 'true'`), OR
     - Spawns a detached Node handoff child (`node -e "setTimeout(() => { const { spawn } = require('node:child_process'); spawn(process.argv[1], JSON.parse(process.argv[2]), { detached: true, stdio: 'ignore', cwd: process.argv[3], env: process.env }).unref(); }, 900)" <execPath> <argvJson> <cwd>`) and exits `0`.

#### Admin API Endpoints (`apps/gateway/src/app.ts`)
- `GET /api/admin/update/status` → `{ check: UpdateCheckResult | null, job: UpdateJobState, autoCheckEnabled: boolean }`
- `POST /api/admin/update/check` → forces immediate GitHub check, returns `{ check, job }`
- `POST /api/admin/update/settings` → Zod `{ autoCheckEnabled: z.boolean() }`
- `POST /api/admin/update/dismiss` → Zod `{ ref: z.string().min(1) }` (persists `update_dismissed_ref`)
- `POST /api/admin/update/apply` → Zod `{ autoStash?: z.boolean() }`, starts pipeline async, returns `202 { ok: true, job }`

#### Frontend Components
- **`apps/dashboard/src/components/UpdateBeacon.tsx`**:
  - Mounted once at root of `App.tsx`, fixed `bottom-5 right-5 z-50`.
  - Visible whenever `(check?.updateAvailable && !check.dismissed) || job.phase !== 'idle'`.
  - **Collapsed Pill**: Animated crimson beacon with smooth spring entry (`motion/react`), subtle expanding radar ring (disabled under `prefers-reduced-motion`), version/commit label, and expand chevron.
  - **Expanded Card (`w-[min(420px,calc(100vw-2rem))]`)**:
    - Header with current → target badge, GitHub external link, collapse button.
    - Scrollable changelog list (release notes or commit list with type pills `feat`/`fix`/`chore`).
    - Data safety callout: confirms SQLite DB snapshot + preserved accounts, limits, and plugins.
    - If `installMode === 'docker'`: copyable Docker pull/recreate command instead of live apply button.
    - If `canSelfUpdate`: 1-Click **Update now** primary crimson button + **Later** dismiss button; optional **Auto-stash local edits** checkbox if a dirty-tree error occurs.
    - During update: live 5-step progress checklist + collapsible log output; during `restarting`, polls `/api/health` every 1.2s until the server comes back online (different `startedAt`/version or healthy after disconnect), then automatically reloads the dashboard.
- **`SettingsView.tsx`**: Adds a **System updates** panel with current version/SHA, install mode, last checked timestamp, auto-check switch, manual **Check for updates** button, and inline changelog/update trigger.
- **`main.tsx`**: Moves `<Toaster position="top-right" />` so toasts never collide with the bottom-right `UpdateBeacon`.

---

## 4. Architecture — Feature B: Portable Account & System Export / Import

### 4.1 Passphrase Cryptography (`packages/db/src/crypto.ts`)
Add two pure-Node functions using `crypto.scryptSync` (N=16384, r=8, p=1, 32-byte key) + `aes-256-gcm`:
- `encryptWithPassphrase(data: unknown, passphrase: string): string` → `omni-p1:<saltHex>:<ivHex>:<tagHex>:<cipherHex>`
- `decryptWithPassphrase<T>(payload: string, passphrase: string): T` → verifies prefix `omni-p1`, derives key from `saltHex`, decrypts & verifies GCM auth tag (throws `'Invalid passphrase or corrupted export file'` on failure).

### 4.2 Portable Export Envelope & Repository Methods (`packages/db/src/repositories.ts`)
```ts
export type ExportScope = 'accounts' | 'full';
export type ImportConflictMode = 'skip' | 'overwrite' | 'replace';

export interface PortableExportData {
  connections: Array<{
    id: string;
    providerId: string;
    label: string;
    priority: number;
    enabled: boolean;
    credential: Record<string, unknown>;
    settings: Record<string, unknown>;
  }>;
  combos?: ComboRecord[];
  endpoints?: EndpointRecord[];
  budgets?: BudgetRecord[];
  alertChannels?: Array<{ id: string; type: string; url: string; enabled: boolean }>;
}

export interface PortableExportEnvelope {
  format: 'omni-redrouter-export';
  schemaVersion: 1;
  scope: ExportScope;
  encrypted: boolean;
  exportedAt: number;
  appVersion: string;
  payload: string | PortableExportData;
}
```

#### Repository Methods
1. `exportPortableBundle(opts: { scope: ExportScope; passphrase?: string; connectionIds?: string[]; appVersion?: string }): PortableExportEnvelope`
   - When `passphrase` is provided (non-empty): `encrypted: true`, `payload = encryptWithPassphrase(data, passphrase)`.
   - When omitted: `encrypted: false`, `payload = data`.
2. `parseBackupInput(raw: string | Record<string, unknown>, passphrase?: string): { sourceFormat: 'portable-encrypted' | 'portable-json' | 'legacy-master-key'; scope: ExportScope; exportedAt: number; data: PortableExportData }`
   - Auto-detects:
     - Raw string starting with `v1:` → decrypts via `this.masterKey` (legacy same-machine export).
     - JSON envelope with `format === 'omni-redrouter-export'`:
       - If `encrypted === true`: requires `passphrase`, decrypts with `decryptWithPassphrase`.
       - If `encrypted === false`: validates `payload` directly.
     - Raw string starting with `omni-p1:` → decrypts directly with `passphrase`.
3. `previewImportBundle(parsed: ParsedBackup): ImportPreview`
   - Compares imported records against current SQLite tables:
     - Connections matched by `id` OR `(providerId + label.toLowerCase())`.
     - Combos matched by `name`.
     - Endpoints matched by `slug`.
     - Budgets matched by `id` OR `(scopeKind + scopeId)`.
   - Returns counts (`new`, `conflicts`, `total`) and per-provider account breakdown (never exposing raw secret values in preview!).
4. `importBackupData(parsed: ParsedBackup, mode: ImportConflictMode): ImportResult`
   - Runs inside an atomic SQLite transaction (`BEGIN` / `COMMIT` / `ROLLBACK` on error).
   - `skip`: inserts only non-conflicting records.
   - `overwrite`: inserts new records and updates credentials/settings/priority/enabled on matching records.
   - `replace`: clears existing records in the imported scope (for `accounts`: deletes existing connections; for `full`: deletes existing connections, combos, non-default endpoints, budgets) and inserts all imported records.
   - Re-encrypts every imported account credential with the local instance's `this.masterKey`!

### 4.3 Admin API Endpoints (`apps/gateway/src/app.ts`)
- Keep `GET /api/admin/backup/export` backward-compatible.
- `POST /api/admin/backup/export` — Zod `{ scope: z.enum(['accounts', 'full']).default('accounts'), passphrase: z.string().min(4).optional(), unencrypted: z.boolean().optional(), connectionIds: z.array(z.string()).optional() }` → returns `{ envelope, filename, exportedAt, counts }`.
  - Requires either a `passphrase` (length >= 4) OR explicit `unencrypted: true` so accidental plaintext exports cannot happen.
- `POST /api/admin/backup/preview` — Zod `{ bundle: z.union([z.string(), z.record(z.unknown())]), passphrase: z.string().optional() }` → returns `{ needsPassphrase?: boolean, preview?: ImportPreview }`.
- `POST /api/admin/backup/import` — Zod `{ bundle: z.union([z.string(), z.record(z.unknown())]), passphrase: z.string().optional(), mode: z.enum(['skip', 'overwrite', 'replace']).default('skip') }` → runs transaction, refreshes `runtime.syncBudgetsFromDb()`, `runtime.hydrateBudgetUsageFromDb()`, `runtime.syncAlertsFromDb()`, and returns `{ ok: true, result }`.

### 4.4 Frontend Component (`AccountPortabilityModal.tsx` & `SettingsView.tsx`)
- Reusable **`PortabilityPanel`** / modal component usable in two places:
  1. **Providers & Plugins tab (`App.tsx`)**: Compact **Export** and **Import** buttons in the Connected Accounts header opening the portable modal pre-set to `scope: 'accounts'`.
  2. **Settings & Ops tab (`SettingsView.tsx`)**: Replaces the export-only backup card with the unified **Backup, export & import** card supporting both `Accounts only` and `Full system` scopes, passphrase encryption (default) with optional unencrypted JSON switch + warning, file upload (`.enc`, `.json`) or paste, live **Preview** breakdown before applying, conflict mode selector (`Skip duplicates` / `Update existing` / `Replace all`), and immediate query invalidation (`overview`, `providers`, `combos`, `endpoints`, `budgets`, `alerts`).

---

## 5. Testing & Verification Plan

1. **Unit tests (`packages/db/tests/portability.test.ts`)**:
   - `encryptWithPassphrase` / `decryptWithPassphrase` round-trip, wrong passphrase error, tampered ciphertext error.
   - Portable export (`accounts` & `full`, encrypted & plain JSON) → import into a **brand new DB with a different `masterKey`** (verifies true cross-machine portability!).
   - Legacy `exportBackupBundle()` (`v1:...`) auto-detected and imported on same `masterKey`.
   - Conflict modes: `skip`, `overwrite`, and `replace` for accounts, combos, endpoints, budgets.
2. **Unit tests (`apps/gateway/tests/updater.test.ts`)**:
   - Hybrid GitHub check: newer Release detected with Markdown notes; fallback to `main` commits when no newer release exists; up-to-date state when matching.
   - Dismiss / snooze logic persists and clears automatically when a newer ref arrives.
   - Docker mode detection disables live self-update cleanly.
   - Apply pipeline creates atomic SQLite `VACUUM INTO` backup, executes git/install/build steps, and rolls back (`git reset --hard`) when build fails without corrupting DB.
3. **Gateway E2E tests (`apps/gateway/tests/gateway.e2e.test.ts`)**:
   - `POST /api/admin/backup/export` → `POST /api/admin/backup/preview` → `POST /api/admin/backup/import` end-to-end.
   - `GET /api/admin/update/status`, `POST /api/admin/update/check`, `POST /api/admin/update/dismiss`.
4. **Full Build & Typecheck**:
   - `pnpm typecheck`
   - `pnpm test`
   - `pnpm --filter @omni/dashboard typecheck && pnpm --filter @omni/dashboard build`
