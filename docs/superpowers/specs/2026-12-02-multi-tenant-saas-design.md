# Multi-Tenant SaaS (self-signup) — Design

Date: 2026-12-02
Owner/author: Khaled (product owner & seller)
Status: Approved 2026-12-02 (owner confirmed; repair-status link deferred)

## Intent & why

Khaled sells this ERP as a product to many independent shops. Today the app's
features are complete, but its **cloud/account layer is single-tenant**: the
cloud is locked to one hardcoded owner account (`auth.uid() = <owner uuid>`),
so only Khaled's own shop can sync. To sell to many customers, each customer
needs their **own private, synced, isolated** space in one shared cloud.

The driving requirement: a shop opens the product (web link **or** installed
Windows app), creates its own account (email + password + shop name), and gets
a working ERP whose data syncs across that shop's devices and is **invisible to
every other shop and to Khaled's other shops**. Cross-tenant data visibility is
the single most important thing to prevent (it is exactly the exposure class
that was just remediated in this project).

## Goals

- Self-service signup inside the app: email + password + shop name → a new
  isolated tenant, usable immediately.
- Email/password sign-in on any device pulls that tenant's data (multi-device
  sync), reusing the existing offline-first Dexie↔Supabase sync engine.
- Hard tenant isolation enforced in the database (RLS), not in app code.
- Works from **both** delivery channels: the public web link and a distributable
  Windows installer — neither bakes any credentials.
- Offline-first behaviour preserved: the app works with no connection and syncs
  when online.

## Non-goals (explicitly out of this step)

- Billing / subscriptions / payment collection. New tenants start on a
  trial/free entitlement via the existing `trial.js`/`license.js`; charging is a
  later, separate project.
- Email verification / confirmation on signup (deferred; see Decisions).
- Per-tenant public storefront (`public_catalog`) — deferred.
- Admin/operator dashboard over all tenants — deferred.
- Polished password-reset UX (a basic Supabase reset is acceptable).

## Anti-goals (failure even if it "works")

- Any path by which one tenant can read or write another tenant's rows.
- Any distributed build (web or desktop) that contains owner/service
  credentials or a service-role key.
- Breaking or risking Khaled's currently-working single-tenant setup before the
  new system is proven.

## Constraints

- Current data model: every synced table is `{ id bigint, data jsonb, _at }`;
  `settings` is `{ key text, data jsonb, _at }`. Ids are random bigints from
  `nextId()` assigned per device, so **ids can collide across tenants**.
- Supabase limits: Free (500 MB DB, auto-pause after 1 week, no backups) is only
  adequate for a pilot; Pro ($25/mo ≈ $300/yr, 8 GB DB, backups, no pause) is the
  realistic production tier. Cost is a single shared bill, not per-customer.
- Auth model today is two layers: a **local PIN** login for the program
  (`المدير`/1234, device-local) and a **separate cloud sign-in**
  (`signInCloud`). The SaaS account (email+password) becomes the primary
  identity; local PIN users remain *within* a tenant.
- Arabic RTL UI; reuse the existing sync engine (`src/sync.js`) with minimal
  change.

## Approaches considered

1. **Shared multi-tenant project, per-row `owner_id`, RLS = `owner_id =
   auth.uid()`** — one Supabase project; every row tagged with its tenant; the
   database enforces isolation. Self-signup via Supabase Auth. **Chosen.** One
   bill, scales to hundreds of shops, isolation enforced centrally, reuses the
   sync engine.
2. **One Supabase project per customer** — simplest isolation, but manual
   provisioning per customer and unmanageable past a handful. Rejected by the
   product goal (many customers). *(Rejected.)*
3. **Local-only, no cloud for customers** — zero cost, zero isolation risk, but
   no multi-device sync or backup, which is the whole point. *(Rejected.)*

## Decisions made (author's calls — flag if wrong)

- **Fresh Supabase project** built multi-tenant from the start, rather than
  rewriting the live single-tenant project. Khaled's own shop becomes one tenant
  in it (data migration optional and can come later); the current project stays
  untouched as his personal setup until the new one is proven.
- **Schema:** add `owner_id uuid NOT NULL DEFAULT auth.uid()` to every synced
  table; primary key becomes composite **`(owner_id, id)`** so per-device random
  ids can never collide across tenants. `settings` PK becomes `(owner_id, key)`.
- **RLS:** one policy per table for role `authenticated`:
  `USING (owner_id = auth.uid()) WITH CHECK (owner_id = auth.uid())`. No `anon`
  access at all (storefront deferred).
- **Signup:** Supabase email/password signup enabled; **email confirmation OFF
  at first** for frictionless onboarding (can enable later with SMTP). Shop name
  captured at signup and stored in the tenant's settings.
- **Sync rewiring:** the client sends `{ id, data, _at }`; `owner_id` is filled
  by the DB default (`auth.uid()`) on insert, and upsert conflict target becomes
  `(owner_id, id)`. Pull/reconcile are automatically tenant-scoped by RLS, so the
  existing `_at` cursor and id-reconcile logic are unchanged beyond the conflict
  target. The recently-fixed sync bugs (paged reconcile, push-time `_at`,
  pull-first-when-empty, bootstrap-admin handling) carry over.
- **Delivery:** one "customer" build config (web + a no-credentials Windows
  installer) points at the new project's URL + publishable key with signup on.
  The existing OWNER build (baked creds) is retired for distribution.
- **Entitlement:** new tenants start on the existing trial/free plan; billing is
  a later project.

## Decisions from design review (author's calls)

A builder review of this doc surfaced five issues; resolutions:

- **Cloud encrypted-file backup is DISABLED for the SaaS build (Q1).** The
  current shared `backups` Storage bucket grants every authenticated user full
  read/list/delete over the whole bucket (cross-tenant hole), and it is gated on
  baked owner creds anyway. The new project will **not** carry that bucket/policy
  over. Data durability for tenants is provided by the Postgres sync itself plus
  Supabase Pro's automatic backups. A per-tenant encrypted file backup (uploads
  under `${auth.uid()}/…` with `storage.objects` RLS) is a later item.
- **First-connect semantics = adopt-cloud, account-first (Q2).** Onboarding puts
  account creation / sign-in **first**, before any data entry. On connecting a
  device to a tenant, local business data is **replaced** by the tenant's cloud
  snapshot (wipe-then-pull), so (a) a brand-new tenant starts clean, (b) signing
  in on another device loads exactly that account's data, and (c) leftover
  demo/previous-shop rows on a repurposed device can never flow up into a
  tenant. The `src/sync.js` bootstrap guard must be rekeyed off the account
  identity (a stored "bound account id"), **not** the current
  `neverPushed && localEmpty` heuristic.
- **`owner_id` is set explicitly on every pushed row from the session user (Q4)**,
  belt-and-suspenders with the DB `DEFAULT auth.uid()`. No local→cloud write
  happens before a Supabase session exists.
- **Email confirmation is ON (owner decision, 2026-12-05).** Chosen for security
  (prevents fake/abusive signups on open registration). Consequences folded into
  the plan:
  - `signUp` returns **no session**; onboarding shows a "confirm your email"
    state. The tenant's first writes (shop-name settings, first sync) happen only
    after the confirmed sign-in establishes a session — never before.
  - Supabase **Auth URL configuration** must list the app's Site URL +
    redirect allow-list so the confirmation link lands back on the app; after
    confirming in a browser the user signs in (web) or reopens and signs in
    (desktop).
  - Email delivery uses Supabase's built-in email (low rate limit, fine to
    start); a custom SMTP is a later item for volume. Arabic email templates are
    deferred polish.
- **Entitlement (`plan`) stays self-asserted in `settings` for now (Q5)**, since
  billing is deferred. It moves to a server-side boundary when billing lands.
- **Public repair-status tracking link (Q3): DEFERRED, pending owner confirmation.**
  The shipped `repair_status` anon SECURITY DEFINER function filters by token
  only (no `owner_id`) → carrying it over unchanged would read across tenants.
  Default plan: turn it off for this step (like the storefront) and make it
  tenant-aware in a later step. **Owner confirmed (2026-12-02): deferred.** The
  app may keep minting `trackToken`s harmlessly; the public function/link is off
  until a later tenant-aware step.

## Left to the builder

- Exact per-table RLS policies and the composite-key migration SQL for all
  sync tables + `settings`.
- The signup/sign-in UI (Arabic), how it relates to the existing local-PIN
  login and the setup wizard, and the "create shop" first-run flow.
- Whether/when to migrate Khaled's existing shop data into the new project under
  his tenant.
- An explicit **isolation test**: two tenants, confirm neither can read nor
  write the other's rows (via the app and via direct REST with each tenant's
  token).
- Handling sign-out / switching accounts on a shared device (local data scoping).
