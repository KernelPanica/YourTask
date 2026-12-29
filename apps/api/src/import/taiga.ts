/** Taiga full-project JSON export adapter (Taiga export_import serializers). */
export type TaigaObject = Record<string, unknown>;

export function taigaObject(value: unknown, path: string): TaigaObject {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${path}: expected a JSON object`);
  return value as TaigaObject;
}

function list(value: unknown, path: string): unknown[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new Error(`${path}: expected an array`);
  return value;
}

function scalar(value: unknown): string | undefined {
  return typeof value === "string" && value.trim()
    ? value.trim()
    : typeof value === "number" && Number.isFinite(value)
      ? String(value)
      : undefined;
}

import { aosLegacyProfile } from "./taiga-profile.js";
export interface TaigaProjectSuggestion {
  space: string | null;
  spaceSlug?: string;
  roadmap: boolean;
  requiresDecision: boolean;
  archiveReason: string | null;
}
export function suggestTaigaProject(name: string, profile?: "aos-legacy"): TaigaProjectSuggestion {
  if (!profile) return { space: null, roadmap: false, requiresDecision: true, archiveReason: null };
  const key = name.trim().toLocaleLowerCase("en-US"),
    data = aosLegacyProfile;
  const archive = new RegExp(data.archivePattern, "u").test(key);
  const project = data.directorate.includes(key)
    ? { space: "Дирекция", spaceSlug: "direction" }
    : data.production.includes(key) || archive
      ? { space: "Производство", spaceSlug: "production" }
      : data.projects[key as keyof typeof data.projects];
  return {
    space: project?.space ?? null,
    spaceSlug: project?.spaceSlug,
    roadmap: key === "roadmap",
    requiresDecision: !project || ["hypotheses", "production"].includes(key),
    archiveReason: archive ? "не размечено" : null,
  };
}
export function suggestTaigaStatus(name: string, profile?: "aos-legacy") {
  const key = name.trim().toLocaleLowerCase("en-US");
  return {
    name: profile ? (aosLegacyProfile.statuses[key as keyof typeof aosLegacyProfile.statuses] ?? name) : name,
    archiveReason: profile && key === "archived" ? "не размечено" : null,
  };
}

import type { ReportImport, TaigaImport, TaigaOptions, TaigaTicket } from "./model.js";

export function normalizeTaiga(projects: unknown[], options: TaigaOptions, report: ReportImport): TaigaImport {
  if (options.profile !== undefined && options.profile !== "aos-legacy")
    throw new Error("Unknown Taiga import profile");
  const result: TaigaImport = { people: [], tickets: [], relations: [], attachments: [] };
  const people = new Map<string, string>();
  const seen = new Set<string>();
  const namespace = options.namespace ?? "taiga";
  const key = (...parts: string[]) => [namespace, ...parts].map(encodeURIComponent).join(":");
  const loss = (kind: Parameters<ReportImport>[0]["kind"], sourceKey: string, message: string) =>
    report({ kind, sourceKey, state: "loss", message });
  function person(value: unknown): string | undefined {
    if (value === undefined || value === null || value === "") return undefined;
    const raw: TaigaObject = Array.isArray(value)
      ? { email: value[0], name: value[1] }
      : typeof value === "object"
        ? taigaObject(value, "person")
        : typeof value === "number"
          ? { id: value }
          : typeof value === "string" && !value.includes("@")
            ? { username: value }
            : { email: value };
    const email = scalar(raw.email);
    const username = scalar(raw.username);
    const identity = email ?? username ?? scalar(raw.id);
    if (!identity) {
      loss("person", key("unknown-person"), "Person has no stable email, username or ID; identity was not invented");
      return undefined;
    }
    const existing = people.get(identity.toLocaleLowerCase("en-US"));
    if (existing) {
      const record = result.people.find((entry) => entry.sourceKey === existing);
      const fullName = scalar(raw.full_name) ?? scalar(raw.name);
      if (record && fullName && record.name === identity) record.name = fullName;
      return existing;
    }
    const sourceKey = key("person", identity.toLocaleLowerCase("en-US"));
    people.set(identity.toLocaleLowerCase("en-US"), sourceKey);
    result.people.push({
      sourceKey,
      ...(email ? { email } : {}),
      ...(username ? { username } : {}),
      name: scalar(raw.full_name) ?? scalar(raw.name) ?? identity,
    });
    return sourceKey;
  }
  function timestamp(value: unknown): number | undefined {
    if (typeof value === "number" && Number.isFinite(value)) return value;
    if (typeof value !== "string" || !value.trim()) return undefined;
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  const restrictedComment = (value: TaigaObject) =>
    Boolean(value.is_hidden || value.is_private || value.delete_comment_date || value.deleted_at);
  const commentFields = new Set(["comment", "comments", "comment_versions", "body", "text", "content"]);
  function redactComment(value: unknown): unknown {
    if (Array.isArray(value)) return value.map(redactComment);
    if (!value || typeof value !== "object") return value;
    return Object.fromEntries(
      Object.entries(value)
        .filter(([field]) => !commentFields.has(field))
        .map(([field, child]) => [field, redactComment(child)]),
    );
  }
  function identified(listValue: unknown, label: string) {
    const seenDates = new Map<string, number>();
    return list(listValue, label).map((value, index) => {
      const item = taigaObject(value, label);
      const explicit = scalar(item.id);
      if (explicit) return { item, identity: explicit };
      const at = timestamp(item.created_at ?? item.created_date);
      if (at === undefined) return { item, identity: String(index) };
      const dateKey = [at, scalar(item.name) ?? ""].join(":");
      const count = (seenDates.get(dateKey) ?? 0) + 1;
      seenDates.set(dateKey, count);
      return { item, identity: `date:${dateKey}:${count}` };
    });
  }
  // Standard exports omit project IDs; slug survives a display-name change. If an ID is supplied, prefer it.
  // A simultaneous slug/name rename without a source ID requires a stable namespace/project mapping from the operator.
  const projectNames = new Map<string, string>();
  for (const input of projects) {
    const raw = taigaObject(typeof input === "string" ? JSON.parse(input) : input, "project");
    const project =
      raw.project && typeof raw.project === "object" ? { ...taigaObject(raw.project, "project.project"), ...raw } : raw;
    const name = scalar(project.name);
    const slug = scalar(project.slug) ?? name;
    if (name && slug) {
      const identity = scalar(project.id) ?? slug;
      projectNames.set(slug, identity);
      projectNames.set(name, identity);
    }
  }
  for (const input of projects) {
    const raw = taigaObject(typeof input === "string" ? JSON.parse(input) : input, "project");
    const project =
      raw.project && typeof raw.project === "object" ? { ...taigaObject(raw.project, "project.project"), ...raw } : raw;
    const name = scalar(project.name);
    if (!name) throw new Error("project.name: required for stable legacy numbers");
    const slug = scalar(project.slug) ?? name;
    const projectIdentity = scalar(project.id) ?? slug;
    const projectKey = key("project", projectIdentity);
    const suggestion = suggestTaigaProject(name, options.profile);
    const override = options.projectMap?.[name] ?? options.projectMap?.[slug];
    const spaceSlug = override?.spaceSlug ?? suggestion.spaceSlug;
    const priorKey =
      (options.profile || options.priorWork) && name.toLowerCase() === "hypotheses"
        ? "hypotheses"
        : (options.profile || options.priorWork) && name.toLowerCase() === "production"
          ? "production"
          : undefined;
    const prior = priorKey ? options.priorWork?.[priorKey] : undefined;
    const usable = Boolean(spaceSlug && (!suggestion.requiresDecision || override || prior));
    if (!usable) loss("project", projectKey, "Project needs an explicit space mapping or profile decision");
    else report({ kind: "project", sourceKey: projectKey, state: "unchanged", message: `Mapped to ${spaceSlug}` });
    person(project.owner);
    for (const item of list(project.memberships ?? project.members, `${name}.memberships`)) {
      const member = typeof item === "string" ? { user: item } : taigaObject(item, "membership");
      person(member.user ?? member);
    }
    for (const item of list(project.users, `${name}.users`)) person(item);
    const groups = [
      ["epics", "epic"],
      ["user_stories", "story"],
      ["tasks", "task"],
      ["issues", "bug"],
    ] as const;
    for (const [field, sourceType] of groups) {
      const mappedStatus = (status: string) =>
        options.statusByType?.[name]?.[sourceType]?.[status] ??
        (options.statusMap?.[name] ?? options.statusMap?.[slug])?.[status];
      const items = list(
        project[field] ?? (field === "user_stories" ? project.userstories : undefined),
        `${name}.${field}`,
      );
      for (const [index, item] of items.entries()) {
        const row = taigaObject(item, `${name}.${field}[${index}]`);
        const ref = Number(row.ref ?? row.reference ?? row.number);
        const sourceKey = key("ticket", projectIdentity, String(ref));
        const skipChildren = (message: string) => {
          loss("ticket", sourceKey, message);
          for (const { item: event, identity } of identified(row.history, "history")) {
            const historyKey = key(sourceKey, "history", identity);
            report({ kind: "history", sourceKey: historyKey, state: "skipped", message });
            if (typeof event.comment === "string" && event.comment)
              report({ kind: "comment", sourceKey: key(historyKey, "comment"), state: "skipped", message });
          }
          for (const { identity } of identified(row.comments, "comment"))
            report({ kind: "comment", sourceKey: key(sourceKey, "comment", identity), state: "skipped", message });
          for (const { identity } of identified(row.attachments, "attachment"))
            report({
              kind: "attachment",
              sourceKey: key(sourceKey, "attachment", identity),
              state: "skipped",
              message,
            });
        };
        if (!Number.isSafeInteger(ref) || ref < 1) {
          skipChildren("Ticket has no valid positive Taiga ref");
          continue;
        }
        if (seen.has(sourceKey)) {
          skipChildren("Duplicate project/ref in input; remove duplicate exports");
          continue;
        }
        seen.add(sourceKey);
        if (!usable || !spaceSlug) {
          skipChildren("Project mapping unresolved");
          continue;
        }
        const title = scalar(row.subject ?? row.title);
        const createdAt = timestamp(row.created_date ?? row.created_at);
        const updatedAt = timestamp(row.modified_date ?? row.updated_at) ?? createdAt;
        const sourceStatus = scalar(
          typeof row.status === "object" && row.status ? taigaObject(row.status, "status").name : row.status,
        );
        const statusName = sourceStatus ? mappedStatus(sourceStatus) : undefined;
        if (!title || createdAt === undefined || updatedAt === undefined || !statusName) {
          skipChildren("Ticket requires title, valid creation/update timestamps and PM-approved status mapping");
          continue;
        }
        const typeKey =
          override?.typeKey ??
          options.typeMap?.[`${name}:${sourceType}`] ??
          options.typeMap?.[sourceType] ??
          (suggestion.roadmap ? "epic" : sourceType);
        const tags = list(row.tags, "tags")
          .map((tag) => scalar(Array.isArray(tag) ? tag[0] : tag))
          .filter((tag): tag is string => !!tag);
        if (prior === "tag" && !tags.includes("prod")) tags.push("prod");
        const createdByKey = person(row.owner ?? row.created_by);
        const ticket: TaigaTicket = {
          sourceKey,
          project: name,
          ref,
          legacyNumber: `${name} #${ref}`,
          aliases: [...new Set([`${name} #${ref}`, `${slug} #${ref}`, `T-${ref}`])],
          spaceSlug,
          typeKey,
          title,
          description: typeof row.description === "string" ? row.description : "",
          statusName,
          tags,
          assigneeKeys: [
            ...new Set(
              [row.assigned_to, ...list(row.assigned_users, "assigned_users")]
                .map(person)
                .filter((v): v is string => !!v),
            ),
          ],
          watcherKeys: list(row.watchers, "watchers")
            .map(person)
            .filter((v): v is string => !!v),
          ...(createdByKey ? { createdByKey } : {}),
          createdAt,
          updatedAt,
          historyIncomplete: !Array.isArray(row.history) || row.history.length === 0,
          comments: [],
          history: [],
        };
        if (override?.archiveReason) ticket.archiveReason = override.archiveReason;
        else if (prior === "archive") ticket.archiveReason = "postponed";
        else if (suggestion.archiveReason || sourceStatus?.toLowerCase() === "archived")
          ticket.archiveReason = "unmarked";
        if (scalar(row.priority)) ticket.priority = scalar(row.priority)!;
        if (scalar(row.due_date)) ticket.endDate = scalar(row.due_date)!.slice(0, 10);
        if (scalar(row.start_date)) ticket.startDate = scalar(row.start_date)!.slice(0, 10);
        if (ticket.historyIncomplete)
          loss(
            "history",
            key(sourceKey, "history"),
            "No source status history; metrics must treat history as incomplete",
          );
        for (const { item: event, identity } of identified(row.history, "history")) {
          const eventKey = key(sourceKey, "history", identity);
          const commentKey = key(eventKey, "comment");
          if (restrictedComment(event)) (ticket.restrictedCommentKeys ??= []).push(commentKey);
          const at = timestamp(event.created_at ?? event.created_date);
          const actorKey = person(event.user ?? event.author);
          if (at === undefined) {
            ticket.historyIncomplete = true;
            loss("history", eventKey, "History timestamp missing or invalid");
            continue;
          }
          if (typeof event.comment === "string" && event.comment) {
            if (restrictedComment(event))
              loss("comment", commentKey, "Deleted, hidden or private comment body redacted from import");
            else
              ticket.comments.push({
                sourceKey: commentKey,
                body: event.comment,
                createdAt: at,
                ...(actorKey ? { authorKey: actorKey } : {}),
                ...(timestamp(event.edit_comment_date) !== undefined
                  ? { editedAt: timestamp(event.edit_comment_date)! }
                  : {}),
              });
          }
          const diff = event.diff && !Array.isArray(event.diff) ? taigaObject(event.diff, "history.diff") : {};
          ticket.history.push({
            sourceKey: eventKey,
            at,
            field: "taiga",
            from: null,
            to: restrictedComment(event)
              ? { ...taigaObject(redactComment(event), "redacted history"), comment_redacted: true }
              : redactComment(event),
            ...(actorKey ? { actorKey } : {}),
          });
          for (const [fieldName, change] of Object.entries(diff)) {
            if (fieldName.split(".").some((part) => commentFields.has(part))) continue;
            const safeChange = redactComment(change);
            const pair = Array.isArray(safeChange) ? safeChange : [null, safeChange];
            let fromText: string | undefined;
            let toText: string | undefined;
            if (fieldName === "status") {
              const statusesField =
                sourceType === "story"
                  ? "us_statuses"
                  : sourceType === "bug"
                    ? "issue_statuses"
                    : `${sourceType}_statuses`;
              const definitions = list(project[statusesField], statusesField);
              const statusText = (value: unknown): string | undefined => {
                const definition = definitions.find((item) => {
                  const candidate = taigaObject(item, statusesField);
                  return String(candidate.id) === String(value);
                });
                const original = definition ? scalar(taigaObject(definition, statusesField).name) : scalar(value);
                return original ? mappedStatus(original) : undefined;
              };
              fromText = pair[0] == null ? undefined : statusText(pair[0]);
              toText = statusText(pair[1]);
              if (!toText || (pair[0] != null && !fromText)) {
                ticket.historyIncomplete = true;
                loss(
                  "history",
                  key(eventKey, fieldName),
                  "Historical status could not be mapped; raw source values retained",
                );
              }
            }
            ticket.history.push({
              ...(fromText ? { fromText } : {}),
              ...(toText ? { toText } : {}),
              sourceKey: key(eventKey, fieldName),
              at,
              field: fieldName,
              from: pair[0] ?? null,
              to: pair[1] ?? null,
              ...(actorKey ? { actorKey } : {}),
            });
          }
        }
        for (const { item: comment, identity } of identified(row.comments, "comment")) {
          const commentKey = key(sourceKey, "comment", identity);
          const at = timestamp(comment.created_at ?? comment.created_date);
          const body = scalar(comment.comment ?? comment.text ?? comment.body);
          const authorKey = person(comment.user ?? comment.author);
          if (restrictedComment(comment)) {
            (ticket.restrictedCommentKeys ??= []).push(commentKey);
            loss("comment", commentKey, "Deleted, hidden or private comment body redacted from import");
          } else if (!body || at === undefined) loss("comment", commentKey, "Comment body/timestamp missing");
          else
            ticket.comments.push({ sourceKey: commentKey, body, createdAt: at, ...(authorKey ? { authorKey } : {}) });
        }
        for (const { item: attachment, identity } of identified(row.attachments, "attachment")) {
          const attachmentKey = key(sourceKey, "attachment", identity);
          const file =
            attachment.attached_file && typeof attachment.attached_file === "object"
              ? taigaObject(attachment.attached_file, "attached_file")
              : {};
          const fileName = scalar(attachment.name ?? file.name);
          if (!fileName) {
            loss("attachment", attachmentKey, "Attachment name missing");
            continue;
          }
          const inlineData = typeof file.data === "string" ? file.data : undefined;
          const url = scalar(
            attachment.url ??
              attachment.download_url ??
              (typeof attachment.attached_file === "string" ? attachment.attached_file : undefined),
          );
          const authorKey = person(attachment.owner);
          const at = timestamp(attachment.created_date);
          result.attachments.push({
            sourceKey: attachmentKey,
            ticketKey: sourceKey,
            name: fileName,
            ...(inlineData !== undefined ? { inlineData } : {}),
            ...(url ? { url } : {}),
            ...(typeof attachment.size === "number" ? { size: attachment.size } : {}),
            ...(scalar(attachment.content_type) ? { contentType: scalar(attachment.content_type)! } : {}),
            ...(authorKey ? { authorKey } : {}),
            ...(at !== undefined ? { createdAt: at } : {}),
          });
          if (inlineData === undefined && !url)
            loss("attachment", attachmentKey, "Source attachment has metadata but no bytes or download URL");
        }
        function relation(targetRef: unknown, targetProject: string, kind: "parent" | "causes", reverse = false) {
          const number = Number(targetRef);
          if (!Number.isSafeInteger(number) || number < 1) return;
          const target = key("ticket", projectNames.get(targetProject) ?? targetProject, String(number));
          result.relations.push({
            sourceKey: key(sourceKey, kind, target),
            fromKey: reverse ? target : sourceKey,
            toKey: reverse ? sourceKey : target,
            kind,
          });
        }
        if (row.user_story != null)
          relation(
            typeof row.user_story === "object" ? taigaObject(row.user_story, "user_story").ref : row.user_story,
            name,
            "parent",
            true,
          );
        for (const value of list(row.related_user_stories, "related_user_stories")) {
          const related = taigaObject(value, "related story");
          relation(related.user_story, scalar(related.source_project_slug) ?? name, "parent");
        }
        if (row.generated_from_issue != null) relation(row.generated_from_issue, name, "causes", true);
        if (row.generated_from_task != null) relation(row.generated_from_task, name, "causes", true);
        for (const [relationField, values] of [
          ["relations", row.relations],
          ["links", row.links],
        ] as const) {
          for (const [i, value] of list(values, relationField).entries()) {
            const link = taigaObject(value, relationField);
            const linkKey = key(sourceKey, relationField, String(i));
            const kind = scalar(link.kind ?? link.type);
            const reference = Number(link.ref ?? link.target_ref ?? link.to_ref);
            const targetProject = scalar(link.project ?? link.target_project) ?? name;
            if (
              !kind ||
              !["parent", "blocks", "relates", "duplicates", "causes"].includes(kind) ||
              !Number.isSafeInteger(reference) ||
              reference < 1
            ) {
              loss("link", linkKey, "Source relationship requires explicit type, project and ref mapping");
              continue;
            }
            result.relations.push({
              sourceKey: linkKey,
              fromKey: sourceKey,
              toKey: key("ticket", projectNames.get(targetProject) ?? targetProject, String(reference)),
              kind: kind as "parent" | "blocks" | "relates" | "duplicates" | "causes",
            });
          }
        }
        const unmapped = [
          "custom_attributes_values",
          "role_points",
          "severity",
          "milestone",
          "swimlane",
          "blocked_note",
          "is_blocked",
          "external_reference",
          "type",
          "votes",
        ].filter((field) => {
          const value = row[field];
          return (
            value !== undefined &&
            value !== null &&
            value !== false &&
            value !== "" &&
            !(Array.isArray(value) && value.length === 0)
          );
        });
        if (unmapped.length) {
          ticket.history.push({
            sourceKey: key(sourceKey, "source-fields"),
            at: createdAt,
            field: "taiga.source",
            from: null,
            to: Object.fromEntries(unmapped.map((field) => [field, row[field]])),
          });
          loss(
            "ticket",
            sourceKey,
            `Source fields retained in history but require semantic mapping: ${unmapped.join(", ")}`,
          );
        }
        if (sourceType === "task" && /\b(bug|defect|error|fix)\b|баг|ошибк/iu.test(title))
          loss("ticket", sourceKey, "Possible bug-like task; PM review required, task type retained");
        result.tickets.push(ticket);
      }
    }
  }
  return result;
}

/** Pure source preview: unresolved projects/statuses remain decisions, never inferred writes. */
export function previewTaiga(projects: unknown[], options: TaigaOptions) {
  return projects.map((input) => {
    const raw = taigaObject(typeof input === "string" ? JSON.parse(input) : input, "project");
    const project =
      raw.project && typeof raw.project === "object" ? { ...taigaObject(raw.project, "project.project"), ...raw } : raw;
    const name = scalar(project.name) ?? "",
      slug = scalar(project.slug) ?? name;
    const mapping = options.projectMap?.[name] ?? options.projectMap?.[slug];
    return {
      name,
      slug,
      mapping: mapping ?? null,
      suggestion: suggestTaigaProject(name, options.profile),
      statuses: ["user_stories", "tasks", "issues", "epics"].flatMap((field) =>
        list(project[field], "project." + field).map((value) => {
          const row = taigaObject(value, "ticket"),
            source =
              typeof row.status === "object" && row.status
                ? scalar(taigaObject(row.status, "status").name)
                : scalar(row.status);
          const type = (
            { user_stories: "story", tasks: "task", issues: "bug", epics: "epic" } as Record<string, string>
          )[field]!;
          const target = source
            ? (options.statusByType?.[name]?.[type]?.[source] ??
              (options.statusMap?.[name] ?? options.statusMap?.[slug])?.[source])
            : undefined;
          return { type, source: source ?? null, target: target ?? null, requiresDecision: !target };
        }),
      ),
    };
  });
}
