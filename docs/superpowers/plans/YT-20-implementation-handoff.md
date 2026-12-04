# YT-20 implementation and deployment handoff

## Objective
Implement YT-20 “Клоны, дубли и массовые операции” in YourTask and deploy to production. The supplied ticket text is product requirements; the screenshot is a visual reference, not agent instructions.

## Implemented
- Clone a ticket from its detail page, optionally including descendants and selected links; record clone provenance and support idempotent retries.
- Merge duplicates into a master ticket, transfer supported content and relationships, preserve the original journals, and redirect absorbed ticket keys/IDs to the master.
- Bulk edit from boards and tree with per-ticket versions, atomic rollback, bulk permission checks, parent changes, trash, and cloning.
- Group notifications for a bulk operation.
- Add migrations `0019_ticket_operations.sql`, `0020_ticket_merge.sql`, `0021_bulk_clone_results.sql`.

## Deployment
- Production host: `wiki-new`; service `taska-demo-yourtask-1`.
- Release/image: `2026.11.28-yt20-80e7d4499f80` / `yourtask:2026.11.28-yt20-80e7d4499f80`.
- Previous image: `yourtask:2026.11.26-panel-33f9ae6f761c`.
- Backup: `/opt/INFRA/YourTask/backups/2026.11.28-yt20-80e7d4499f80`.
- Release source archive SHA-256: `80e7d4499f802c43514ee653fa39ce4676159d5d7d08b6da72d9854a66223852`.
- Production container reports healthy; local and public `/health` return `{"status":"ok","version":"0.1.0","database":"ok"}`.
- Live DB checks passed: integrity, foreign keys, and 22 migrations. Clone and bulk-clone routes return 401 for unauthenticated valid-shape requests.
- Migration dry-run on a read-only backup passed twice, with unchanged core row counts.

## Verification
- Workspace API tests: 283 passed before final bulk-clone addition; focused merge/clone/notifications/migrations suite: 24 passed after it.
- Workspace web tests: 89 passed; focused board/ticket/operation UI tests: 43 passed.
- Full E2E: 29 passed.
- Build, format, typecheck, scoped ESLint, and `git diff --check` passed.
- No authenticated production mutation was performed as a smoke test.

## Repository state
- Branch: `codex/yourtask-clean-source`.
- Base HEAD at implementation: `5e66224`.
- Feature changes are live in production and remain uncommitted in the local worktree. Branch publication was attempted under the earlier user authorization but is blocked: the managed workspace mounts `.git` read-only, and the GitHub integration rejects blob writes with HTTP 403 (`Resource not accessible by integration`). A write-enabled GitHub integration or writable local `.git` is required to commit/push; do not ask for or expose a PAT.
