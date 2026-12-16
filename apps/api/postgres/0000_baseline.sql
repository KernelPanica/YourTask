-- PostgreSQL baseline generated from the current canonical migrations.
-- Not a SQLite data conversion; existing installations need a separate explicit migration.

CREATE TABLE "access_grants" (
	"id" text PRIMARY KEY NOT NULL,
	"subject_kind" text NOT NULL CHECK ("subject_kind" IN ('person', 'team', 'guild', 'team_pm', 'guild_lead', 'everyone')),
	"subject_id" text,
	"space_id" text ,
	"branch_id" text ,
	"field_key" text,
	"field_value" text,
	"profile_id" text NOT NULL ,
	"is_test" bigint DEFAULT 0 NOT NULL,
	"created_by" text ,
	"created_at" bigint NOT NULL,
	CHECK (("subject_kind" IN ('person', 'team', 'guild') AND "subject_id" IS NOT NULL) OR ("subject_kind" = 'everyone' AND "subject_id" IS NULL) OR "subject_kind" IN ('team_pm', 'guild_lead')),
	CHECK (("field_key" IS NULL) = ("field_value" IS NULL))
);

CREATE TABLE "access_profiles" (
	"id" text PRIMARY KEY NOT NULL,
	"key" text NOT NULL,
	"name" text NOT NULL,
	"rights" text DEFAULT '{}' NOT NULL,
	"is_system" bigint DEFAULT 0 NOT NULL,
	"is_test" bigint DEFAULT 0 NOT NULL,
	"created_at" bigint NOT NULL,
	"updated_at" bigint NOT NULL
);

CREATE TABLE "attachment_settings" (
	"id" bigint PRIMARY KEY NOT NULL CHECK ("id" = 1),
	"max_file_bytes" bigint NOT NULL,
	"max_ticket_bytes" bigint NOT NULL,
	"max_space_bytes" bigint NOT NULL,
	"allowed" text NOT NULL,
	"updated_by" text ,
	"updated_at" bigint NOT NULL
, custom_types TEXT NOT NULL DEFAULT '[]');

CREATE TABLE "attachment_uploads" (
	"id" text PRIMARY KEY NOT NULL,
	"ticket_id" text NOT NULL ,
	"user_id" text NOT NULL ,
	"name" text NOT NULL,
	"kind" text NOT NULL,
	"size" bigint NOT NULL,
	"received" bigint DEFAULT 0 NOT NULL,
	"created_at" bigint NOT NULL,
	"updated_at" bigint NOT NULL
);

CREATE TABLE "attachments" (
	"id" text PRIMARY KEY NOT NULL,
	"ticket_id" text NOT NULL ,
	"name" text NOT NULL,
	"kind" text NOT NULL,
	"mime" text NOT NULL,
	"size" bigint NOT NULL,
	"sha256" text NOT NULL,
	"storage_key" text NOT NULL,
	"uploaded_by" text ,
	"created_at" bigint NOT NULL
);

CREATE TABLE "auth_flows" (
	"state_hash" text PRIMARY KEY NOT NULL,
	"nonce" text NOT NULL,
	"code_verifier" text NOT NULL,
	"method" text NOT NULL CHECK ("method" IN ('password', 'google')),
	"require_mfa" bigint DEFAULT 0 NOT NULL,
	"return_to" text NOT NULL,
	"created_at" bigint NOT NULL,
	"expires_at" bigint NOT NULL
);

CREATE TABLE backup_settings (
  id bigint PRIMARY KEY CHECK (id = 1),
  enabled bigint NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  hour_utc bigint NOT NULL DEFAULT 2 CHECK (hour_utc BETWEEN 0 AND 23),
  retention_days bigint NOT NULL DEFAULT 30 CHECK (retention_days BETWEEN 1 AND 365),
  last_run_at bigint,
  last_success_at bigint,
  last_error TEXT,
  running_since bigint,
  last_scheduled_day TEXT
);

CREATE TABLE "board_prefs" (
	"board_id" text NOT NULL ,
	"user_id" text NOT NULL ,
	"prefs" text NOT NULL,
	"updated_at" bigint NOT NULL,
	PRIMARY KEY ("board_id", "user_id")
);

CREATE TABLE "board_ranks" (
	"board_id" text NOT NULL ,
	"ticket_id" text NOT NULL ,
	"rank" real NOT NULL,
	PRIMARY KEY ("board_id", "ticket_id")
);

CREATE TABLE board_template_instances (
  actor_id TEXT NOT NULL ,
  request_id TEXT NOT NULL,
  template_id TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  board_id TEXT NOT NULL ,
  created_at bigint NOT NULL,
  PRIMARY KEY(actor_id, request_id)
);

CREATE TABLE board_templates (
  id TEXT PRIMARY KEY NOT NULL,
  space_id TEXT NOT NULL ,
  name TEXT NOT NULL,
  config TEXT NOT NULL,
  parameter_kind TEXT CHECK (parameter_kind IS NULL OR parameter_kind IN ('team', 'guild')),
  version bigint NOT NULL DEFAULT 1,
  created_by TEXT NOT NULL ,
  is_test bigint NOT NULL DEFAULT 0,
  created_at bigint NOT NULL,
  updated_at bigint NOT NULL
);

CREATE TABLE "boards" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"kind" text DEFAULT 'custom' NOT NULL CHECK ("kind" IN ('custom', 'mine')),
	"space_id" text ,
	"owner_id" text ,
	"query" text NOT NULL,
	"lanes" text DEFAULT 'none' NOT NULL,
	"sort" text DEFAULT 'due' NOT NULL,
	"done_days" bigint DEFAULT 14 NOT NULL,
	"chips" text DEFAULT '["type"]' NOT NULL,
	"zones" text NOT NULL,
	"is_test" bigint DEFAULT 0 NOT NULL,
	"created_by" text,
	"created_at" bigint NOT NULL,
	"updated_at" bigint NOT NULL, "tql_lanes" text DEFAULT '[]' NOT NULL, "tql_chips" text DEFAULT '[]' NOT NULL,
	CHECK (("space_id" IS NULL) != ("owner_id" IS NULL))
);

CREATE TABLE bot_notification_credentials (
  user_id text PRIMARY KEY NOT NULL ,
  subject text NOT NULL,
  token_hash text NOT NULL UNIQUE,
  created_at bigint NOT NULL,
  expires_at bigint NOT NULL
);

CREATE TABLE bot_ticket_credentials (
  id text PRIMARY KEY NOT NULL,
  user_id text NOT NULL UNIQUE ,
  subject text NOT NULL,
  client text NOT NULL,
  token_hash text NOT NULL UNIQUE,
  expires_at bigint NOT NULL
);

CREATE TABLE bot_ticket_plans (
  id text PRIMARY KEY NOT NULL,
  user_id text NOT NULL ,
  subject text NOT NULL,
  client text NOT NULL,
  credential_id text NOT NULL,
  ticket_id text NOT NULL,
  ticket_key text NOT NULL,
  expected_version bigint NOT NULL CHECK (expected_version >= 1),
  diff text NOT NULL,
  revision text NOT NULL,
  undo_of text ,
  execution_hash text NOT NULL UNIQUE,
  expires_at bigint NOT NULL,
  confirmed_at bigint,
  confirmed_revision text,
  applied_version bigint,
  idempotency_hash text,
  CHECK ((confirmed_at IS NULL) = (confirmed_revision IS NULL)),
  CHECK (confirmed_revision IS NULL OR confirmed_revision = revision),
  CHECK ((applied_version IS NULL) = (idempotency_hash IS NULL)),
  CHECK (applied_version IS NULL OR confirmed_at IS NOT NULL)
);

CREATE TABLE "catalog_profiles" (
	"user_id" text PRIMARY KEY NOT NULL ,
	"username" text NOT NULL,
	"full_name" text,
	"nickname" text,
	"telegram" text,
	"vk" text,
	"city" text,
	"timezone" text,
	"portfolio" text,
	"role_title" text,
	"membership_status" text,
	"joined_at" text,
	"tenure" text,
	"availability_hours" bigint,
	"gitea_login" text,
	"perforce_login" text,
	"masks" text DEFAULT '{}' NOT NULL,
	"revision" bigint DEFAULT 0 NOT NULL,
	"synced_at" bigint NOT NULL
);

CREATE TABLE "catalog_state" (
	"key" text PRIMARY KEY NOT NULL,
	"value" text NOT NULL
);

CREATE TABLE "comment_mentions" (
	"comment_id" text NOT NULL ,
	"kind" text NOT NULL CHECK ("kind" IN ('person', 'ticket')),
	"target_id" text NOT NULL,
	PRIMARY KEY("comment_id", "kind", "target_id")
);

CREATE TABLE "dev_yourwiki_access" (
	"document_id" text NOT NULL ,
	"subject" text NOT NULL,
	"original" bigint DEFAULT 0 NOT NULL,
	PRIMARY KEY("document_id", "subject")
);

CREATE TABLE "dev_yourwiki_documents" (
	"id" text PRIMARY KEY NOT NULL,
	"title" text NOT NULL,
	"state" text DEFAULT 'active' NOT NULL CHECK ("state" IN ('active', 'trashed', 'deleted')),
	"open_to_all" bigint DEFAULT 1 NOT NULL,
	"original_url" text,
	"updated_at" bigint NOT NULL
);

CREATE TABLE "dev_yourwiki_requests" (
	"id" text PRIMARY KEY NOT NULL,
	"document_id" text NOT NULL ,
	"subject" text NOT NULL,
	"created_at" bigint NOT NULL
);

CREATE TABLE "dimension_options" (
	"id" text PRIMARY KEY NOT NULL,
	"dimension_id" text NOT NULL ,
	"label" text NOT NULL,
	"position" bigint NOT NULL
);

CREATE TABLE "dimensions" (
	"id" text PRIMARY KEY NOT NULL,
	"key" text NOT NULL,
	"name" text NOT NULL,
	"kind" text NOT NULL CHECK ("kind" IN ('people_group', 'list')),
	"source" text CHECK ("source" IN ('feature_teams', 'guilds')),
	"multiple" bigint DEFAULT 0 NOT NULL,
	"is_system" bigint DEFAULT 0 NOT NULL,
	"is_test" bigint DEFAULT 0 NOT NULL,
	"created_at" bigint NOT NULL,
	"updated_at" bigint NOT NULL,
	CHECK (("kind" = 'people_group' AND "source" IS NOT NULL) OR ("kind" = 'list' AND "source" IS NULL))
);

CREATE TABLE "estimate_converter_entries" (
	"id" text PRIMARY KEY NOT NULL,
	"space_id" text ,
	"scale_id" text NOT NULL ,
	"value_id" text ,
	"min_days" real NOT NULL CHECK ("min_days" >= 0),
	"max_days" real NOT NULL,
	CHECK ("max_days" >= "min_days")
);

CREATE TABLE "estimate_scale_values" (
	"id" text PRIMARY KEY NOT NULL,
	"scale_id" text NOT NULL ,
	"label" text NOT NULL,
	"position" bigint NOT NULL
);

CREATE TABLE "estimate_scales" (
	"id" text PRIMARY KEY NOT NULL,
	"key" text NOT NULL,
	"name" text NOT NULL,
	"kind" text NOT NULL CHECK ("kind" IN ('ordinal', 'numeric')),
	"unit" text,
	"is_system" bigint DEFAULT 0 NOT NULL,
	"is_test" bigint DEFAULT 0 NOT NULL,
	"created_at" bigint NOT NULL,
	"updated_at" bigint NOT NULL
);

CREATE TABLE "event_queue" (
	"id" text PRIMARY KEY NOT NULL,
	"channel" text NOT NULL,
	"user_id" text NOT NULL ,
	"kind" text NOT NULL,
	"payload" text NOT NULL,
	"live_key" text,
	"created_at" bigint NOT NULL,
	"delivered_at" bigint,
	"attempts" bigint DEFAULT 0 NOT NULL,
	"last_error" text
, next_attempt_at bigint, lease_until bigint);

CREATE TABLE "feature_team_members" (
	"team_id" text NOT NULL ,
	"user_id" text NOT NULL ,
	"created_at" bigint NOT NULL,
	PRIMARY KEY("team_id", "user_id")
);

CREATE TABLE "feature_teams" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"pm_id" text ,
	"is_test" bigint DEFAULT 0 NOT NULL,
	"created_at" bigint NOT NULL,
	"updated_at" bigint NOT NULL
, "key" text, "wip_mode" text DEFAULT 'warn' NOT NULL CHECK ("wip_mode" IN ('warn', 'block')));

CREATE TABLE "field_masks" (
	"field_id" text NOT NULL ,
	"profile_id" text NOT NULL ,
	PRIMARY KEY("field_id", "profile_id")
);

CREATE TABLE filter_subscription_matches (
  subscription_id text NOT NULL ,
  ticket_id text NOT NULL ,
  PRIMARY KEY (subscription_id, ticket_id)
);

CREATE TABLE filter_subscriptions (
  id text PRIMARY KEY NOT NULL,
  filter_id text NOT NULL ,
  user_id text NOT NULL ,
  query_snapshot text NOT NULL,
  space_id_snapshot text,
  created_at bigint NOT NULL,
  updated_at bigint NOT NULL,
  UNIQUE (filter_id, user_id)
);

CREATE TABLE "guild_members" (
	"guild_id" text NOT NULL ,
	"user_id" text NOT NULL ,
	"created_at" bigint NOT NULL,
	PRIMARY KEY("guild_id", "user_id")
);

CREATE TABLE "guilds" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"lead_id" text ,
	"is_test" bigint DEFAULT 0 NOT NULL,
	"created_at" bigint NOT NULL,
	"updated_at" bigint NOT NULL
, "key" text);

CREATE TABLE identity_bindings (
  issuer TEXT NOT NULL,
  subject TEXT NOT NULL,
  user_id TEXT NOT NULL ,
  PRIMARY KEY (issuer, subject)
);

CREATE TABLE import_records (
  kind TEXT NOT NULL,
  source_key TEXT NOT NULL,
  target_id TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  target_version bigint,
  imported_at bigint NOT NULL,
  metadata TEXT,
  PRIMARY KEY (kind, source_key)
);

CREATE TABLE import_ticket_aliases (
  ticket_id TEXT NOT NULL ,
  alias TEXT NOT NULL,
  PRIMARY KEY (ticket_id, alias)
);

CREATE TABLE "link_types" (
	"id" text PRIMARY KEY NOT NULL,
	"key" text NOT NULL,
	"name" text NOT NULL,
	"inverse_name" text NOT NULL,
	"symmetric" bigint DEFAULT 0 NOT NULL,
	"is_system" bigint DEFAULT 0 NOT NULL,
	"is_test" bigint DEFAULT 0 NOT NULL,
	"created_at" bigint NOT NULL,
	"updated_at" bigint NOT NULL
);

CREATE TABLE notification_email_settings (
  user_id text PRIMARY KEY NOT NULL ,
  enabled bigint NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
  mode text NOT NULL DEFAULT 'batched' CHECK (mode IN ('batched', 'morning')),
  timezone text NOT NULL DEFAULT 'UTC',
  morning_hour bigint NOT NULL DEFAULT 9 CHECK (morning_hour BETWEEN 0 AND 23)
);

CREATE TABLE notification_feed_counters (
  user_id text PRIMARY KEY NOT NULL ,
  revision bigint NOT NULL CHECK (revision >= 0)
);

CREATE TABLE notification_feed_state (
  notification_id text PRIMARY KEY NOT NULL ,
  user_id text NOT NULL ,
  revision bigint NOT NULL CHECK (revision > 0),
  UNIQUE (user_id, revision)
);

CREATE TABLE "notification_prefs" (
	"user_id" text NOT NULL ,
	"kind" text NOT NULL,
	"enabled" bigint NOT NULL,
	PRIMARY KEY ("user_id", "kind")
);

CREATE TABLE "notifications" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL ,
	"kind" text NOT NULL,
	"actor_id" text ,
	"payload" text NOT NULL,
	"created_at" bigint NOT NULL,
	"read_at" bigint
, "live_key" text, "updated_at" bigint);

CREATE TABLE "overload_state" (
	"user_id" text PRIMARY KEY NOT NULL ,
	"overloaded" bigint DEFAULT 0 NOT NULL,
	"entered_at" bigint,
	"pending" bigint DEFAULT 0 NOT NULL,
	"notified_day" text
);

CREATE TABLE "parent_traces" (
	"id" text PRIMARY KEY NOT NULL,
	"child_id" text NOT NULL ,
	"parent_id" text NOT NULL ,
	"parent_key" text NOT NULL,
	"parent_title" text NOT NULL,
	"batch_id" text NOT NULL,
	"created_by" text ,
	"created_at" bigint NOT NULL,
	"relinked_at" bigint,
	"relinked_to" text
);

CREATE TABLE pinned_links (
  id TEXT PRIMARY KEY NOT NULL,
  space_id TEXT ,
  board_id TEXT ,
  title TEXT NOT NULL,
  url TEXT NOT NULL,
  position bigint NOT NULL DEFAULT 0,
  created_by TEXT NOT NULL ,
  is_test bigint NOT NULL DEFAULT 0,
  created_at bigint NOT NULL,
  CHECK ((space_id IS NOT NULL)::int + (board_id IS NOT NULL)::int = 1)
);

CREATE TABLE process_hints (
  kind text NOT NULL CHECK (kind IN ('type', 'status', 'field')),
  target_id text NOT NULL,
  text_ru text NOT NULL,
  text_en text NOT NULL,
  regulation_url text,
  is_test bigint NOT NULL DEFAULT 0,
  updated_by text NOT NULL ,
  updated_at bigint NOT NULL,
  PRIMARY KEY (kind, target_id, is_test)
);

CREATE TABLE "saved_filters" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"query" text NOT NULL,
	"owner_id" text ,
	"space_id" text ,
	"shared" bigint DEFAULT 0 NOT NULL,
	"is_test" bigint DEFAULT 0 NOT NULL,
	"created_at" bigint NOT NULL,
	"updated_at" bigint NOT NULL
);

CREATE TABLE "scheme_statuses" (
	"id" text PRIMARY KEY NOT NULL,
	"scheme_id" text NOT NULL ,
	"name" text NOT NULL,
	"category" text NOT NULL CHECK ("category" IN ('queue', 'in_progress', 'done')),
	"waiting" bigint DEFAULT 0 NOT NULL,
	"outcomes" text DEFAULT '[]' NOT NULL,
	"requirements" text DEFAULT '[]' NOT NULL,
	"responsible_roles" text DEFAULT '[]' NOT NULL,
	"freeze_requirements" bigint DEFAULT 0 NOT NULL,
	"position" bigint NOT NULL,
	CHECK (("category" = 'done') = ("outcomes" != '[]'))
);

CREATE TABLE "security_events" (
	"id" text PRIMARY KEY NOT NULL,
	"at" bigint NOT NULL,
	"actor_id" text ,
	"actor_name" text NOT NULL,
	"action" text NOT NULL,
	"detail" text DEFAULT '{}' NOT NULL
);

CREATE TABLE "sessions" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL ,
	"token_hash" text NOT NULL,
	"csrf_token" text NOT NULL,
	"method" text NOT NULL CHECK ("method" IN ('password', 'google')),
	"mfa" bigint DEFAULT 0 NOT NULL,
	"user_agent" text,
	"ip" text,
	"created_at" bigint NOT NULL,
	"last_seen_at" bigint NOT NULL,
	"expires_at" bigint NOT NULL,
	"revoked_at" bigint
, "lens_kind" text CHECK ("lens_kind" IS NULL OR "lens_kind" IN ('profile', 'person')), "lens_id" text, "lens_show" bigint DEFAULT 0 NOT NULL, "yourspace_token" text, "yourspace_token_expires_at" bigint);

CREATE TABLE space_milestones (
  id TEXT PRIMARY KEY NOT NULL,
  space_id TEXT NOT NULL ,
  ticket_id TEXT NOT NULL ,
  pinned_by TEXT ,
  pinned_at bigint NOT NULL,
  UNIQUE(space_id, ticket_id)
);

CREATE TABLE space_template_installs (
  space_id TEXT PRIMARY KEY NOT NULL ,
  template_id TEXT NOT NULL,
  template_version bigint NOT NULL,
  snapshot TEXT NOT NULL,
  created_at bigint NOT NULL
);

CREATE TABLE space_template_instances (
  actor_id TEXT NOT NULL ,
  request_id TEXT NOT NULL,
  template_id TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  space_id TEXT NOT NULL ,
  created_at bigint NOT NULL,
  PRIMARY KEY(actor_id, request_id)
);

CREATE TABLE space_templates (
  id TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  config TEXT NOT NULL,
  version bigint NOT NULL DEFAULT 1,
  created_by TEXT NOT NULL ,
  is_test bigint NOT NULL DEFAULT 0,
  created_at bigint NOT NULL,
  updated_at bigint NOT NULL
);

CREATE TABLE "spaces" (
	"id" text PRIMARY KEY NOT NULL,
	"slug" text NOT NULL,
	"name" text NOT NULL,
	"is_test" bigint DEFAULT 0 NOT NULL,
	"created_at" bigint NOT NULL,
	"updated_at" bigint NOT NULL
, "enforce_subordination" bigint DEFAULT 0 NOT NULL, "wip_mode" text DEFAULT 'warn' NOT NULL CHECK ("wip_mode" IN ('warn', 'block')), aging_days bigint CHECK (aging_days IS NULL OR (aging_days > 0 AND aging_days <= 104249991)), waiting_aging_days bigint CHECK (waiting_aging_days IS NULL OR (waiting_aging_days > 0 AND waiting_aging_days <= 104249991)));

CREATE TABLE "status_schemes" (
	"id" text PRIMARY KEY NOT NULL,
	"type_id" text NOT NULL ,
	"space_id" text ,
	"strict_order" bigint DEFAULT 0 NOT NULL,
	"created_at" bigint NOT NULL,
	"updated_at" bigint NOT NULL
, "wip_limit" bigint CHECK ("wip_limit" IS NULL OR "wip_limit" >= 1));

CREATE TABLE "ticket_closure" (
	"ancestor_id" text NOT NULL ,
	"descendant_id" text NOT NULL ,
	"depth" bigint NOT NULL,
	PRIMARY KEY("ancestor_id", "descendant_id")
);

CREATE TABLE "ticket_comments" (
	"id" text PRIMARY KEY NOT NULL,
	"ticket_id" text NOT NULL ,
	"author_id" text ,
	"author_name" text NOT NULL,
	"body" text NOT NULL,
	"created_at" bigint NOT NULL,
	"edited_at" bigint,
	"deleted_at" bigint,
	"deleted_by" text ,
	"created_ticket_id" text ,
	"is_test" bigint DEFAULT 0 NOT NULL
);

CREATE TABLE "ticket_counter" (
	"id" bigint PRIMARY KEY NOT NULL CHECK ("id" = 1),
	"last_number" bigint NOT NULL
);

CREATE TABLE "ticket_field_options" (
	"id" text PRIMARY KEY NOT NULL,
	"field_id" text NOT NULL ,
	"label" text NOT NULL,
	"position" bigint NOT NULL
);

CREATE TABLE "ticket_fields" (
	"id" text PRIMARY KEY NOT NULL,
	"key" text NOT NULL,
	"name" text NOT NULL,
	"kind" text NOT NULL CHECK ("kind" IN ('text', 'number', 'date', 'list', 'person', 'estimate', 'dimension')),
	"multiple" bigint DEFAULT 0 NOT NULL,
	"scale_id" text ,
	"dimension_id" text ,
	"is_system" bigint DEFAULT 0 NOT NULL,
	"is_test" bigint DEFAULT 0 NOT NULL,
	"created_at" bigint NOT NULL,
	"updated_at" bigint NOT NULL,
	CHECK (("kind" = 'estimate') = ("scale_id" IS NOT NULL)),
	CHECK (("kind" = 'dimension') = ("dimension_id" IS NOT NULL))
);

CREATE TABLE "ticket_history" (
	"id" bigint GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY NOT NULL,
	"ticket_id" text NOT NULL ,
	"at" bigint NOT NULL,
	"actor_id" text ,
	"actor_name" text,
	"source" text NOT NULL CHECK ("source" IN ('person', 'system', 'rule', 'assistant')),
	"source_detail" text,
	"field" text NOT NULL,
	"field_label" text,
	"from_value" text,
	"to_value" text
);

CREATE TABLE "ticket_links" (
	"id" text PRIMARY KEY NOT NULL,
	"type_id" text NOT NULL ,
	"from_id" text NOT NULL ,
	"to_id" text NOT NULL ,
	"created_by" text ,
	"created_at" bigint NOT NULL,
	CHECK ("from_id" <> "to_id")
);

CREATE TABLE "ticket_numbers" (
	"ticket_id" text NOT NULL ,
	"number" text NOT NULL,
	"parent_id" text ,
	"sort_key" text NOT NULL,
	PRIMARY KEY("ticket_id", "number")
);

CREATE TABLE "ticket_operations" ("actor_id" text NOT NULL , "request_id" text NOT NULL, "fingerprint" text NOT NULL, "result_key" text NOT NULL , result_keys text, PRIMARY KEY ("actor_id", "request_id"));

CREATE TABLE "ticket_parents" (
	"parent_id" text NOT NULL ,
	"child_id" text NOT NULL ,
	"position" real NOT NULL,
	"created_by" text ,
	"created_at" bigint NOT NULL,
	PRIMARY KEY("parent_id", "child_id"),
	CHECK ("parent_id" <> "child_id")
);

CREATE TABLE "ticket_people" (
	"ticket_id" text NOT NULL ,
	"user_id" text NOT NULL ,
	"role" text NOT NULL CHECK ("role" IN ('assignee', 'customer', 'tester', 'watcher')),
	"position" bigint DEFAULT 0 NOT NULL,
	PRIMARY KEY("ticket_id", "user_id", "role")
);

CREATE TABLE ticket_redirects (
  source_id text PRIMARY KEY NOT NULL ,
  target_id text NOT NULL ,
  created_by text NOT NULL ,
  created_at bigint NOT NULL,
  CHECK (source_id <> target_id)
);

CREATE TABLE "ticket_restrictions" (
	"ticket_id" text NOT NULL ,
	"source_id" text NOT NULL ,
	PRIMARY KEY("ticket_id", "source_id")
);

CREATE TABLE ticket_rework (
  ticket_id TEXT PRIMARY KEY NOT NULL ,
  owner_id TEXT ,
  feature_id TEXT ,
  found_in TEXT CHECK(found_in IN ('test', 'after_done')),
  decision TEXT CHECK(decision IN ('before_acceptance', 'later', 'wont_fix')),
  fix_state TEXT NOT NULL DEFAULT 'waiting_fix' CHECK(fix_state IN ('waiting_fix', 'waiting_review')),
  rework_rounds bigint NOT NULL DEFAULT 0 CHECK(rework_rounds >= 0)
);

CREATE TABLE ticket_source_links (
 ticket_id text NOT NULL ,
 provider text NOT NULL CHECK(provider IN ('gitea', 'perforce')),
 url text NOT NULL,
 comment_id text NOT NULL ,
 PRIMARY KEY(ticket_id, provider, url)
);

CREATE TABLE "ticket_templates" (
	"id" text PRIMARY KEY NOT NULL,
	"type_id" text NOT NULL ,
	"name" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"checklist" text DEFAULT '[]' NOT NULL,
	"field_values" text DEFAULT '{}' NOT NULL,
	"position" bigint NOT NULL,
	"is_system" bigint DEFAULT 0 NOT NULL,
	"is_test" bigint DEFAULT 0 NOT NULL,
	"created_at" bigint NOT NULL,
	"updated_at" bigint NOT NULL
);

CREATE TABLE "ticket_type_fields" (
	"type_id" text NOT NULL ,
	"field_id" text NOT NULL ,
	"position" bigint NOT NULL,
	PRIMARY KEY("type_id", "field_id")
);

CREATE TABLE "ticket_type_parents" (
	"type_id" text NOT NULL ,
	"parent_type_id" text NOT NULL ,
	PRIMARY KEY("type_id", "parent_type_id")
);

CREATE TABLE "ticket_types" (
	"id" text PRIMARY KEY NOT NULL,
	"key" text NOT NULL,
	"name" text NOT NULL,
	"color" text NOT NULL,
	"icon" text NOT NULL,
	"rollups" text DEFAULT '{}' NOT NULL,
	"is_system" bigint DEFAULT 0 NOT NULL,
	"is_test" bigint DEFAULT 0 NOT NULL,
	"created_at" bigint NOT NULL,
	"updated_at" bigint NOT NULL
, "outcomes" text DEFAULT '[{"key":"done","label":"Выполнено"},{"key":"cancelled","label":"Отменено"}]' NOT NULL, icon_color TEXT);

CREATE TABLE "ticket_visibility_allow" (
	"ticket_id" text NOT NULL ,
	"subject_kind" text NOT NULL CHECK ("subject_kind" IN ('person', 'team', 'guild')),
	"subject_id" text NOT NULL,
	PRIMARY KEY("ticket_id", "subject_kind", "subject_id")
);

CREATE TABLE "ticket_web_links" (
	"id" text PRIMARY KEY NOT NULL,
	"ticket_id" text NOT NULL ,
	"kind" text NOT NULL CHECK ("kind" IN ('web', 'yourwiki')),
	"url" text NOT NULL,
	"document_id" text,
	"title" text,
	"title_fetched_at" bigint,
	"position" real NOT NULL,
	"created_by" text ,
	"created_at" bigint NOT NULL,
	CHECK (("kind" = 'yourwiki') = ("document_id" IS NOT NULL))
);

CREATE TABLE "tickets" (
	"id" text PRIMARY KEY NOT NULL,
	"number" bigint NOT NULL,
	"key" text NOT NULL,
	"space_id" text NOT NULL ,
	"type_id" text NOT NULL ,
	"status_id" text NOT NULL ,
	"outcome" text,
	"title" text NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"checklist" text DEFAULT '[]' NOT NULL,
	"field_values" text DEFAULT '{}' NOT NULL,
	"priority" text DEFAULT 'normal' NOT NULL CHECK ("priority" IN ('highest', 'high', 'normal', 'low', 'lowest')),
	"tags" text DEFAULT '[]' NOT NULL,
	"start_date" text,
	"end_date" text,
	"blocked" bigint DEFAULT 0 NOT NULL,
	"blocked_reason" text,
	"cancel_reason" text,
	"archived_at" bigint,
	"archive_reason" text CHECK ("archive_reason" IS NULL OR "archive_reason" IN ('done', 'postponed', 'unmarked')),
	"version" bigint DEFAULT 1 NOT NULL,
	"is_test" bigint DEFAULT 0 NOT NULL,
	"created_by" text ,
	"updated_by" text ,
	"created_at" bigint NOT NULL,
	"updated_at" bigint NOT NULL,
	"status_changed_at" bigint NOT NULL, "visibility" text CHECK ("visibility" IS NULL OR "visibility" IN ('open', 'title_only', 'hidden')), "progress_done" real, "progress_total" real, "progress_percent" bigint, "rollup_start" text, "rollup_end" text, "rollup_estimates" text DEFAULT '{}' NOT NULL, "close_suggested" bigint DEFAULT 0 NOT NULL, "root_position" real, "deleted_at" bigint, "deleted_by" text , "trash_batch_id" text, "purged_at" bigint, "legacy_number" text, history_incomplete bigint NOT NULL DEFAULT 0 CHECK (history_incomplete IN (0, 1)), imported_estimate_review bigint NOT NULL DEFAULT 0 CHECK (imported_estimate_review IN (0, 1)), imported_size TEXT CHECK (imported_size IN ('S', 'M', 'L')), roadmap_group TEXT,
	CHECK (("archived_at" IS NULL) = ("archive_reason" IS NULL))
);

CREATE TABLE "trash_added_links" (
	"batch_id" text NOT NULL,
	"parent_id" text NOT NULL,
	"child_id" text NOT NULL,
	"removed_parent_id" text NOT NULL
);

CREATE TABLE "trash_batches" (
	"id" text PRIMARY KEY NOT NULL,
	"deleted_by" text ,
	"deleted_at" bigint NOT NULL,
	"children_mode" text NOT NULL,
	"target_id" text
);

CREATE TABLE "trash_relations" (
	"ticket_id" text NOT NULL ,
	"batch_id" text NOT NULL,
	"kind" text NOT NULL,
	"other_id" text NOT NULL,
	"position" real,
	"link_type_id" text,
	"from_side" bigint,
	"item_id" text
);

CREATE TABLE "trash_settings" (
	"id" bigint PRIMARY KEY NOT NULL CHECK ("id" = 1),
	"retention_days" bigint NOT NULL,
	"last_purge_at" bigint,
	"updated_by" text ,
	"updated_at" bigint NOT NULL
);

CREATE TABLE "users" (
	"id" text PRIMARY KEY NOT NULL,
	"yourspace_subject" text,
	"email" text,
	"name" text NOT NULL,
	"role" text DEFAULT 'member' NOT NULL CHECK ("role" IN ('superadmin', 'member')),
	"locale" text DEFAULT 'ru' NOT NULL CHECK ("locale" IN ('ru', 'en')),
	"wip_limit" bigint CHECK ("wip_limit" IS NULL OR ("wip_limit" >= 0 AND "wip_limit" <= 1000)),
	"is_test" bigint DEFAULT 0 NOT NULL,
	"deactivated_at" bigint,
	"catalog_match" text DEFAULT 'unresolved' NOT NULL CHECK ("catalog_match" IN ('subject', 'email', 'manual', 'created', 'retired', 'unresolved')),
	"created_at" bigint NOT NULL,
	"updated_at" bigint NOT NULL,
	"last_login_at" bigint
, "show_profile_id" text , animations_enabled bigint NOT NULL DEFAULT 1 CHECK (animations_enabled IN (0, 1)));

CREATE TABLE "wip_digest" (
	"user_id" text PRIMARY KEY NOT NULL ,
	"day" text NOT NULL
);

CREATE TABLE "wip_settings" (
	"id" bigint PRIMARY KEY NOT NULL CHECK ("id" = 1),
	"default_norm" bigint DEFAULT 3 NOT NULL CHECK ("default_norm" >= 1),
	"window_minutes" bigint DEFAULT 15 NOT NULL CHECK ("window_minutes" >= 0),
	"team_share" bigint DEFAULT 34 NOT NULL CHECK ("team_share" BETWEEN 1 AND 100),
	"digest_hour" bigint DEFAULT 9 NOT NULL CHECK ("digest_hour" BETWEEN 0 AND 23)
);

CREATE TABLE "yourwiki_access_requests" (
	"user_id" text NOT NULL ,
	"url" text NOT NULL,
	"created_at" bigint NOT NULL,
	PRIMARY KEY("user_id", "url")
);

CREATE INDEX "access_grants_space_idx" ON "access_grants" ("space_id");

CREATE INDEX "access_grants_subject_idx" ON "access_grants" ("subject_kind", "subject_id");

CREATE UNIQUE INDEX "access_profiles_key_unique" ON "access_profiles" ("key");

CREATE INDEX "attachments_ticket_idx" ON "attachments" ("ticket_id", "created_at");

CREATE INDEX board_templates_space_idx ON board_templates(space_id, created_at);

CREATE UNIQUE INDEX board_templates_space_name_unique ON board_templates(space_id, lower(name));

CREATE UNIQUE INDEX "boards_mine_unique" ON "boards" ("owner_id") WHERE "kind" = 'mine';

CREATE INDEX "boards_owner_idx" ON "boards" ("owner_id");

CREATE INDEX "boards_space_idx" ON "boards" ("space_id");

CREATE UNIQUE INDEX bot_ticket_one_applied_undo ON bot_ticket_plans(undo_of)
WHERE undo_of IS NOT NULL AND applied_version IS NOT NULL;

CREATE UNIQUE INDEX bot_ticket_one_key_per_user ON bot_ticket_plans(user_id, client, idempotency_hash)
WHERE idempotency_hash IS NOT NULL;

CREATE UNIQUE INDEX "dimension_options_label_unique" ON "dimension_options" ("dimension_id", "label");

CREATE UNIQUE INDEX "dimensions_key_unique" ON "dimensions" ("key");

CREATE UNIQUE INDEX "estimate_converter_entries_unique" ON "estimate_converter_entries" (coalesce("space_id", ''), "scale_id", coalesce("value_id", ''))
;

CREATE UNIQUE INDEX "estimate_scale_values_label_unique" ON "estimate_scale_values" ("scale_id", "label")
;

CREATE UNIQUE INDEX "estimate_scales_key_unique" ON "estimate_scales" ("key")
;

CREATE INDEX event_queue_email_due_idx ON event_queue (next_attempt_at, created_at, id)
  WHERE channel = 'email' AND delivered_at IS NULL AND attempts < 10;

CREATE INDEX event_queue_email_pending_idx ON event_queue (user_id, created_at)
  WHERE channel = 'email' AND delivered_at IS NULL AND attempts < 10;

CREATE INDEX "event_queue_pending_idx" ON "event_queue" ("channel", "delivered_at", "created_at");

CREATE INDEX "feature_team_members_user_idx" ON "feature_team_members" ("user_id");

CREATE UNIQUE INDEX "feature_teams_key_unique" ON "feature_teams" (lower("key")) WHERE "key" IS NOT NULL;

CREATE UNIQUE INDEX "feature_teams_name_unique" ON "feature_teams" ("name");

CREATE INDEX filter_subscription_matches_ticket_idx ON filter_subscription_matches (ticket_id);

CREATE INDEX "guild_members_user_idx" ON "guild_members" ("user_id");

CREATE UNIQUE INDEX "guilds_key_unique" ON "guilds" (lower("key")) WHERE "key" IS NOT NULL;

CREATE UNIQUE INDEX "guilds_name_unique" ON "guilds" ("name");

CREATE INDEX import_ticket_aliases_lookup ON import_ticket_aliases (alias, ticket_id);

CREATE UNIQUE INDEX "link_types_key_unique" ON "link_types" ("key");

CREATE INDEX "notifications_live_idx" ON "notifications" ("user_id", "live_key") WHERE "live_key" IS NOT NULL AND "read_at" IS NULL;

CREATE INDEX "notifications_user_idx" ON "notifications" ("user_id", "created_at");

CREATE INDEX "parent_traces_child_idx" ON "parent_traces" ("child_id");

CREATE INDEX "parent_traces_parent_idx" ON "parent_traces" ("parent_id");

CREATE INDEX pinned_links_board_idx ON pinned_links(board_id, position, id);

CREATE INDEX pinned_links_space_idx ON pinned_links(space_id, position, id);

CREATE INDEX "saved_filters_owner_idx" ON "saved_filters" ("owner_id");

CREATE INDEX "saved_filters_space_idx" ON "saved_filters" ("space_id", "shared");

CREATE INDEX "scheme_statuses_scheme_idx" ON "scheme_statuses" ("scheme_id", "position")
;

CREATE INDEX "security_events_at_idx" ON "security_events" ("at");

CREATE UNIQUE INDEX "sessions_token_hash_unique" ON "sessions" ("token_hash");

CREATE INDEX "sessions_user_idx" ON "sessions" ("user_id");

CREATE INDEX space_milestones_space_idx ON space_milestones(space_id, pinned_at DESC);

CREATE UNIQUE INDEX space_templates_name_unique ON space_templates(lower(name));

CREATE UNIQUE INDEX "spaces_slug_unique" ON "spaces" ("slug");

CREATE UNIQUE INDEX "status_schemes_unique" ON "status_schemes" ("type_id", coalesce("space_id", ''))
;

CREATE INDEX "ticket_closure_descendant_idx" ON "ticket_closure" ("descendant_id");

CREATE INDEX "ticket_comments_ticket_idx" ON "ticket_comments" ("ticket_id", "created_at");

CREATE UNIQUE INDEX "ticket_field_options_label_unique" ON "ticket_field_options" ("field_id", "label")
;

CREATE UNIQUE INDEX "ticket_fields_key_unique" ON "ticket_fields" ("key")
;

CREATE INDEX "ticket_history_field_idx" ON "ticket_history" ("field", "at");

CREATE INDEX "ticket_history_ticket_idx" ON "ticket_history" ("ticket_id", "id");

CREATE INDEX "ticket_links_to_idx" ON "ticket_links" ("to_id");

CREATE UNIQUE INDEX "ticket_links_unique" ON "ticket_links" ("type_id", "from_id", "to_id");

CREATE INDEX "ticket_numbers_parent_idx" ON "ticket_numbers" ("parent_id");

CREATE INDEX "ticket_parents_child_idx" ON "ticket_parents" ("child_id");

CREATE INDEX "ticket_people_user_idx" ON "ticket_people" ("user_id", "role");

CREATE INDEX ticket_redirects_target_idx ON ticket_redirects(target_id);

CREATE INDEX "ticket_restrictions_source_idx" ON "ticket_restrictions" ("source_id");

CREATE INDEX ticket_rework_feature_idx ON ticket_rework(feature_id);

CREATE UNIQUE INDEX "ticket_templates_name_unique" ON "ticket_templates" ("type_id", "name")
;

CREATE INDEX "ticket_type_fields_field_idx" ON "ticket_type_fields" ("field_id")
;

CREATE UNIQUE INDEX "ticket_types_key_unique" ON "ticket_types" ("key")
;

CREATE UNIQUE INDEX "ticket_types_name_unique" ON "ticket_types" ("name")
;

CREATE INDEX "ticket_web_links_ticket_idx" ON "ticket_web_links" ("ticket_id", "position");

CREATE INDEX tickets_coordinator_idx ON tickets ((field_values::jsonb ->> 'coordinator'))
WHERE deleted_at IS NULL AND (field_values::jsonb ->> 'team') IS NULL
;

CREATE INDEX "tickets_deleted_idx" ON "tickets" ("deleted_at");

CREATE UNIQUE INDEX "tickets_key_unique" ON "tickets" ("key");

CREATE INDEX "tickets_legacy_number_idx" ON "tickets" ("legacy_number") WHERE "legacy_number" IS NOT NULL;

CREATE UNIQUE INDEX "tickets_number_unique" ON "tickets" ("number");

CREATE INDEX tickets_root_position_idx ON tickets (space_id, root_position DESC, number DESC)
WHERE deleted_at IS NULL;

CREATE INDEX "tickets_space_alive_idx" ON "tickets" ("space_id", "deleted_at", "archived_at");

CREATE INDEX "tickets_space_idx" ON "tickets" ("space_id", "archived_at");

CREATE INDEX "tickets_status_changed_idx" ON "tickets" ("status_id", "status_changed_at");

CREATE INDEX "tickets_status_idx" ON "tickets" ("status_id");

CREATE INDEX "tickets_type_idx" ON "tickets" ("type_id");

CREATE INDEX "trash_relations_ticket_idx" ON "trash_relations" ("ticket_id");

CREATE INDEX "users_email_idx" ON "users" ("email");

CREATE UNIQUE INDEX "users_yourspace_subject_unique" ON "users" ("yourspace_subject");

INSERT INTO "access_grants" ("id","subject_kind","subject_id","space_id","branch_id","field_key","field_value","profile_id","is_test","created_by","created_at") VALUES ('grant-production-everyone','everyone',NULL,'space-production',NULL,NULL,NULL,'profile-member',0,NULL,1795000000000);

INSERT INTO "access_grants" ("id","subject_kind","subject_id","space_id","branch_id","field_key","field_value","profile_id","is_test","created_by","created_at") VALUES ('grant-production-pm','team_pm',NULL,'space-production',NULL,NULL,NULL,'profile-team-pm',0,NULL,1795000000000);

INSERT INTO "access_grants" ("id","subject_kind","subject_id","space_id","branch_id","field_key","field_value","profile_id","is_test","created_by","created_at") VALUES ('grant-production-lead','guild_lead',NULL,'space-production',NULL,NULL,NULL,'profile-guild-lead',0,NULL,1795000000000);

INSERT INTO "access_grants" ("id","subject_kind","subject_id","space_id","branch_id","field_key","field_value","profile_id","is_test","created_by","created_at") VALUES ('grant-infrastructure-everyone','everyone',NULL,'space-infrastructure',NULL,NULL,NULL,'profile-member',0,NULL,1795000000000);

INSERT INTO "access_grants" ("id","subject_kind","subject_id","space_id","branch_id","field_key","field_value","profile_id","is_test","created_by","created_at") VALUES ('grant-core-pm','team_pm',NULL,'space-core',NULL,NULL,NULL,'profile-team-pm',0,NULL,1795000000000);

INSERT INTO "access_grants" ("id","subject_kind","subject_id","space_id","branch_id","field_key","field_value","profile_id","is_test","created_by","created_at") VALUES ('grant-core-lead','guild_lead',NULL,'space-core',NULL,NULL,NULL,'profile-guild-lead',0,NULL,1795000000000);

INSERT INTO "access_profiles" ("id","key","name","rights","is_system","is_test","created_at","updated_at") VALUES ('profile-superadmin','superadmin','Суперадмин','{"view":["all"],"comment":["all"],"create":["all"],"edit":["all"],"status":["all"],"assign":["all"],"dates":["all"],"move":["all"],"trash":["all"],"visibility":["all"],"bulk":["all"],"assistant":["all"],"boards_space":["all"],"boards_personal":["all"],"configure":["all"],"automation":["all"],"wip_override":["all"],"grant":["all"],"org":["all"],"purge":["all"],"restore":["all"],"export":["all"],"directory":["all"],"tags":["all"],"frozen":["all"]}',1,0,1795000000000,1795000000000);

INSERT INTO "access_profiles" ("id","key","name","rights","is_system","is_test","created_at","updated_at") VALUES ('profile-space-admin','space_admin','Админ пространства','{"view":["all"],"comment":["all"],"create":["all"],"edit":["all"],"status":["all"],"assign":["all"],"dates":["all"],"move":["all"],"trash":["all"],"visibility":["all"],"bulk":["all"],"assistant":["all"],"boards_space":["all"],"boards_personal":["all"],"configure":["all"],"automation":["all"],"wip_override":["all"],"grant":["all"],"restore":["all"],"export":["all"],"tags":["all"],"frozen":["all"]}',1,0,1795000000000,1795000000000);

INSERT INTO "access_profiles" ("id","key","name","rights","is_system","is_test","created_at","updated_at") VALUES ('profile-team-pm','team_pm','ПМ команды','{"view":["all"],"comment":["all"],"create":["all"],"edit":["team"],"status":["team"],"assign":["team"],"dates":["team"],"move":["team"],"trash":["team"],"bulk":["team"],"assistant":["all"],"boards_space":["team"],"boards_personal":["all"],"restore":["team"],"directory":["team"],"frozen":["team"]}',1,0,1795000000000,1795000000000);

INSERT INTO "access_profiles" ("id","key","name","rights","is_system","is_test","created_at","updated_at") VALUES ('profile-guild-lead','guild_lead','Лид колодца','{"view":["all"],"comment":["all"],"create":["all"],"edit":["stream"],"status":["no_team"],"assign":["no_team"],"dates":["no_team"],"move":["stream"],"trash":["stream"],"bulk":["stream"],"assistant":["all"],"boards_space":["own"],"boards_personal":["all"],"restore":["own_deleted"],"directory":["stream"],"frozen":["stream"]}',1,0,1795000000000,1795000000000);

INSERT INTO "access_profiles" ("id","key","name","rights","is_system","is_test","created_at","updated_at") VALUES ('profile-member','member','Участник','{"view":["all"],"comment":["all"],"create":["all"],"edit":["team"],"status":["team"],"assign":["team"],"dates":["team"],"move":["team"],"trash":["own_queued"],"boards_personal":["all"],"restore":["own_deleted"],"directory":["own"]}',1,0,1795000000000,1795000000000);

INSERT INTO "access_profiles" ("id","key","name","rights","is_system","is_test","created_at","updated_at") VALUES ('profile-observer','observer','Наблюдатель','{"view":["all"],"comment":["all"],"boards_personal":["all"]}',1,0,1795000000000,1795000000000);

INSERT INTO "attachment_settings" ("id","max_file_bytes","max_ticket_bytes","max_space_bytes","allowed","updated_by","updated_at","custom_types") VALUES (1,524288000,2147483648,107374182400,'["png","jpg","gif","webp","mp4","mov","webm","pdf","txt","md","csv","docx","xlsx","pptx","zip"]',NULL,1795050000000,'[]');

INSERT INTO "backup_settings" ("id","enabled","hour_utc","retention_days","last_run_at","last_success_at","last_error","running_since","last_scheduled_day") VALUES (1,1,2,30,NULL,NULL,NULL,NULL,NULL);

INSERT INTO "dimensions" ("id","key","name","kind","source","multiple","is_system","is_test","created_at","updated_at") VALUES ('dimension-team','team','Фичекоманда','people_group','feature_teams',0,1,0,1794852000000,1794852000000);

INSERT INTO "dimensions" ("id","key","name","kind","source","multiple","is_system","is_test","created_at","updated_at") VALUES ('dimension-stream','stream','Стрим','people_group','guilds',1,1,0,1794852000000,1794852000000);

INSERT INTO "estimate_converter_entries" ("id","space_id","scale_id","value_id","min_days","max_days") VALUES ('converter-default-tshirt-xs',NULL,'scale-tshirt','scale-tshirt-xs',0.5,1);

INSERT INTO "estimate_converter_entries" ("id","space_id","scale_id","value_id","min_days","max_days") VALUES ('converter-default-tshirt-s',NULL,'scale-tshirt','scale-tshirt-s',1,2);

INSERT INTO "estimate_converter_entries" ("id","space_id","scale_id","value_id","min_days","max_days") VALUES ('converter-default-tshirt-m',NULL,'scale-tshirt','scale-tshirt-m',3,5);

INSERT INTO "estimate_converter_entries" ("id","space_id","scale_id","value_id","min_days","max_days") VALUES ('converter-default-tshirt-l',NULL,'scale-tshirt','scale-tshirt-l',6,10);

INSERT INTO "estimate_converter_entries" ("id","space_id","scale_id","value_id","min_days","max_days") VALUES ('converter-default-tshirt-xl',NULL,'scale-tshirt','scale-tshirt-xl',11,20);

INSERT INTO "estimate_scale_values" ("id","scale_id","label","position") VALUES ('scale-tshirt-xs','scale-tshirt','XS',0);

INSERT INTO "estimate_scale_values" ("id","scale_id","label","position") VALUES ('scale-tshirt-s','scale-tshirt','S',1);

INSERT INTO "estimate_scale_values" ("id","scale_id","label","position") VALUES ('scale-tshirt-m','scale-tshirt','M',2);

INSERT INTO "estimate_scale_values" ("id","scale_id","label","position") VALUES ('scale-tshirt-l','scale-tshirt','L',3);

INSERT INTO "estimate_scale_values" ("id","scale_id","label","position") VALUES ('scale-tshirt-xl','scale-tshirt','XL',4);

INSERT INTO "estimate_scales" ("id","key","name","kind","unit","is_system","is_test","created_at","updated_at") VALUES ('scale-tshirt','tshirt','Майки','ordinal',NULL,1,0,1794960000000,1794960000000);

INSERT INTO "estimate_scales" ("id","key","name","kind","unit","is_system","is_test","created_at","updated_at") VALUES ('scale-days','days','Дни','numeric','дн.',1,0,1794960000000,1794960000000);

INSERT INTO "link_types" ("id","key","name","inverse_name","symmetric","is_system","is_test","created_at","updated_at") VALUES ('link-relates','relates','Связан с','Связан с',1,1,0,1795040000000,1795040000000);

INSERT INTO "link_types" ("id","key","name","inverse_name","symmetric","is_system","is_test","created_at","updated_at") VALUES ('link-blocks','blocks','Блокирует','Заблокирован',0,1,0,1795040000000,1795040000000);

INSERT INTO "link_types" ("id","key","name","inverse_name","symmetric","is_system","is_test","created_at","updated_at") VALUES ('link-duplicates','duplicates','Дублирует','Дублируется',0,1,0,1795040000000,1795040000000);

INSERT INTO "link_types" ("id","key","name","inverse_name","symmetric","is_system","is_test","created_at","updated_at") VALUES ('link-clones','clones','Клонирован из','Клонирован в',0,1,0,1795040000000,1795040000000);

INSERT INTO "link_types" ("id","key","name","inverse_name","symmetric","is_system","is_test","created_at","updated_at") VALUES ('link-causes','causes','Вызывает','Вызван',0,1,0,1795040000000,1795040000000);

INSERT INTO "scheme_statuses" ("id","scheme_id","name","category","waiting","outcomes","requirements","responsible_roles","freeze_requirements","position") VALUES ('status-story-backlog','scheme-story','Backlog','queue',0,'[]','[]','[]',0,0);

INSERT INTO "scheme_statuses" ("id","scheme_id","name","category","waiting","outcomes","requirements","responsible_roles","freeze_requirements","position") VALUES ('status-story-discovery','scheme-story','Discovery','in_progress',0,'[]','[{"kind":"people","role":"assignees"},{"kind":"field","fieldKey":"due_date"},{"kind":"goal_or_milestone"}]','["gd"]',0,1);

INSERT INTO "scheme_statuses" ("id","scheme_id","name","category","waiting","outcomes","requirements","responsible_roles","freeze_requirements","position") VALUES ('status-story-discovery-done','scheme-story','Discovery Done','in_progress',1,'[]','[{"kind":"field","fieldKey":"feature_goal"},{"kind":"description"},{"kind":"field","fieldKey":"specification"},{"kind":"field","fieldKey":"technical_specification"},{"kind":"field","fieldKey":"work_scope"},{"kind":"checklist_present"}]','["pm"]',1,2);

INSERT INTO "scheme_statuses" ("id","scheme_id","name","category","waiting","outcomes","requirements","responsible_roles","freeze_requirements","position") VALUES ('status-story-to-do','scheme-story','To Do','queue',0,'[]','[{"kind": "field", "fieldKey": "size"}, {"kind": "people", "role": "assignees"}, {"kind": "field", "fieldKey": "estimate_days"}, {"kind": "field", "fieldKey": "due_date"}]','["assignees"]',0,3);

INSERT INTO "scheme_statuses" ("id","scheme_id","name","category","waiting","outcomes","requirements","responsible_roles","freeze_requirements","position") VALUES ('status-story-analysis','scheme-story','Analysis','in_progress',0,'[]','[]','[]',0,4);

INSERT INTO "scheme_statuses" ("id","scheme_id","name","category","waiting","outcomes","requirements","responsible_roles","freeze_requirements","position") VALUES ('status-story-analysis-done','scheme-story','Analysis Done','in_progress',1,'[]','[]','[]',0,5);

INSERT INTO "scheme_statuses" ("id","scheme_id","name","category","waiting","outcomes","requirements","responsible_roles","freeze_requirements","position") VALUES ('status-story-design','scheme-story','Design','in_progress',0,'[]','[]','[]',0,6);

INSERT INTO "scheme_statuses" ("id","scheme_id","name","category","waiting","outcomes","requirements","responsible_roles","freeze_requirements","position") VALUES ('status-story-design-done','scheme-story','Design Done','in_progress',1,'[]','[]','[]',0,7);

INSERT INTO "scheme_statuses" ("id","scheme_id","name","category","waiting","outcomes","requirements","responsible_roles","freeze_requirements","position") VALUES ('status-story-creation','scheme-story','Creation','in_progress',0,'[]','[{"kind": "field", "fieldKey": "due_date"}]','["assignees"]',0,8);

INSERT INTO "scheme_statuses" ("id","scheme_id","name","category","waiting","outcomes","requirements","responsible_roles","freeze_requirements","position") VALUES ('status-story-creation-done','scheme-story','Creation Done','in_progress',1,'[]','[{"kind":"tester_if_required"}]','[]',0,9);

INSERT INTO "scheme_statuses" ("id","scheme_id","name","category","waiting","outcomes","requirements","responsible_roles","freeze_requirements","position") VALUES ('status-story-implementation','scheme-story','Implementation','in_progress',0,'[]','[{"kind": "field", "fieldKey": "due_date"}]','["assignees"]',0,10);

INSERT INTO "scheme_statuses" ("id","scheme_id","name","category","waiting","outcomes","requirements","responsible_roles","freeze_requirements","position") VALUES ('status-story-implementation-done','scheme-story','Implementation Done','in_progress',1,'[]','[]','[]',0,11);

INSERT INTO "scheme_statuses" ("id","scheme_id","name","category","waiting","outcomes","requirements","responsible_roles","freeze_requirements","position") VALUES ('status-story-test','scheme-story','Test','in_progress',0,'[]','[{"kind": "field", "fieldKey": "due_date"}, {"kind": "people", "role": "tester"}]','["tester", "assignees"]',0,12);

INSERT INTO "scheme_statuses" ("id","scheme_id","name","category","waiting","outcomes","requirements","responsible_roles","freeze_requirements","position") VALUES ('status-story-done','scheme-story','Done','done',0,'["done", "cancelled"]','[{"kind":"no_blocking_bugs"},{"kind":"checklist_done"},{"kind":"comment","role":"tester"}]','[]',0,13);

INSERT INTO "scheme_statuses" ("id","scheme_id","name","category","waiting","outcomes","requirements","responsible_roles","freeze_requirements","position") VALUES ('status-bug-backlog','scheme-bug','Backlog','queue',0,'[]','[]','[]',0,0);

INSERT INTO "scheme_statuses" ("id","scheme_id","name","category","waiting","outcomes","requirements","responsible_roles","freeze_requirements","position") VALUES ('status-bug-discovery','scheme-bug','Discovery','in_progress',0,'[]','[{"kind": "people", "role": "assignees"}, {"kind": "field", "fieldKey": "due_date"}]','["gd"]',0,1);

INSERT INTO "scheme_statuses" ("id","scheme_id","name","category","waiting","outcomes","requirements","responsible_roles","freeze_requirements","position") VALUES ('status-bug-discovery-done','scheme-bug','Discovery Done','in_progress',1,'[]','[]','["pm"]',0,2);

INSERT INTO "scheme_statuses" ("id","scheme_id","name","category","waiting","outcomes","requirements","responsible_roles","freeze_requirements","position") VALUES ('status-bug-to-do','scheme-bug','To Do','queue',0,'[]','[{"kind":"bug_report"},{"kind":"people","role":"assignees"}]','["assignees"]',0,3);

INSERT INTO "scheme_statuses" ("id","scheme_id","name","category","waiting","outcomes","requirements","responsible_roles","freeze_requirements","position") VALUES ('status-bug-implementation','scheme-bug','Implementation','in_progress',0,'[]','[]','["assignees"]',0,4);

INSERT INTO "scheme_statuses" ("id","scheme_id","name","category","waiting","outcomes","requirements","responsible_roles","freeze_requirements","position") VALUES ('status-bug-implementation-done','scheme-bug','Implementation Done','in_progress',1,'[]','[]','[]',0,5);

INSERT INTO "scheme_statuses" ("id","scheme_id","name","category","waiting","outcomes","requirements","responsible_roles","freeze_requirements","position") VALUES ('status-bug-test','scheme-bug','Test','in_progress',0,'[]','[{"kind":"people","role":"tester"},{"kind":"comment","role":"assignees"}]','["tester"]',0,6);

INSERT INTO "scheme_statuses" ("id","scheme_id","name","category","waiting","outcomes","requirements","responsible_roles","freeze_requirements","position") VALUES ('status-bug-done','scheme-bug','Done','done',0,'["fixed", "wont_fix", "duplicate", "cancelled"]','[{"kind":"comment","role":"tester","outcome":"fixed"}]','[]',0,7);

INSERT INTO "scheme_statuses" ("id","scheme_id","name","category","waiting","outcomes","requirements","responsible_roles","freeze_requirements","position") VALUES ('status-task-backlog','scheme-task','Backlog','queue',0,'[]','[]','[]',0,0);

INSERT INTO "scheme_statuses" ("id","scheme_id","name","category","waiting","outcomes","requirements","responsible_roles","freeze_requirements","position") VALUES ('status-task-to-do','scheme-task','To Do','queue',0,'[]','[]','[]',0,1);

INSERT INTO "scheme_statuses" ("id","scheme_id","name","category","waiting","outcomes","requirements","responsible_roles","freeze_requirements","position") VALUES ('status-task-creation','scheme-task','Creation','in_progress',0,'[]','[]','[]',0,2);

INSERT INTO "scheme_statuses" ("id","scheme_id","name","category","waiting","outcomes","requirements","responsible_roles","freeze_requirements","position") VALUES ('status-task-done','scheme-task','Done','done',0,'["done", "cancelled"]','[]','[]',0,3);

INSERT INTO "scheme_statuses" ("id","scheme_id","name","category","waiting","outcomes","requirements","responsible_roles","freeze_requirements","position") VALUES ('status-request-backlog','scheme-request','Backlog','queue',0,'[]','[]','[]',0,0);

INSERT INTO "scheme_statuses" ("id","scheme_id","name","category","waiting","outcomes","requirements","responsible_roles","freeze_requirements","position") VALUES ('status-request-to-do','scheme-request','To Do','queue',0,'[]','[]','[]',0,1);

INSERT INTO "scheme_statuses" ("id","scheme_id","name","category","waiting","outcomes","requirements","responsible_roles","freeze_requirements","position") VALUES ('status-request-creation','scheme-request','Creation','in_progress',0,'[]','[]','[]',0,2);

INSERT INTO "scheme_statuses" ("id","scheme_id","name","category","waiting","outcomes","requirements","responsible_roles","freeze_requirements","position") VALUES ('status-request-done','scheme-request','Done','done',0,'["done", "cancelled"]','[]','[]',0,3);

INSERT INTO "scheme_statuses" ("id","scheme_id","name","category","waiting","outcomes","requirements","responsible_roles","freeze_requirements","position") VALUES ('status-epic-backlog','scheme-epic','Backlog','queue',0,'[]','[]','[]',0,0);

INSERT INTO "scheme_statuses" ("id","scheme_id","name","category","waiting","outcomes","requirements","responsible_roles","freeze_requirements","position") VALUES ('status-epic-in-progress','scheme-epic','In Progress','in_progress',0,'[]','[]','[]',0,1);

INSERT INTO "scheme_statuses" ("id","scheme_id","name","category","waiting","outcomes","requirements","responsible_roles","freeze_requirements","position") VALUES ('status-epic-done','scheme-epic','Done','done',0,'["done", "cancelled"]','[]','[]',0,2);

INSERT INTO "scheme_statuses" ("id","scheme_id","name","category","waiting","outcomes","requirements","responsible_roles","freeze_requirements","position") VALUES ('status-goal-backlog','scheme-goal','Backlog','queue',0,'[]','[]','[]',0,0);

INSERT INTO "scheme_statuses" ("id","scheme_id","name","category","waiting","outcomes","requirements","responsible_roles","freeze_requirements","position") VALUES ('status-goal-in-progress','scheme-goal','In Progress','in_progress',0,'[]','[]','[]',0,1);

INSERT INTO "scheme_statuses" ("id","scheme_id","name","category","waiting","outcomes","requirements","responsible_roles","freeze_requirements","position") VALUES ('status-goal-done','scheme-goal','Done','done',0,'["done", "cancelled"]','[]','[]',0,2);

INSERT INTO "scheme_statuses" ("id","scheme_id","name","category","waiting","outcomes","requirements","responsible_roles","freeze_requirements","position") VALUES ('status-build-backlog','scheme-build','Backlog','queue',0,'[]','[]','[]',0,0);

INSERT INTO "scheme_statuses" ("id","scheme_id","name","category","waiting","outcomes","requirements","responsible_roles","freeze_requirements","position") VALUES ('status-build-creation','scheme-build','Creation','in_progress',0,'[]','[]','[]',0,1);

INSERT INTO "scheme_statuses" ("id","scheme_id","name","category","waiting","outcomes","requirements","responsible_roles","freeze_requirements","position") VALUES ('status-build-done','scheme-build','Done','done',0,'["done","cancelled"]','[]','[]',0,2);

INSERT INTO "scheme_statuses" ("id","scheme_id","name","category","waiting","outcomes","requirements","responsible_roles","freeze_requirements","position") VALUES ('status-absence-planned','scheme-absence','Запланировано','queue',0,'[]','[]','[]',0,0);

INSERT INTO "scheme_statuses" ("id","scheme_id","name","category","waiting","outcomes","requirements","responsible_roles","freeze_requirements","position") VALUES ('status-absence-done','scheme-absence','Завершено','done',0,'["done","cancelled"]','[]','[]',0,1);

INSERT INTO "scheme_statuses" ("id","scheme_id","name","category","waiting","outcomes","requirements","responsible_roles","freeze_requirements","position") VALUES ('status-playtest-bug-1','scheme-playtest-bug','Backlog','queue',0,'[]','[]','[]',0,0);

INSERT INTO "scheme_statuses" ("id","scheme_id","name","category","waiting","outcomes","requirements","responsible_roles","freeze_requirements","position") VALUES ('status-playtest-bug-2','scheme-playtest-bug','Discovery','in_progress',0,'[]','[{"kind": "people", "role": "assignees"}, {"kind": "field", "fieldKey": "due_date"}]','["gd"]',0,1);

INSERT INTO "scheme_statuses" ("id","scheme_id","name","category","waiting","outcomes","requirements","responsible_roles","freeze_requirements","position") VALUES ('status-playtest-bug-3','scheme-playtest-bug','Discovery Done','in_progress',1,'[]','[]','["pm"]',0,2);

INSERT INTO "scheme_statuses" ("id","scheme_id","name","category","waiting","outcomes","requirements","responsible_roles","freeze_requirements","position") VALUES ('status-playtest-bug-4','scheme-playtest-bug','To Do','queue',0,'[]','[{"kind":"bug_report"},{"kind":"people","role":"assignees"}]','["assignees"]',0,3);

INSERT INTO "scheme_statuses" ("id","scheme_id","name","category","waiting","outcomes","requirements","responsible_roles","freeze_requirements","position") VALUES ('status-playtest-bug-5','scheme-playtest-bug','Implementation','in_progress',0,'[]','[]','["assignees"]',0,4);

INSERT INTO "scheme_statuses" ("id","scheme_id","name","category","waiting","outcomes","requirements","responsible_roles","freeze_requirements","position") VALUES ('status-playtest-bug-6','scheme-playtest-bug','Implementation Done','in_progress',1,'[]','[]','[]',0,5);

INSERT INTO "scheme_statuses" ("id","scheme_id","name","category","waiting","outcomes","requirements","responsible_roles","freeze_requirements","position") VALUES ('status-playtest-bug-7','scheme-playtest-bug','Test','in_progress',0,'[]','[{"kind":"people","role":"tester"},{"kind":"comment","role":"assignees"}]','["tester"]',0,6);

INSERT INTO "scheme_statuses" ("id","scheme_id","name","category","waiting","outcomes","requirements","responsible_roles","freeze_requirements","position") VALUES ('status-playtest-bug-8','scheme-playtest-bug','Done','done',0,'["fixed", "wont_fix", "duplicate", "cancelled"]','[{"kind":"comment","role":"tester","outcome":"fixed"}]','[]',0,7);

INSERT INTO "spaces" ("id","slug","name","is_test","created_at","updated_at","enforce_subordination","wip_mode","aging_days","waiting_aging_days") VALUES ('space-direction','direction','Дирекция',0,1794852000000,1794852000000,0,'warn',NULL,NULL);

INSERT INTO "spaces" ("id","slug","name","is_test","created_at","updated_at","enforce_subordination","wip_mode","aging_days","waiting_aging_days") VALUES ('space-core','core','Core',0,1794852000000,1794852000000,0,'warn',NULL,NULL);

INSERT INTO "spaces" ("id","slug","name","is_test","created_at","updated_at","enforce_subordination","wip_mode","aging_days","waiting_aging_days") VALUES ('space-infrastructure','infrastructure','Инфраструктура',0,1794852000000,1794852000000,0,'warn',NULL,NULL);

INSERT INTO "spaces" ("id","slug","name","is_test","created_at","updated_at","enforce_subordination","wip_mode","aging_days","waiting_aging_days") VALUES ('space-production','production','Производство',0,1794852000000,1794852000000,0,'warn',NULL,NULL);

INSERT INTO "status_schemes" ("id","type_id","space_id","strict_order","created_at","updated_at","wip_limit") VALUES ('scheme-story','type-story',NULL,0,1794970000000,1794970000000,NULL);

INSERT INTO "status_schemes" ("id","type_id","space_id","strict_order","created_at","updated_at","wip_limit") VALUES ('scheme-bug','type-bug',NULL,0,1794970000000,1794970000000,NULL);

INSERT INTO "status_schemes" ("id","type_id","space_id","strict_order","created_at","updated_at","wip_limit") VALUES ('scheme-task','type-task',NULL,0,1794970000000,1794970000000,NULL);

INSERT INTO "status_schemes" ("id","type_id","space_id","strict_order","created_at","updated_at","wip_limit") VALUES ('scheme-request','type-request',NULL,0,1794970000000,1794970000000,NULL);

INSERT INTO "status_schemes" ("id","type_id","space_id","strict_order","created_at","updated_at","wip_limit") VALUES ('scheme-epic','type-epic',NULL,0,1794970000000,1794970000000,NULL);

INSERT INTO "status_schemes" ("id","type_id","space_id","strict_order","created_at","updated_at","wip_limit") VALUES ('scheme-goal','type-goal',NULL,0,1794970000000,1794970000000,NULL);

INSERT INTO "status_schemes" ("id","type_id","space_id","strict_order","created_at","updated_at","wip_limit") VALUES ('scheme-build','type-build',NULL,0,1795200000000,1795200000000,NULL);

INSERT INTO "status_schemes" ("id","type_id","space_id","strict_order","created_at","updated_at","wip_limit") VALUES ('scheme-absence','type-absence',NULL,0,1795210000000,1795210000000,NULL);

INSERT INTO "status_schemes" ("id","type_id","space_id","strict_order","created_at","updated_at","wip_limit") VALUES ('scheme-playtest-bug','type-playtest-bug',NULL,0,1795300000000,1795300000000,NULL);

INSERT INTO "ticket_counter" ("id","last_number") VALUES (1,0);

INSERT INTO "ticket_field_options" ("id","field_id","label","position") VALUES ('field-severity-blocker','field-severity','Блокер',0);

INSERT INTO "ticket_field_options" ("id","field_id","label","position") VALUES ('field-severity-critical','field-severity','Критичный',1);

INSERT INTO "ticket_field_options" ("id","field_id","label","position") VALUES ('field-severity-normal','field-severity','Обычный',2);

INSERT INTO "ticket_field_options" ("id","field_id","label","position") VALUES ('field-severity-minor','field-severity','Незначительный',3);

INSERT INTO "ticket_field_options" ("id","field_id","label","position") VALUES ('field-test-required-yes','field-test-required','Да',0);

INSERT INTO "ticket_field_options" ("id","field_id","label","position") VALUES ('field-test-required-no','field-test-required','Нет',1);

INSERT INTO "ticket_field_options" ("id","field_id","label","position") VALUES ('field-bug-decision-before','field-bug-decision','До приёмки',0);

INSERT INTO "ticket_field_options" ("id","field_id","label","position") VALUES ('field-bug-decision-later','field-bug-decision','Позже',1);

INSERT INTO "ticket_field_options" ("id","field_id","label","position") VALUES ('field-bug-decision-wont-fix','field-bug-decision','Не исправляем',2);

INSERT INTO "ticket_fields" ("id","key","name","kind","multiple","scale_id","dimension_id","is_system","is_test","created_at","updated_at") VALUES ('field-team','team','Фичекоманда','dimension',0,NULL,'dimension-team',1,0,1794960000000,1794960000000);

INSERT INTO "ticket_fields" ("id","key","name","kind","multiple","scale_id","dimension_id","is_system","is_test","created_at","updated_at") VALUES ('field-stream','stream','Стрим','dimension',0,NULL,'dimension-stream',1,0,1794960000000,1794960000000);

INSERT INTO "ticket_fields" ("id","key","name","kind","multiple","scale_id","dimension_id","is_system","is_test","created_at","updated_at") VALUES ('field-due-date','due_date','Срок','date',0,NULL,NULL,1,0,1794960000000,1794960000000);

INSERT INTO "ticket_fields" ("id","key","name","kind","multiple","scale_id","dimension_id","is_system","is_test","created_at","updated_at") VALUES ('field-size','size','Размер','estimate',0,'scale-tshirt',NULL,1,0,1794960000000,1794960000000);

INSERT INTO "ticket_fields" ("id","key","name","kind","multiple","scale_id","dimension_id","is_system","is_test","created_at","updated_at") VALUES ('field-estimate-days','estimate_days','Оценка в днях','estimate',0,'scale-days',NULL,1,0,1794960000000,1794960000000);

INSERT INTO "ticket_fields" ("id","key","name","kind","multiple","scale_id","dimension_id","is_system","is_test","created_at","updated_at") VALUES ('field-severity','severity','Серьёзность','list',0,NULL,NULL,1,0,1794960000000,1794960000000);

INSERT INTO "ticket_fields" ("id","key","name","kind","multiple","scale_id","dimension_id","is_system","is_test","created_at","updated_at") VALUES ('field-feature-goal','feature_goal','Цель фичи','text',0,NULL,NULL,0,0,1795180000000,1795180000000);

INSERT INTO "ticket_fields" ("id","key","name","kind","multiple","scale_id","dimension_id","is_system","is_test","created_at","updated_at") VALUES ('field-work-scope','work_scope','Состав работ','text',0,NULL,NULL,0,0,1795180000000,1795180000000);

INSERT INTO "ticket_fields" ("id","key","name","kind","multiple","scale_id","dimension_id","is_system","is_test","created_at","updated_at") VALUES ('field-specification','specification','Ссылка на ТЗ','text',0,NULL,NULL,0,0,1795180000000,1795180000000);

INSERT INTO "ticket_fields" ("id","key","name","kind","multiple","scale_id","dimension_id","is_system","is_test","created_at","updated_at") VALUES ('field-technical-specification','technical_specification','Ссылка на ТДД','text',0,NULL,NULL,0,0,1795180000000,1795180000000);

INSERT INTO "ticket_fields" ("id","key","name","kind","multiple","scale_id","dimension_id","is_system","is_test","created_at","updated_at") VALUES ('field-test-required','test_required','Требуется тестирование','list',0,NULL,NULL,0,0,1795180000000,1795180000000);

INSERT INTO "ticket_fields" ("id","key","name","kind","multiple","scale_id","dimension_id","is_system","is_test","created_at","updated_at") VALUES ('field-bug-decision','bug_decision','Решение по багу','list',0,NULL,NULL,0,0,1795180000000,1795180000000);

INSERT INTO "ticket_fields" ("id","key","name","kind","multiple","scale_id","dimension_id","is_system","is_test","created_at","updated_at") VALUES ('field-involved-teams','involvedTeams','Участвующие команды','dimension',1,NULL,'dimension-team',1,0,1795200000000,1795200000000);

INSERT INTO "ticket_fields" ("id","key","name","kind","multiple","scale_id","dimension_id","is_system","is_test","created_at","updated_at") VALUES ('field-coordinator','coordinator','Координатор','person',0,NULL,NULL,1,0,1795200000000,1795200000000);

INSERT INTO "ticket_fields" ("id","key","name","kind","multiple","scale_id","dimension_id","is_system","is_test","created_at","updated_at") VALUES ('field-absence-reason','absence_reason','Причина отсутствия','text',0,NULL,NULL,1,0,1795210000000,1795210000000);

INSERT INTO "ticket_templates" ("id","type_id","name","description","checklist","field_values","position","is_system","is_test","created_at","updated_at") VALUES ('template-story','type-story','Стори','## Задача


## Документы
- 

## Цели
1. 

## Требования
1. 

## Список контента
- 

## Шаги производства
1. 

## Критерии приёмки
- 
','["Документы по ссылкам прочитаны", "Критерии приёмки проверены", "Техдока и инструкция обновлены"]','{}',0,1,0,1794960000000,1794960000000);

INSERT INTO "ticket_templates" ("id","type_id","name","description","checklist","field_values","position","is_system","is_test","created_at","updated_at") VALUES ('template-task','type-task','Обычная задача','## Что сделать


## Результат

','[]','{}',0,1,0,1794960000000,1794960000000);

INSERT INTO "ticket_templates" ("id","type_id","name","description","checklist","field_values","position","is_system","is_test","created_at","updated_at") VALUES ('template-bug','type-bug','Баг','## Краткое описание


## Шаги воспроизведения
1. 
2. 

## Ожидаемый результат


## Фактический результат


## Материалы
Скриншоты, видео, логи, сборка.

## Связь с фичей
Ключ фичи, после которой найден баг (связь «вызывает»).
','[]','{"severity": "field-severity-normal"}',0,1,0,1794960000000,1794960000000);

INSERT INTO "ticket_templates" ("id","type_id","name","description","checklist","field_values","position","is_system","is_test","created_at","updated_at") VALUES ('template-build','type-build','Билд плейтеста','## Билд плейтеста

Цель и состав билда.','["Сборка","Смоук-тест","Выкладка","Рассылка тестерам"]','{}',0,1,0,1795200000000,1795200000000);

INSERT INTO "ticket_templates" ("id","type_id","name","description","checklist","field_values","position","is_system","is_test","created_at","updated_at") VALUES ('template-absence','type-absence','Отсутствие','','[]','{}',0,1,0,1795210000000,1795210000000);

INSERT INTO "ticket_templates" ("id","type_id","name","description","checklist","field_values","position","is_system","is_test","created_at","updated_at") VALUES ('template-playtest-bug','type-playtest-bug','Баг-репорт плейтеста','## Краткое описание


## Шаги воспроизведения
1. 
2. 

## Ожидаемый результат


## Фактический результат


## Материалы
Скриншоты, видео, логи, сборка.

## Связь с фичей
Ключ фичи, после которой найден баг (связь «вызывает»).
','[]','{"severity": "field-severity-normal"}',0,1,0,1795300000000,1795300000000);

INSERT INTO "ticket_type_fields" ("type_id","field_id","position") VALUES ('type-goal','field-due-date',1);

INSERT INTO "ticket_type_fields" ("type_id","field_id","position") VALUES ('type-goal','field-size',2);

INSERT INTO "ticket_type_fields" ("type_id","field_id","position") VALUES ('type-epic','field-team',1);

INSERT INTO "ticket_type_fields" ("type_id","field_id","position") VALUES ('type-epic','field-stream',2);

INSERT INTO "ticket_type_fields" ("type_id","field_id","position") VALUES ('type-epic','field-due-date',3);

INSERT INTO "ticket_type_fields" ("type_id","field_id","position") VALUES ('type-epic','field-size',4);

INSERT INTO "ticket_type_fields" ("type_id","field_id","position") VALUES ('type-epic','field-estimate-days',5);

INSERT INTO "ticket_type_fields" ("type_id","field_id","position") VALUES ('type-story','field-team',1);

INSERT INTO "ticket_type_fields" ("type_id","field_id","position") VALUES ('type-story','field-stream',2);

INSERT INTO "ticket_type_fields" ("type_id","field_id","position") VALUES ('type-story','field-size',3);

INSERT INTO "ticket_type_fields" ("type_id","field_id","position") VALUES ('type-story','field-estimate-days',4);

INSERT INTO "ticket_type_fields" ("type_id","field_id","position") VALUES ('type-story','field-due-date',5);

INSERT INTO "ticket_type_fields" ("type_id","field_id","position") VALUES ('type-task','field-team',1);

INSERT INTO "ticket_type_fields" ("type_id","field_id","position") VALUES ('type-task','field-stream',2);

INSERT INTO "ticket_type_fields" ("type_id","field_id","position") VALUES ('type-task','field-estimate-days',3);

INSERT INTO "ticket_type_fields" ("type_id","field_id","position") VALUES ('type-task','field-due-date',4);

INSERT INTO "ticket_type_fields" ("type_id","field_id","position") VALUES ('type-bug','field-team',1);

INSERT INTO "ticket_type_fields" ("type_id","field_id","position") VALUES ('type-bug','field-stream',2);

INSERT INTO "ticket_type_fields" ("type_id","field_id","position") VALUES ('type-bug','field-severity',3);

INSERT INTO "ticket_type_fields" ("type_id","field_id","position") VALUES ('type-bug','field-estimate-days',4);

INSERT INTO "ticket_type_fields" ("type_id","field_id","position") VALUES ('type-request','field-team',1);

INSERT INTO "ticket_type_fields" ("type_id","field_id","position") VALUES ('type-request','field-stream',2);

INSERT INTO "ticket_type_fields" ("type_id","field_id","position") VALUES ('type-request','field-due-date',3);

INSERT INTO "ticket_type_fields" ("type_id","field_id","position") VALUES ('type-story','field-feature-goal',6);

INSERT INTO "ticket_type_fields" ("type_id","field_id","position") VALUES ('type-story','field-specification',8);

INSERT INTO "ticket_type_fields" ("type_id","field_id","position") VALUES ('type-story','field-technical-specification',9);

INSERT INTO "ticket_type_fields" ("type_id","field_id","position") VALUES ('type-story','field-test-required',10);

INSERT INTO "ticket_type_fields" ("type_id","field_id","position") VALUES ('type-story','field-work-scope',7);

INSERT INTO "ticket_type_fields" ("type_id","field_id","position") VALUES ('type-bug','field-bug-decision',5);

INSERT INTO "ticket_type_fields" ("type_id","field_id","position") VALUES ('type-bug','field-coordinator',6);

INSERT INTO "ticket_type_fields" ("type_id","field_id","position") VALUES ('type-bug','field-involved-teams',7);

INSERT INTO "ticket_type_fields" ("type_id","field_id","position") VALUES ('type-build','field-coordinator',0);

INSERT INTO "ticket_type_fields" ("type_id","field_id","position") VALUES ('type-build','field-involved-teams',1);

INSERT INTO "ticket_type_fields" ("type_id","field_id","position") VALUES ('type-epic','field-coordinator',6);

INSERT INTO "ticket_type_fields" ("type_id","field_id","position") VALUES ('type-epic','field-involved-teams',7);

INSERT INTO "ticket_type_fields" ("type_id","field_id","position") VALUES ('type-goal','field-coordinator',3);

INSERT INTO "ticket_type_fields" ("type_id","field_id","position") VALUES ('type-goal','field-involved-teams',4);

INSERT INTO "ticket_type_fields" ("type_id","field_id","position") VALUES ('type-request','field-coordinator',4);

INSERT INTO "ticket_type_fields" ("type_id","field_id","position") VALUES ('type-request','field-involved-teams',5);

INSERT INTO "ticket_type_fields" ("type_id","field_id","position") VALUES ('type-story','field-coordinator',11);

INSERT INTO "ticket_type_fields" ("type_id","field_id","position") VALUES ('type-story','field-involved-teams',12);

INSERT INTO "ticket_type_fields" ("type_id","field_id","position") VALUES ('type-task','field-coordinator',5);

INSERT INTO "ticket_type_fields" ("type_id","field_id","position") VALUES ('type-task','field-involved-teams',6);

INSERT INTO "ticket_type_fields" ("type_id","field_id","position") VALUES ('type-build','field-team',2);

INSERT INTO "ticket_type_fields" ("type_id","field_id","position") VALUES ('type-build','field-stream',3);

INSERT INTO "ticket_type_fields" ("type_id","field_id","position") VALUES ('type-build','field-due-date',4);

INSERT INTO "ticket_type_fields" ("type_id","field_id","position") VALUES ('type-absence','field-absence-reason',0);

INSERT INTO "ticket_type_fields" ("type_id","field_id","position") VALUES ('type-playtest-bug','field-bug-decision',5);

INSERT INTO "ticket_type_fields" ("type_id","field_id","position") VALUES ('type-playtest-bug','field-coordinator',6);

INSERT INTO "ticket_type_fields" ("type_id","field_id","position") VALUES ('type-playtest-bug','field-estimate-days',4);

INSERT INTO "ticket_type_fields" ("type_id","field_id","position") VALUES ('type-playtest-bug','field-involved-teams',7);

INSERT INTO "ticket_type_fields" ("type_id","field_id","position") VALUES ('type-playtest-bug','field-severity',3);

INSERT INTO "ticket_type_fields" ("type_id","field_id","position") VALUES ('type-playtest-bug','field-stream',2);

INSERT INTO "ticket_type_fields" ("type_id","field_id","position") VALUES ('type-playtest-bug','field-team',1);

INSERT INTO "ticket_type_fields" ("type_id","field_id","position") VALUES ('type-bug','field-due-date',8);

INSERT INTO "ticket_type_fields" ("type_id","field_id","position") VALUES ('type-playtest-bug','field-due-date',8);

INSERT INTO "ticket_types" ("id","key","name","color","icon","rollups","is_system","is_test","created_at","updated_at","outcomes","icon_color") VALUES ('type-goal','goal','Цель','#7C3AED','target','{"status": true, "progress": "children", "progressByEstimate": false, "dates": true, "estimates": true}',1,0,1794960000000,1794960000000,'[{"key":"done","label":"Выполнено"},{"key":"cancelled","label":"Отменено"}]',NULL);

INSERT INTO "ticket_types" ("id","key","name","color","icon","rollups","is_system","is_test","created_at","updated_at","outcomes","icon_color") VALUES ('type-epic','epic','Эпик','#9333EA','lightning','{"status": true, "progress": "children", "progressByEstimate": false, "dates": true, "estimates": true}',1,0,1794960000000,1794960000000,'[{"key":"done","label":"Выполнено"},{"key":"cancelled","label":"Отменено"}]',NULL);

INSERT INTO "ticket_types" ("id","key","name","color","icon","rollups","is_system","is_test","created_at","updated_at","outcomes","icon_color") VALUES ('type-story','story','Стори','#16A34A','book-open','{"status": false, "progress": "both", "progressByEstimate": false, "dates": false, "estimates": true}',1,0,1794960000000,1794960000000,'[{"key":"done","label":"Выполнено"},{"key":"cancelled","label":"Отменено"}]',NULL);

INSERT INTO "ticket_types" ("id","key","name","color","icon","rollups","is_system","is_test","created_at","updated_at","outcomes","icon_color") VALUES ('type-task','task','Задача','#2563EB','check-square','{"status": false, "progress": "checklist", "progressByEstimate": false, "dates": false, "estimates": false}',1,0,1794960000000,1794960000000,'[{"key":"done","label":"Выполнено"},{"key":"cancelled","label":"Отменено"}]',NULL);

INSERT INTO "ticket_types" ("id","key","name","color","icon","rollups","is_system","is_test","created_at","updated_at","outcomes","icon_color") VALUES ('type-bug','bug','Баг','#DC2626','bug','{"status": false, "progress": "checklist", "progressByEstimate": false, "dates": false, "estimates": false}',1,0,1794960000000,1794960000000,'[{"key":"fixed","label":"Исправлено"},{"key":"wont_fix","label":"Не исправляем"},{"key":"duplicate","label":"Дубль"},{"key":"cancelled","label":"Отменено"}]',NULL);

INSERT INTO "ticket_types" ("id","key","name","color","icon","rollups","is_system","is_test","created_at","updated_at","outcomes","icon_color") VALUES ('type-request','request','Реквест','#D97706','megaphone','{"status": false, "progress": "checklist", "progressByEstimate": false, "dates": false, "estimates": false}',1,0,1794960000000,1794960000000,'[{"key":"done","label":"Выполнено"},{"key":"cancelled","label":"Отменено"}]',NULL);

INSERT INTO "ticket_types" ("id","key","name","color","icon","rollups","is_system","is_test","created_at","updated_at","outcomes","icon_color") VALUES ('type-build','build','Билд','#D6A62C','Package','{"status":true,"progress":"children","progressByEstimate":false,"dates":false,"estimates":true}',1,0,1795200000000,1795200000000,'[{"key":"done","label":"Выполнено"},{"key":"cancelled","label":"Отменено"}]',NULL);

INSERT INTO "ticket_types" ("id","key","name","color","icon","rollups","is_system","is_test","created_at","updated_at","outcomes","icon_color") VALUES ('type-absence','Absence','Отсутствие','#6485C2','CalendarBlank','{"status":false,"progress":"none","progressByEstimate":false,"dates":false,"estimates":false}',1,0,1795210000000,1795210000000,'[{"key":"done","label":"Завершено"},{"key":"cancelled","label":"Отменено"}]',NULL);

INSERT INTO "ticket_types" ("id","key","name","color","icon","rollups","is_system","is_test","created_at","updated_at","outcomes","icon_color") VALUES ('type-playtest-bug','playtest_bug','Баг-репорт плейтеста','#DC2626','bug','{"status": false, "progress": "checklist", "progressByEstimate": false, "dates": false, "estimates": false}',1,0,1795300000000,1795300000000,'[{"key":"fixed","label":"Исправлено"},{"key":"wont_fix","label":"Не исправляем"},{"key":"duplicate","label":"Дубль"},{"key":"cancelled","label":"Отменено"}]',NULL);

INSERT INTO "trash_settings" ("id","retention_days","last_purge_at","updated_by","updated_at") VALUES (1,90,NULL,NULL,1795060000000);

INSERT INTO "wip_settings" ("id","default_norm","window_minutes","team_share","digest_hour") VALUES (1,3,15,34,9);

ALTER TABLE "access_grants" ADD FOREIGN KEY ("created_by") REFERENCES "users" ("id") ON DELETE NO ACTION ON UPDATE NO ACTION DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE "access_grants" ADD FOREIGN KEY ("profile_id") REFERENCES "access_profiles" ("id") ON DELETE CASCADE ON UPDATE NO ACTION DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE "access_grants" ADD FOREIGN KEY ("branch_id") REFERENCES "tickets" ("id") ON DELETE CASCADE ON UPDATE NO ACTION DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE "access_grants" ADD FOREIGN KEY ("space_id") REFERENCES "spaces" ("id") ON DELETE CASCADE ON UPDATE NO ACTION DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE "attachment_settings" ADD FOREIGN KEY ("updated_by") REFERENCES "users" ("id") ON DELETE NO ACTION ON UPDATE NO ACTION DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE "attachment_uploads" ADD FOREIGN KEY ("user_id") REFERENCES "users" ("id") ON DELETE CASCADE ON UPDATE NO ACTION DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE "attachment_uploads" ADD FOREIGN KEY ("ticket_id") REFERENCES "tickets" ("id") ON DELETE CASCADE ON UPDATE NO ACTION DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE "attachments" ADD FOREIGN KEY ("uploaded_by") REFERENCES "users" ("id") ON DELETE NO ACTION ON UPDATE NO ACTION DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE "attachments" ADD FOREIGN KEY ("ticket_id") REFERENCES "tickets" ("id") ON DELETE CASCADE ON UPDATE NO ACTION DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE "board_prefs" ADD FOREIGN KEY ("user_id") REFERENCES "users" ("id") ON DELETE CASCADE ON UPDATE NO ACTION DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE "board_prefs" ADD FOREIGN KEY ("board_id") REFERENCES "boards" ("id") ON DELETE CASCADE ON UPDATE NO ACTION DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE "board_ranks" ADD FOREIGN KEY ("ticket_id") REFERENCES "tickets" ("id") ON DELETE CASCADE ON UPDATE NO ACTION DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE "board_ranks" ADD FOREIGN KEY ("board_id") REFERENCES "boards" ("id") ON DELETE CASCADE ON UPDATE NO ACTION DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE "board_template_instances" ADD FOREIGN KEY ("board_id") REFERENCES "boards" ("id") ON DELETE CASCADE ON UPDATE NO ACTION DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE "board_template_instances" ADD FOREIGN KEY ("actor_id") REFERENCES "users" ("id") ON DELETE CASCADE ON UPDATE NO ACTION DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE "board_templates" ADD FOREIGN KEY ("created_by") REFERENCES "users" ("id") ON DELETE NO ACTION ON UPDATE NO ACTION DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE "board_templates" ADD FOREIGN KEY ("space_id") REFERENCES "spaces" ("id") ON DELETE CASCADE ON UPDATE NO ACTION DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE "boards" ADD FOREIGN KEY ("owner_id") REFERENCES "users" ("id") ON DELETE CASCADE ON UPDATE NO ACTION DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE "boards" ADD FOREIGN KEY ("space_id") REFERENCES "spaces" ("id") ON DELETE CASCADE ON UPDATE NO ACTION DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE "bot_notification_credentials" ADD FOREIGN KEY ("user_id") REFERENCES "users" ("id") ON DELETE CASCADE ON UPDATE NO ACTION DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE "bot_ticket_credentials" ADD FOREIGN KEY ("user_id") REFERENCES "users" ("id") ON DELETE CASCADE ON UPDATE NO ACTION DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE "bot_ticket_plans" ADD FOREIGN KEY ("undo_of") REFERENCES "bot_ticket_plans" ("id") ON DELETE CASCADE ON UPDATE NO ACTION DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE "bot_ticket_plans" ADD FOREIGN KEY ("user_id") REFERENCES "users" ("id") ON DELETE CASCADE ON UPDATE NO ACTION DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE "catalog_profiles" ADD FOREIGN KEY ("user_id") REFERENCES "users" ("id") ON DELETE CASCADE ON UPDATE NO ACTION DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE "comment_mentions" ADD FOREIGN KEY ("comment_id") REFERENCES "ticket_comments" ("id") ON DELETE CASCADE ON UPDATE NO ACTION DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE "dev_yourwiki_access" ADD FOREIGN KEY ("document_id") REFERENCES "dev_yourwiki_documents" ("id") ON DELETE CASCADE ON UPDATE NO ACTION DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE "dev_yourwiki_requests" ADD FOREIGN KEY ("document_id") REFERENCES "dev_yourwiki_documents" ("id") ON DELETE CASCADE ON UPDATE NO ACTION DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE "dimension_options" ADD FOREIGN KEY ("dimension_id") REFERENCES "dimensions" ("id") ON DELETE CASCADE ON UPDATE NO ACTION DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE "estimate_converter_entries" ADD FOREIGN KEY ("value_id") REFERENCES "estimate_scale_values" ("id") ON DELETE CASCADE ON UPDATE NO ACTION DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE "estimate_converter_entries" ADD FOREIGN KEY ("scale_id") REFERENCES "estimate_scales" ("id") ON DELETE CASCADE ON UPDATE NO ACTION DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE "estimate_converter_entries" ADD FOREIGN KEY ("space_id") REFERENCES "spaces" ("id") ON DELETE CASCADE ON UPDATE NO ACTION DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE "estimate_scale_values" ADD FOREIGN KEY ("scale_id") REFERENCES "estimate_scales" ("id") ON DELETE CASCADE ON UPDATE NO ACTION DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE "event_queue" ADD FOREIGN KEY ("user_id") REFERENCES "users" ("id") ON DELETE CASCADE ON UPDATE NO ACTION DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE "feature_team_members" ADD FOREIGN KEY ("user_id") REFERENCES "users" ("id") ON DELETE CASCADE ON UPDATE NO ACTION DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE "feature_team_members" ADD FOREIGN KEY ("team_id") REFERENCES "feature_teams" ("id") ON DELETE CASCADE ON UPDATE NO ACTION DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE "feature_teams" ADD FOREIGN KEY ("pm_id") REFERENCES "users" ("id") ON DELETE SET NULL ON UPDATE NO ACTION DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE "field_masks" ADD FOREIGN KEY ("profile_id") REFERENCES "access_profiles" ("id") ON DELETE CASCADE ON UPDATE NO ACTION DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE "field_masks" ADD FOREIGN KEY ("field_id") REFERENCES "ticket_fields" ("id") ON DELETE CASCADE ON UPDATE NO ACTION DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE "filter_subscription_matches" ADD FOREIGN KEY ("ticket_id") REFERENCES "tickets" ("id") ON DELETE CASCADE ON UPDATE NO ACTION DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE "filter_subscription_matches" ADD FOREIGN KEY ("subscription_id") REFERENCES "filter_subscriptions" ("id") ON DELETE CASCADE ON UPDATE NO ACTION DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE "filter_subscriptions" ADD FOREIGN KEY ("user_id") REFERENCES "users" ("id") ON DELETE CASCADE ON UPDATE NO ACTION DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE "filter_subscriptions" ADD FOREIGN KEY ("filter_id") REFERENCES "saved_filters" ("id") ON DELETE CASCADE ON UPDATE NO ACTION DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE "guild_members" ADD FOREIGN KEY ("user_id") REFERENCES "users" ("id") ON DELETE CASCADE ON UPDATE NO ACTION DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE "guild_members" ADD FOREIGN KEY ("guild_id") REFERENCES "guilds" ("id") ON DELETE CASCADE ON UPDATE NO ACTION DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE "guilds" ADD FOREIGN KEY ("lead_id") REFERENCES "users" ("id") ON DELETE SET NULL ON UPDATE NO ACTION DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE "identity_bindings" ADD FOREIGN KEY ("user_id") REFERENCES "users" ("id") ON DELETE NO ACTION ON UPDATE NO ACTION DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE "import_ticket_aliases" ADD FOREIGN KEY ("ticket_id") REFERENCES "tickets" ("id") ON DELETE CASCADE ON UPDATE NO ACTION DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE "notification_email_settings" ADD FOREIGN KEY ("user_id") REFERENCES "users" ("id") ON DELETE CASCADE ON UPDATE NO ACTION DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE "notification_feed_counters" ADD FOREIGN KEY ("user_id") REFERENCES "users" ("id") ON DELETE CASCADE ON UPDATE NO ACTION DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE "notification_feed_state" ADD FOREIGN KEY ("user_id") REFERENCES "users" ("id") ON DELETE CASCADE ON UPDATE NO ACTION DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE "notification_feed_state" ADD FOREIGN KEY ("notification_id") REFERENCES "notifications" ("id") ON DELETE CASCADE ON UPDATE NO ACTION DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE "notification_prefs" ADD FOREIGN KEY ("user_id") REFERENCES "users" ("id") ON DELETE CASCADE ON UPDATE NO ACTION DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE "notifications" ADD FOREIGN KEY ("actor_id") REFERENCES "users" ("id") ON DELETE NO ACTION ON UPDATE NO ACTION DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE "notifications" ADD FOREIGN KEY ("user_id") REFERENCES "users" ("id") ON DELETE CASCADE ON UPDATE NO ACTION DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE "overload_state" ADD FOREIGN KEY ("user_id") REFERENCES "users" ("id") ON DELETE CASCADE ON UPDATE NO ACTION DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE "parent_traces" ADD FOREIGN KEY ("created_by") REFERENCES "users" ("id") ON DELETE NO ACTION ON UPDATE NO ACTION DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE "parent_traces" ADD FOREIGN KEY ("parent_id") REFERENCES "tickets" ("id") ON DELETE NO ACTION ON UPDATE NO ACTION DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE "parent_traces" ADD FOREIGN KEY ("child_id") REFERENCES "tickets" ("id") ON DELETE NO ACTION ON UPDATE NO ACTION DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE "pinned_links" ADD FOREIGN KEY ("created_by") REFERENCES "users" ("id") ON DELETE CASCADE ON UPDATE NO ACTION DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE "pinned_links" ADD FOREIGN KEY ("board_id") REFERENCES "boards" ("id") ON DELETE CASCADE ON UPDATE NO ACTION DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE "pinned_links" ADD FOREIGN KEY ("space_id") REFERENCES "spaces" ("id") ON DELETE CASCADE ON UPDATE NO ACTION DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE "process_hints" ADD FOREIGN KEY ("updated_by") REFERENCES "users" ("id") ON DELETE NO ACTION ON UPDATE NO ACTION DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE "saved_filters" ADD FOREIGN KEY ("space_id") REFERENCES "spaces" ("id") ON DELETE CASCADE ON UPDATE NO ACTION DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE "saved_filters" ADD FOREIGN KEY ("owner_id") REFERENCES "users" ("id") ON DELETE SET NULL ON UPDATE NO ACTION DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE "scheme_statuses" ADD FOREIGN KEY ("scheme_id") REFERENCES "status_schemes" ("id") ON DELETE CASCADE ON UPDATE NO ACTION DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE "security_events" ADD FOREIGN KEY ("actor_id") REFERENCES "users" ("id") ON DELETE NO ACTION ON UPDATE NO ACTION DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE "sessions" ADD FOREIGN KEY ("user_id") REFERENCES "users" ("id") ON DELETE CASCADE ON UPDATE NO ACTION DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE "space_milestones" ADD FOREIGN KEY ("pinned_by") REFERENCES "users" ("id") ON DELETE SET NULL ON UPDATE NO ACTION DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE "space_milestones" ADD FOREIGN KEY ("ticket_id") REFERENCES "tickets" ("id") ON DELETE CASCADE ON UPDATE NO ACTION DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE "space_milestones" ADD FOREIGN KEY ("space_id") REFERENCES "spaces" ("id") ON DELETE CASCADE ON UPDATE NO ACTION DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE "space_template_installs" ADD FOREIGN KEY ("space_id") REFERENCES "spaces" ("id") ON DELETE CASCADE ON UPDATE NO ACTION DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE "space_template_instances" ADD FOREIGN KEY ("space_id") REFERENCES "spaces" ("id") ON DELETE CASCADE ON UPDATE NO ACTION DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE "space_template_instances" ADD FOREIGN KEY ("actor_id") REFERENCES "users" ("id") ON DELETE CASCADE ON UPDATE NO ACTION DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE "space_templates" ADD FOREIGN KEY ("created_by") REFERENCES "users" ("id") ON DELETE NO ACTION ON UPDATE NO ACTION DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE "status_schemes" ADD FOREIGN KEY ("space_id") REFERENCES "spaces" ("id") ON DELETE CASCADE ON UPDATE NO ACTION DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE "status_schemes" ADD FOREIGN KEY ("type_id") REFERENCES "ticket_types" ("id") ON DELETE CASCADE ON UPDATE NO ACTION DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE "ticket_closure" ADD FOREIGN KEY ("descendant_id") REFERENCES "tickets" ("id") ON DELETE CASCADE ON UPDATE NO ACTION DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE "ticket_closure" ADD FOREIGN KEY ("ancestor_id") REFERENCES "tickets" ("id") ON DELETE CASCADE ON UPDATE NO ACTION DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE "ticket_comments" ADD FOREIGN KEY ("created_ticket_id") REFERENCES "tickets" ("id") ON DELETE NO ACTION ON UPDATE NO ACTION DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE "ticket_comments" ADD FOREIGN KEY ("deleted_by") REFERENCES "users" ("id") ON DELETE NO ACTION ON UPDATE NO ACTION DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE "ticket_comments" ADD FOREIGN KEY ("author_id") REFERENCES "users" ("id") ON DELETE NO ACTION ON UPDATE NO ACTION DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE "ticket_comments" ADD FOREIGN KEY ("ticket_id") REFERENCES "tickets" ("id") ON DELETE NO ACTION ON UPDATE NO ACTION DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE "ticket_field_options" ADD FOREIGN KEY ("field_id") REFERENCES "ticket_fields" ("id") ON DELETE CASCADE ON UPDATE NO ACTION DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE "ticket_fields" ADD FOREIGN KEY ("dimension_id") REFERENCES "dimensions" ("id") ON DELETE NO ACTION ON UPDATE NO ACTION DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE "ticket_fields" ADD FOREIGN KEY ("scale_id") REFERENCES "estimate_scales" ("id") ON DELETE NO ACTION ON UPDATE NO ACTION DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE "ticket_history" ADD FOREIGN KEY ("actor_id") REFERENCES "users" ("id") ON DELETE NO ACTION ON UPDATE NO ACTION DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE "ticket_history" ADD FOREIGN KEY ("ticket_id") REFERENCES "tickets" ("id") ON DELETE NO ACTION ON UPDATE NO ACTION DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE "ticket_links" ADD FOREIGN KEY ("created_by") REFERENCES "users" ("id") ON DELETE NO ACTION ON UPDATE NO ACTION DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE "ticket_links" ADD FOREIGN KEY ("to_id") REFERENCES "tickets" ("id") ON DELETE CASCADE ON UPDATE NO ACTION DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE "ticket_links" ADD FOREIGN KEY ("from_id") REFERENCES "tickets" ("id") ON DELETE CASCADE ON UPDATE NO ACTION DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE "ticket_links" ADD FOREIGN KEY ("type_id") REFERENCES "link_types" ("id") ON DELETE NO ACTION ON UPDATE NO ACTION DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE "ticket_numbers" ADD FOREIGN KEY ("parent_id") REFERENCES "tickets" ("id") ON DELETE CASCADE ON UPDATE NO ACTION DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE "ticket_numbers" ADD FOREIGN KEY ("ticket_id") REFERENCES "tickets" ("id") ON DELETE CASCADE ON UPDATE NO ACTION DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE "ticket_operations" ADD FOREIGN KEY ("result_key") REFERENCES "tickets" ("key") ON DELETE NO ACTION ON UPDATE NO ACTION DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE "ticket_operations" ADD FOREIGN KEY ("actor_id") REFERENCES "users" ("id") ON DELETE NO ACTION ON UPDATE NO ACTION DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE "ticket_parents" ADD FOREIGN KEY ("created_by") REFERENCES "users" ("id") ON DELETE NO ACTION ON UPDATE NO ACTION DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE "ticket_parents" ADD FOREIGN KEY ("child_id") REFERENCES "tickets" ("id") ON DELETE CASCADE ON UPDATE NO ACTION DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE "ticket_parents" ADD FOREIGN KEY ("parent_id") REFERENCES "tickets" ("id") ON DELETE CASCADE ON UPDATE NO ACTION DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE "ticket_people" ADD FOREIGN KEY ("user_id") REFERENCES "users" ("id") ON DELETE NO ACTION ON UPDATE NO ACTION DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE "ticket_people" ADD FOREIGN KEY ("ticket_id") REFERENCES "tickets" ("id") ON DELETE CASCADE ON UPDATE NO ACTION DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE "ticket_redirects" ADD FOREIGN KEY ("created_by") REFERENCES "users" ("id") ON DELETE NO ACTION ON UPDATE NO ACTION DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE "ticket_redirects" ADD FOREIGN KEY ("target_id") REFERENCES "tickets" ("id") ON DELETE NO ACTION ON UPDATE NO ACTION DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE "ticket_redirects" ADD FOREIGN KEY ("source_id") REFERENCES "tickets" ("id") ON DELETE NO ACTION ON UPDATE NO ACTION DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE "ticket_restrictions" ADD FOREIGN KEY ("source_id") REFERENCES "tickets" ("id") ON DELETE CASCADE ON UPDATE NO ACTION DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE "ticket_restrictions" ADD FOREIGN KEY ("ticket_id") REFERENCES "tickets" ("id") ON DELETE CASCADE ON UPDATE NO ACTION DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE "ticket_rework" ADD FOREIGN KEY ("feature_id") REFERENCES "tickets" ("id") ON DELETE NO ACTION ON UPDATE NO ACTION DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE "ticket_rework" ADD FOREIGN KEY ("owner_id") REFERENCES "users" ("id") ON DELETE NO ACTION ON UPDATE NO ACTION DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE "ticket_rework" ADD FOREIGN KEY ("ticket_id") REFERENCES "tickets" ("id") ON DELETE CASCADE ON UPDATE NO ACTION DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE "ticket_source_links" ADD FOREIGN KEY ("comment_id") REFERENCES "ticket_comments" ("id") ON DELETE CASCADE ON UPDATE NO ACTION DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE "ticket_source_links" ADD FOREIGN KEY ("ticket_id") REFERENCES "tickets" ("id") ON DELETE CASCADE ON UPDATE NO ACTION DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE "ticket_templates" ADD FOREIGN KEY ("type_id") REFERENCES "ticket_types" ("id") ON DELETE CASCADE ON UPDATE NO ACTION DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE "ticket_type_fields" ADD FOREIGN KEY ("field_id") REFERENCES "ticket_fields" ("id") ON DELETE CASCADE ON UPDATE NO ACTION DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE "ticket_type_fields" ADD FOREIGN KEY ("type_id") REFERENCES "ticket_types" ("id") ON DELETE CASCADE ON UPDATE NO ACTION DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE "ticket_type_parents" ADD FOREIGN KEY ("parent_type_id") REFERENCES "ticket_types" ("id") ON DELETE CASCADE ON UPDATE NO ACTION DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE "ticket_type_parents" ADD FOREIGN KEY ("type_id") REFERENCES "ticket_types" ("id") ON DELETE CASCADE ON UPDATE NO ACTION DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE "ticket_visibility_allow" ADD FOREIGN KEY ("ticket_id") REFERENCES "tickets" ("id") ON DELETE CASCADE ON UPDATE NO ACTION DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE "ticket_web_links" ADD FOREIGN KEY ("created_by") REFERENCES "users" ("id") ON DELETE NO ACTION ON UPDATE NO ACTION DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE "ticket_web_links" ADD FOREIGN KEY ("ticket_id") REFERENCES "tickets" ("id") ON DELETE CASCADE ON UPDATE NO ACTION DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE "tickets" ADD FOREIGN KEY ("deleted_by") REFERENCES "users" ("id") ON DELETE NO ACTION ON UPDATE NO ACTION DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE "tickets" ADD FOREIGN KEY ("updated_by") REFERENCES "users" ("id") ON DELETE NO ACTION ON UPDATE NO ACTION DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE "tickets" ADD FOREIGN KEY ("created_by") REFERENCES "users" ("id") ON DELETE NO ACTION ON UPDATE NO ACTION DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE "tickets" ADD FOREIGN KEY ("status_id") REFERENCES "scheme_statuses" ("id") ON DELETE NO ACTION ON UPDATE NO ACTION DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE "tickets" ADD FOREIGN KEY ("type_id") REFERENCES "ticket_types" ("id") ON DELETE NO ACTION ON UPDATE NO ACTION DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE "tickets" ADD FOREIGN KEY ("space_id") REFERENCES "spaces" ("id") ON DELETE NO ACTION ON UPDATE NO ACTION DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE "trash_batches" ADD FOREIGN KEY ("deleted_by") REFERENCES "users" ("id") ON DELETE NO ACTION ON UPDATE NO ACTION DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE "trash_relations" ADD FOREIGN KEY ("ticket_id") REFERENCES "tickets" ("id") ON DELETE CASCADE ON UPDATE NO ACTION DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE "trash_settings" ADD FOREIGN KEY ("updated_by") REFERENCES "users" ("id") ON DELETE NO ACTION ON UPDATE NO ACTION DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE "users" ADD FOREIGN KEY ("show_profile_id") REFERENCES "access_profiles" ("id") ON DELETE SET NULL ON UPDATE NO ACTION DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE "wip_digest" ADD FOREIGN KEY ("user_id") REFERENCES "users" ("id") ON DELETE CASCADE ON UPDATE NO ACTION DEFERRABLE INITIALLY DEFERRED;

ALTER TABLE "yourwiki_access_requests" ADD FOREIGN KEY ("user_id") REFERENCES "users" ("id") ON DELETE CASCADE ON UPDATE NO ACTION DEFERRABLE INITIALLY DEFERRED;
