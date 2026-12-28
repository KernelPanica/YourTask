# Scheduled automation retries

Failed transitions can be retried after correcting the ticket, workflow or rule author's access. Automatic execution retries a matching failed target at most once every five minutes. An authorized administrator can use the existing Run action to retry immediately. Each attempt rechecks the enabled rule version, current author permissions, TQL selection and canonical transition requirements.

The unique `(rule_id, period_key, target_key)` slot remains permanent after success. Creation slots also remain permanent after failure; retries apply only to transitions. Concurrent executions serialize on the rule row before inspecting and claiming the slot.

Before a failed transition releases its slot, its complete original row moves to `automation_schedule_failed_runs` in the same transaction as the replacement attempt. The original ID, rule version, target, period, timestamp and error remain intact. The journal includes both active slots and archived failures, newest first, with its existing 100-entry limit. A failed retry restarts the automatic five-minute delay. A successful retry cannot apply again for that slot.

SQLite migration `0070_automation_schedule_retries.sql` and PostgreSQL migration `0033_automation_schedule_retries.sql` add the archive and its journal index. Historical migrations and existing identifiers are unchanged.

Focused local verification:

```sh
npm test --workspace @yourtask/api -- tests/automation-schedules.test.ts
```

Before rollout, run the same suite with `TEST_POSTGRES_SUITE_URL` pointing to an authorized disposable PostgreSQL instance, and verify concurrent runs through separate app connections. The SQLite concurrency tests share one database handle and do not establish PostgreSQL cross-process locking behavior.
