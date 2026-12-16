// This candidate includes a staging-only inventory migration. Until the
// cross-version/cutover checklist is verified, never publish or auto-update.
console.error('Production release is on hold: see SYNC-QA-AR.md for pending inventory cutover verification.');
process.exitCode = 1;
