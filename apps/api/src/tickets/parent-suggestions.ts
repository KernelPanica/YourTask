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
import { AppError } from "../errors.js";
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
    suggest(viewer: UserRow, input: ParentSuggestionInput): ParentSuggestion[] {
      const started = performance.now();
      const expired = () => performance.now() - started >= PARENT_SUGGESTIONS_DEADLINE_MS;
      const ctx = tickets.access.context(viewer);
      tickets.requireCreate(viewer, input.spaceId, ctx);
      tickets.creationType(viewer, input.typeId, input.spaceId);
      const template = input.templateId ? tickets.creationTemplate(viewer, input.templateId, input.typeId) : null;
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
        const match = terms.map((term) => `"${term}"`).join(" OR ");
        for (const row of db
          .prepare(
            `SELECT t.* FROM ticket_text f JOIN tickets t ON t.rowid = f.rowid
           WHERE ticket_text MATCH ? AND t.space_id = ? AND t.deleted_at IS NULL
             AND t.archived_at IS NULL AND ${visibleSql(viewer, "t.is_test")}
           ORDER BY f.rank LIMIT ?`,
          )
          .all(match, input.spaceId, SOURCE_LIMIT) as TicketRow[]) {
          rows.set(row.id, row);
          direct.add(row.id);
        }
      }
      if (expired()) return [];
      const sourceAccess = tickets.access.evaluateMany(viewer, [...rows.keys()], ctx);
      // Restricted sources must never contribute evidence, even if their parent is public.
      for (const id of direct) {
        const acc = sourceAccess.get(id);
        if (acc?.level !== "full") {
          direct.delete(id);
          continue;
        }
        const row = rows.get(id)!;
        const masked = tickets.access.maskedFields(acc.profiles);
        const text = normalize(`${row.title} ${masked.has("description") ? "" : row.description}`);
        if (!terms.some((term) => text.includes(term))) direct.delete(id);
      }
      const similar = [...direct];
      const viaChildren = new Set<string>();
      if (similar.length && !expired()) {
        for (const row of db
          .prepare(
            `SELECT DISTINCT p.* FROM ticket_parents edge JOIN tickets p ON p.id = edge.parent_id
           WHERE edge.child_id IN (${placeholders(similar)}) AND p.deleted_at IS NULL AND p.archived_at IS NULL
             AND ${visibleSql(viewer, "p.is_test")} ORDER BY p.number LIMIT ?`,
          )
          .all(...similar, CANDIDATE_LIMIT) as TicketRow[]) {
          if (rows.size >= CANDIDATE_LIMIT && !rows.has(row.id)) continue;
          rows.set(row.id, row);
          viaChildren.add(row.id);
        }
      }
      if (expired()) return [];
      const accesses = tickets.access.evaluateMany(viewer, [...rows.keys()], ctx);
      const results: { item: ParentSuggestion; score: number; number: number }[] = [];
      for (const row of rows.values()) {
        if (expired()) return [];
        if (!direct.has(row.id) && !viaChildren.has(row.id)) continue;
        const acc = accesses.get(row.id);
        if (acc?.level !== "full") continue;
        try {
          tickets.checkLink(row, {
            id: "parent-suggestion-draft",
            key: "",
            type_id: input.typeId,
            space_id: input.spaceId,
          });
        } catch (error) {
          if (error instanceof AppError && error.status === 422) continue;
          throw error;
        }
        const masked = tickets.access.maskedFields(acc.profiles);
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
      return results
        .sort((a, b) => b.score - a.score || a.number - b.number)
        .slice(0, 3)
        .map(({ item }) => item);
    },
  };
}
