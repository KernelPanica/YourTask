import { isPostgresDatabase } from "../db/capabilities.js";
import { parentTextCandidates } from "./text-search.js";
import { performance } from "node:perf_hooks";
import {
  PARENT_SUGGESTIONS_DEADLINE_MS,
  type ParentSuggestion,
  type ParentSuggestionInput,
  type ParentSuggestionReason,
} from "@yourtask/contracts";
import type { Database } from "../db/index.js";
import type { UserRow } from "../auth/sessions.js";
import { visibleSql } from "../directory/common.js";
import { canBeParent } from "../ticket-types/types.js";
import { json, placeholders } from "../ticket-types/common.js";
import { isAbsenceType } from "./absence.js";
import type { TicketRow, TicketService } from "./service.js";

// Cap returned rows, access evaluations, query count and input complexity independently.
const SOURCE_LIMIT = 64;
const CANDIDATE_LIMIT = 128;
const TERM_LIMIT = 8;
const normalize = (value: string) => value.toLocaleLowerCase("ru").replace(/ё/g, "е");

export function parentSuggestionService(db: Database, tickets: TicketService) {
  return {
    async suggest(
      viewer: UserRow,
      input: ParentSuggestionInput,
      matches?: { key: string; title: string }[],
    ): Promise<ParentSuggestion[]> {
      const started = performance.now();
      const expired = () => performance.now() - started >= PARENT_SUGGESTIONS_DEADLINE_MS;
      const ctx = await tickets.access.context(viewer);
      await tickets.requireCreate(viewer, input.spaceId, ctx);
      await tickets.creationType(viewer, input.typeId, input.spaceId);
      const template = input.templateId ? await tickets.creationTemplate(viewer, input.templateId, input.typeId) : null;
      if (isAbsenceType(input.typeId)) return [];
      const description = input.description ?? template?.description ?? "";
      const team = input.teamId ?? (typeof template?.values.team === "string" ? template.values.team : undefined);
      const streams = input.streamIds ?? (Array.isArray(template?.values.stream) ? template.values.stream : []);
      const terms = [
        ...new Set(normalize(`${input.title} ${description.slice(0, 2000)}`).match(/[\p{L}\p{N}]{3,32}/gu) ?? []),
      ].slice(0, TERM_LIMIT);
      const rows = new Map<string, TicketRow>();
      const direct = new Set<string>();
      if (terms.length) {
        const query = parentTextCandidates(
          isPostgresDatabase(db),
          terms,
          visibleSql(viewer, "t.is_test"),
          input.spaceId,
          SOURCE_LIMIT,
        );
        for (const row of (await db.prepare(query.sql).all(...query.params)) as TicketRow[]) {
          rows.set(row.id, row);
          direct.add(row.id);
        }
      }
      if (expired()) return [];
      // Field masks depend only on the effective profile set, not the card.
      const masks = new Map<string, Promise<Set<string>>>();
      const maskedFields = (profiles: Set<string>) => {
        const key = JSON.stringify([...profiles].sort());
        let pending = masks.get(key);
        if (!pending) {
          pending = tickets.access.maskedFields(profiles);
          masks.set(key, pending);
        }
        return pending;
      };
      const sourceAccess = await tickets.access.evaluateMany(viewer, [...rows.keys()], ctx);
      // Restricted sources must never contribute evidence, even if their parent is public.
      for (const id of direct) {
        const acc = sourceAccess.get(id);
        if (acc?.level !== "full") {
          direct.delete(id);
          continue;
        }
        const row = rows.get(id)!;
        const masked = await maskedFields(acc.profiles);
        const text = normalize(`${row.title} ${masked.has("description") ? "" : row.description}`);
        if (!terms.some((term) => text.includes(term))) direct.delete(id);
      }
      // Reuse the bounded candidate set and the same ACL pass. Only title overlap counts.
      let similarTitles: { key: string; title: string }[] = [];
      if (matches) {
        const words = (s: string) => new Set(normalize(s).match(/[\p{L}\p{N}]{3,32}/gu) ?? []);
        const wanted = words(input.title);
        const ranked = [...direct]
          .map((id) => {
            const { key, title } = rows.get(id)!;
            const tokens = words(title);
            const overlap = [...wanted].filter((word) => tokens.has(word)).length;
            const score = overlap ? (2 * overlap) / (wanted.size + tokens.size) : 0;
            return { key, title, score };
          })
          .filter((item) => item.score >= 0.5)
          .sort((a, b) => b.score - a.score || a.key.localeCompare(b.key));
        similarTitles = ranked.slice(0, 5).map(({ key, title }) => ({ key, title }));
      }
      const similar = [...direct];
      const viaChildren = new Set<string>();
      if (similar.length && !expired()) {
        for (const row of (await db
          .prepare(
            `SELECT DISTINCT p.* FROM ticket_parents edge JOIN tickets p ON p.id = edge.parent_id
           WHERE edge.child_id IN (${placeholders(similar)}) AND p.deleted_at IS NULL AND p.archived_at IS NULL
             AND ${visibleSql(viewer, "p.is_test")} ORDER BY p.number LIMIT ?`,
          )
          .all(...similar, CANDIDATE_LIMIT)) as TicketRow[]) {
          if (rows.size >= CANDIDATE_LIMIT && !rows.has(row.id)) continue;
          rows.set(row.id, row);
          viaChildren.add(row.id);
        }
      }
      if (expired()) return [];
      const accesses = new Map(sourceAccess);
      const parentIds = [...rows.keys()].filter((id) => !accesses.has(id));
      if (parentIds.length) {
        for (const [id, access] of await tickets.access.evaluateMany(viewer, parentIds, ctx)) accesses.set(id, access);
      }
      // An unsaved draft cannot already be an ancestor of a candidate. Share
      // checkLink's subordination predicate, loading the draft's rules once.
      const space = (await db
        .prepare("SELECT enforce_subordination AS e FROM spaces WHERE id = ?")
        .get(input.spaceId)) as { e: number };
      const allowed = (
        (await db
          .prepare("SELECT parent_type_id AS id FROM ticket_type_parents WHERE type_id = ?")
          .all(input.typeId)) as { id: string }[]
      ).map((row) => row.id);
      const results: { item: ParentSuggestion; score: number; number: number }[] = [];
      for (const row of rows.values()) {
        if (expired()) return [];
        if (!direct.has(row.id) && !viaChildren.has(row.id)) continue;
        const acc = accesses.get(row.id);
        if (acc?.level !== "full") continue;
        if (isAbsenceType(row.type_id) || !canBeParent(space.e === 1, allowed, row.type_id)) continue;
        const masked = await maskedFields(acc.profiles);
        const values = json<Record<string, unknown>>(row.field_values, {});
        const reasons: ParentSuggestionReason[] = [];
        let score = 0;
        if (direct.has(row.id)) {
          reasons.push("textual_match");
          const text = normalize(`${row.title} ${masked.has("description") ? "" : row.description}`);
          score += terms.reduce((sum, term) => sum + (text.includes(term) ? 2 : 0), 0);
        }
        if (viaChildren.has(row.id)) {
          reasons.push("similar_children");
          score += 5;
        }
        if (team && !masked.has("team") && values.team === team) {
          reasons.push("same_team");
          score += 2;
        }
        const rowStreams = values.stream;
        if (!masked.has("stream") && Array.isArray(rowStreams) && streams.some((id) => rowStreams.includes(id))) {
          reasons.push("same_stream");
          score += 2;
        }
        if (reasons.length)
          results.push({ item: { key: row.key, title: row.title, reasons }, score, number: row.number });
      }
      if (expired()) return [];
      matches?.push(...similarTitles);
      return results
        .sort((a, b) => b.score - a.score || a.number - b.number)
        .slice(0, 3)
        .map(({ item }) => item);
    },
  };
}
