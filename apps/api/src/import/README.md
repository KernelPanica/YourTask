# Taiga mapping and preview

Imports are neutral by default. Names such as Core and General do not select a destination department. Supply explicit `projectMap` and `statusMap`/`statusByType` in the existing configuration format. Unmapped projects and statuses are reported as decisions/losses and their tickets are not written.

The historical organization suggestions are data in `taiga-profile.ts`, enabled only with `"profile":"aos-legacy"`; see `examples/aos-legacy.json`. This preserves the former project suggestions but still requires explicit status mapping and ambiguous-project decisions. Explicit project mappings override the profile. Existing ticket IDs, imported source identities and ticket keys are unchanged.

Run `npm run import:taiga -- --preview --taiga EXPORT.json --config MAP.json` from apps/api for a source-only JSON preview. It needs no database, creates no report or attachment files, and lists source projects/statuses and unresolved decisions. It cannot be combined with `--apply` or `--roadmap`. The existing SQLite dry run can then rehearse reconciliation on a private copy. PostgreSQL still requires a separately prepared database/storage copy.
