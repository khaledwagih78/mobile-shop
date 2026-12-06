# Multi-Tenant SaaS (self-signup) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Turn the single-owner cloud into a shared multi-tenant SaaS where each shop self-registers (email + password + shop name), gets a database-isolated space, and syncs across its own devices from both the web link and a Windows installer.

**Architecture:** One new Supabase project. Every synced row carries `owner_id uuid` and the primary key becomes composite `(owner_id, id)`; Postgres RLS (`owner_id = auth.uid()`) enforces isolation centrally. The app gains an email/password account layer; on connecting a device to an account it adopts that account's cloud snapshot (wipe-then-pull). The existing offline-first sync engine is reused with the upsert conflict target and an explicit `owner_id` stamp as the only changes.

**Tech Stack:** React 18 + Vite 5, Dexie 4 (IndexedDB), `@supabase/supabase-js` v2 (Auth + PostgREST), Vitest + fake-indexeddb, Electron 45 / electron-builder.

**Spec:** `docs/superpowers/specs/2026-12-02-multi-tenant-saas-design.md`

## Global Constraints

- One shared Supabase project; **no `anon` access to any table** (storefront & repair-status deferred).
- Every synced table: `owner_id uuid NOT NULL DEFAULT auth.uid()`, PK `(owner_id, id)`; `settings` PK `(owner_id, key)`.
- RLS on every table, role `authenticated`: `USING (owner_id = auth.uid()) WITH CHECK (owner_id = auth.uid())`.
- No distributed build (web or desktop) may bake owner/service credentials or a service-role key. Only `VITE_SUPABASE_URL` + publishable key.
- Email confirmation **ON** (owner decision): signUp returns no session until the email is confirmed; the app shows a "check your email" state and writes nothing to the cloud before a session exists.
- Offline-first behaviour preserved; Arabic RTL UI; reuse `src/sync.js` (keep the already-landed fixes: paged reconcile, push-time `_at`, bootstrap-admin skip).
- `SYNC_TABLES` list in `src/sync.js` is the authoritative set of tenant tables.

## Review Focus

- **Cross-tenant read/write via any table** — tenant B using its own token must get zero rows of tenant A and be unable to upsert a row carrying A's `owner_id`. (Task 8)
- **Cross-tenant id collision** — two tenants that both minted the same random bigint `id` must both keep their row (composite PK). (Task 8)
- **Local-data contamination on connect** — a device holding demo/previous-shop rows that signs in must NOT upload them into the tenant; local is replaced by cloud. (Task 5)
- **Missing session on first write** — a write attempted before the auth session exists must not silently drop the row; onboarding blocks writes until signed in. (Task 4, Task 6)
- **Cloud file-backup in a shared bucket** — the SaaS build must not run the shared-bucket backup at all. (Task 7)

---

### Task 1: New multi-tenant database schema

**Files:**
- Create: `supabase/schema.saas.sql`
- Reference: `supabase/schema.sql` (current single-tenant), `src/sync.js` (`SYNC_TABLES`)

**Interfaces:**
- Produces: a SQL script that, applied to a fresh project, creates every `SYNC_TABLES` table as `(owner_id uuid NOT NULL DEFAULT auth.uid(), id int8 NOT NULL, data jsonb, _at timestamptz)` with `PRIMARY KEY (owner_id, id)`; `settings` as `(owner_id, key text, data jsonb, _at)` PK `(owner_id, key)`; per-table RLS policy `tenant_all` for `authenticated` `USING (owner_id = auth.uid()) WITH CHECK (owner_id = auth.uid())`; RLS enabled; **no `anon` grants**; **no `backups` storage bucket/policy**; **no `public_catalog` view**; **no `repair_status` function**.

- [ ] **Step 1: Write the schema** generating all tables from the `SYNC_TABLES` list plus `settings`, using `CREATE TABLE IF NOT EXISTS`, composite PKs, `ALTER TABLE … ENABLE ROW LEVEL SECURITY`, and one `tenant_all` policy per table. Copy the table list verbatim from `src/sync.js`.
- [ ] **Step 2: Create the new Supabase project** (dashboard) and record its URL + publishable key. In Auth settings: enable email signups and keep "Confirm email" **ON**.
- [ ] **Step 3: Apply `schema.saas.sql`** to the new project (SQL editor).
- [ ] **Step 4: Verify** — query `pg_policies`: every tenant table has exactly one policy and `rowsecurity = true`; confirm no policy grants `anon`. Expected: one `tenant_all` row per table, zero `anon` policies.
- [ ] **Step 5: Auth URL configuration** (dashboard, email confirmation is ON) — set **Site URL** to the web app (`https://khaledwagih78.github.io/mobile-shop/`) and add it to the redirect allow-list, so the confirmation email link lands back on the app.
- [ ] **Step 6: Commit** `supabase/schema.saas.sql`.

---

### Task 2: Cloud account layer in `supabase.js`

**Files:**
- Modify: `src/supabase.js`
- Test: `tests/cloudAccount.test.js`

**Interfaces:**
- Produces:
  - `signUpTenant(email, password) -> { ok, error? }` — `supabase.auth.signUp`; with confirmation ON there is no session until the email is confirmed (returns `status: 'needsEmailConfirm'`).
  - `signInCloud(email, password) -> { ok, error? }` (exists; keep).
  - `signOutCloud() -> void` (exists; extended in Task 5 to clear the local binding).
  - `currentTenantId() -> Promise<string|null>` — `auth.getUser()` id, or null.
  - `cloudSignedIn() -> Promise<boolean>` (exists; keep).
- Consumes: `supabase` client (Task: existing), now built from the SaaS `.env` (Task 7).

- [ ] **Step 1: Write failing tests** in `tests/cloudAccount.test.js`: with `supabase === null` (unconfigured build), `signUpTenant` resolves `{ ok:false, error: <arabic string> }` and `currentTenantId()` resolves `null`. (Mirrors existing null-guard tests.)
- [ ] **Step 2: Run** `npx vitest run tests/cloudAccount.test.js` → FAIL (functions undefined).
- [ ] **Step 3: Implement** `signUpTenant` and `currentTenantId` in `src/supabase.js` with the null-guards matching `signInCloud`.
- [ ] **Step 4: Run** the test → PASS.
- [ ] **Step 5: Commit.**

---

### Task 3: Stamp `owner_id` on push + composite upsert target

**Files:**
- Modify: `src/sync.js` (`pushIncremental`)
- Test: `tests/sync.test.js` (extend)

**Interfaces:**
- Consumes: `currentTenantId()` (Task 2).
- Produces: pushed rows are `{ owner_id, id, data, _at }`; upsert conflict target is `'owner_id,id'` for tenant tables and `'owner_id,key'` for `settings`. A pure helper `buildPushRow(record, ownerId, at) -> { owner_id, id, data, _at }` is exported for testing.

- [ ] **Step 1: Write failing test** `buildPushRow stamps owner_id/id/_at`: `buildPushRow({id:5,updatedAt:'x'}, 'uid-1', 't0')` deep-equals `{ owner_id:'uid-1', id:5, data:{id:5,updatedAt:'x'}, _at:'t0' }`.
- [ ] **Step 2: Run** `npx vitest run tests/sync.test.js` → FAIL.
- [ ] **Step 3: Implement** `buildPushRow` and use it in `pushIncremental`; read `ownerId = await currentTenantId()` once per push and abort the push (return an error) if it is null; change `onConflict` to `'owner_id,id'` (tenant tables) and `'owner_id,key'` (settings).
- [ ] **Step 4: Run** the test → PASS, then full `npx vitest run` → all green.
- [ ] **Step 5: Commit.**

---

### Task 4: Guarded sign-up/connect flow (session before any write)

**Files:**
- Modify: `src/supabase.js` (or a new `src/account.js`), `src/sync.js` (export the bind entry point)
- Test: `tests/accountBind.test.js`

**Interfaces:**
- Produces: `connectAccount({ mode:'signup'|'signin', email, password, shopName? }) -> { ok, status, error? }` where `status` is one of `'active'` (session established) or `'needsEmailConfirm'` (signup succeeded but Supabase returned no session — email confirmation ON). Only when a session exists does it write `bizName = shopName` and call the adopt-cloud bind (Task 5). On `signin` it also surfaces an unconfirmed-email error clearly. No local→cloud write happens before a session resolves.
- Consumes: `signUpTenant`/`signInCloud` (Task 2), `bindToTenant` (Task 5).
- Note: email confirmation is ON, so `signUp` returns no session; the pending shop name is held locally and written on the first confirmed sign-in.

- [ ] **Step 1: Write failing test**: calling `connectAccount` with a stubbed failing auth returns `{ ok:false }` and performs **no** settings write and **no** bind (spy asserts zero calls).
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement** `connectAccount`, ordering auth → settings → bind, short-circuiting on auth failure.
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit.**

---

### Task 5: Adopt-cloud on bind + rekey the sync bootstrap guard

**Files:**
- Modify: `src/sync.js` (bootstrap guard, new `bindToTenant`), `src/supabase.js` (`signOutCloud` clears binding)
- Test: `tests/sync.test.js` (extend)

**Interfaces:**
- Produces:
  - `bindToTenant(tenantId) -> Promise<void>` — if `localStorage 'kerp_bound_tenant' !== tenantId`: clear every `SYNC_TABLES` table + `settings` (keep device-local prefs in `localStorage`), clear `kerp_last_push_at`/`kerp_last_pull_at`/`kerp_last_reconcile_at`, set `kerp_bound_tenant = tenantId`, then `syncAll({ forceFull:true })` (full pull adopts the tenant).
  - A pure `shouldPullFirst({ boundTenant, sessionTenant }) -> boolean` replacing the `neverPushed && localEmpty` heuristic: pull-first exactly when a freshly-bound tenant has no local push cursor.
  - `signOutCloud()` additionally clears `kerp_bound_tenant` and local business data so the next account starts clean.
- Consumes: `currentTenantId()`.

- [ ] **Step 1: Write failing tests** for `shouldPullFirst` (true on fresh bind with no push cursor; false once bound and pushed) and that `bindToTenant` to a *different* tenant id clears the local `items` table (fake-indexeddb). Assertions use the exact localStorage keys above.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement** `shouldPullFirst`, `bindToTenant`, and the `signOutCloud` extension; replace the `localEmpty` branch in `syncAll` with the account-identity guard.
- [ ] **Step 4: Run** → PASS; full `npx vitest run` green.
- [ ] **Step 5: Commit.**

---

### Task 6: Account UI (signup / sign-in, Arabic) and onboarding order

**Files:**
- Create: `src/pages/Account.jsx`
- Modify: `src/components/SetupWizard.jsx` / `src/pages/Settings.jsx` (entry points), router in `src/App.jsx`
- Test: manual (browser) — no unit test; covered by Task 8 end-to-end.

**Interfaces:**
- Consumes: `connectAccount` (Task 4), `cloudSignedIn` (Task 2).
- Produces: a first-run screen offering **«إنشاء حساب»** (email + password + shop name) and **«تسجيل الدخول»** (email + password); on success routes into the app. The cloud card in `Settings.jsx` is replaced by account status + sign-out. The local-PIN login still governs staff access *within* a signed-in tenant.

- [ ] **Step 1: Build** `Account.jsx` with the two Arabic forms wired to `connectAccount`, error display, a "signed in as <email>" state, and a **"check your email to confirm" state** shown when `status === 'needsEmailConfirm'` (with a "resend"/"I've confirmed, sign in" affordance). The held shop name is applied on the first confirmed sign-in.
- [ ] **Step 2: Gate onboarding** so a brand-new install shows `Account.jsx` before any data-entry/setup step; a signed-in device skips straight in.
- [ ] **Step 3: Replace** the old owner cloud-connect card in `Settings.jsx` with account status + «تسجيل الخروج» (calls extended `signOutCloud`).
- [ ] **Step 4: Verify** in the browser pane against the new project: signup creates a session, shop name is saved, app loads. (Full isolation check is Task 8.)
- [ ] **Step 5: Commit.**

---

### Task 7: SaaS build config + disable shared cloud-file backup

**Files:**
- Create: `.env.saas` (URL + publishable key only), scripts in `package.json`
- Modify: `src/cloudBackup.js` (`maybeAutoCloudBackup` no-op unless a per-owner backup is configured), `src/sync.js` (startup backup call guard)
- Test: `tests/cloudBackup.test.js` (extend)

**Interfaces:**
- Produces: `npm run build` and a `electron:build:saas` script that build against `.env.saas`; `maybeAutoCloudBackup()` returns immediately in SaaS builds (no shared-bucket upload/list/prune).

- [ ] **Step 1: Write failing test** that `maybeAutoCloudBackup()` performs no storage call when the shared-bucket backup is not configured.
- [ ] **Step 2: Run** → FAIL.
- [ ] **Step 3: Implement** the guard; add `.env.saas` (no creds) and the build scripts (web default build points at SaaS project; `electron:build:saas` for the customer installer, no baked owner creds).
- [ ] **Step 4: Verify** — `vite build` then grep `dist/` for the owner email / `service_role` / `OWNER_PASSWORD`: expect **zero** matches. Run the backup test → PASS.
- [ ] **Step 5: Commit.**

---

### Task 8: Two-tenant isolation acceptance test

**Files:**
- Create: `scripts/isolation-check.mjs` (node, uses two freshly-signed-up tenant tokens against the new project)
- Test: this script IS the test.

**Interfaces:**
- Consumes: the deployed SaaS project URL + publishable key.

- [ ] **Step 1: Write** `isolation-check.mjs`: sign up tenant A and tenant B; A inserts an item; assert (a) B's `GET items` returns 0 rows, (b) B cannot upsert a row with A's `owner_id` (RLS rejects / row not visible to A afterward), (c) A and B may both hold the **same** `id` without conflict, (d) `anon` (key only, no token) gets 0 rows on every tenant table.
- [ ] **Step 2: Run** `node scripts/isolation-check.mjs` → every assertion passes; print a clear PASS summary.
- [ ] **Step 3: Fix** any failure in `schema.saas.sql`/policies and re-run until green.
- [ ] **Step 4: Commit** the script and any schema fixes.

---

### Task 9 (deferred — do only if the owner asks now): migrate Khaled's shop as tenant #1

**Files:** `scripts/migrate-owner-into-saas.mjs`

- [ ] Sign up Khaled's own account in the new project; read his rows from the current project and upsert them under his new `owner_id` (paged, count-verified, like the earlier migration). Out of scope unless requested; the current project keeps working untouched until then.
