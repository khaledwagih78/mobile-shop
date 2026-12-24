# Invoice approval and central review pilot — not approved for production rollout

Normal new sales are not blocked by the manager-approval workflow and continue
to use the local transaction and existing outbox. Posted sale/purchase edit,
cancel and restore now validate the existing local manager credential and exact
revision in the same transaction that performs the operation. The default manager
PIN must be changed in Users before approving. Existing operations password
still applies to cancellation/restoration if configured. The PIN is never added
to an audit or review record; the actor, manager identity, reason, revision,
branch/device/time and before/after snapshots are recorded. A local transaction
replay cannot apply an old revision twice.

Review receipts are separate from invoice approval. They are durable records in
the existing audit log and use the existing owner-scoped sync/outbox, so a new
device that pulls the same shop can see the recorded review. Each receipt uses a
stable ID; a retry reuses that ID. If several managers review concurrently,
separate receipts document each observation, but display one reviewed status for
that operation/outcome. Legacy localStorage review marks remain labeled local and
can be reviewed again, not silently converted into authenticated central records.
Previously acknowledged operations that never uploaded review projections are not
fabricated or automatically backfilled. Invoice correction details are in the
audit log; the operation review inbox projects the first 40 lines per snapshot
for display.

This remains application-level manager reauthentication, not server-authenticated
employee identity. Current SaaS cloud authentication identifies the account/shop
owner, not the individual employee; a modified client or old deployed app can
bypass local approval. Existing sync remains per-table, not a single atomic
server posting of invoices with related stock/journal movements. The included
staging SQL adds append-only protection for the new review-receipt type only
when the existing stock-sync-v1 epoch is enabled; it is not applied here. Real
server enforcement would need employee authentication, an atomic document
mutation and posting RPC with idempotency and revision/tenant checks, protected
audit grants, migration and rollback verification on disposable infrastructure.
No real tenant or data was touched. Do not apply this SQL to production or publish
this build based on the mocked tests.

Before rollout, test a disposable service and two independently authenticated
test devices; edit/cancel/restore only with approved exact revision, normal
offline sales replay once, stale competing revision is not applied to stock or
accounting, old client cannot bypass policy, manager identity is server-verified,
review receipt replay has one logical result, and audit/approval data are retained
when restoring or migrating. Reconcile existing real business records read-only
first; do not generate opening adjustments during upgrade.
