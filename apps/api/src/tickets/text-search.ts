/** Product queries use literal substring matching. Escape LIKE wildcards in bound values. */
function substring(term: string) {
  return "%" + term.replace(/[!%_]/g, "!$&") + "%";
}
const body =
  "yourtask_search_text(t.key || ' ' || t.title || ' ' || t.description || ' ' || coalesce(t.legacy_number,''))";
export function matchingTicketBody(term: string) {
  return { sql: body + " LIKE yourtask_search_text(?) ESCAPE '!'", params: [substring(term)] };
}
export function matchingCommentTicketIds(term: string) {
  return {
    sql: "SELECT ticket_id FROM ticket_comments WHERE deleted_at IS NULL AND yourtask_search_text(body) LIKE yourtask_search_text(?) ESCAPE '!'",
    params: [substring(term)],
  };
}
export function matchingTicketIds(postgres: boolean, term: string) {
  // The caller uses IN. Duplicate hits from comments or aliases do not
  // duplicate a ticket, and need no extra sort or hash before the semi-join.
  const phrase = '"' + term.replaceAll('"', '""') + '"';
  if (!postgres)
    return {
      sql: "SELECT id FROM tickets WHERE rowid IN (SELECT rowid FROM ticket_text WHERE ticket_text MATCH ?) UNION ALL SELECT ticket_id FROM comment_text WHERE comment_text MATCH ?",
      params: [phrase, phrase],
    };
  const match = " LIKE yourtask_search_text(?) ESCAPE '!'";
  return {
    sql:
      "SELECT t.id FROM tickets t WHERE " +
      body +
      match +
      " UNION ALL SELECT ticket_id FROM ticket_comments WHERE deleted_at IS NULL AND yourtask_search_text(body)" +
      match,
    params: [substring(term), substring(term)],
  };
}
export function parentTextCandidates(
  postgres: boolean,
  terms: string[],
  visible: string,
  space: string,
  limit: number,
) {
  const scope = "t.space_id = ? AND t.deleted_at IS NULL AND t.archived_at IS NULL AND " + visible;
  if (!postgres)
    return {
      sql:
        "SELECT t.* FROM ticket_text f JOIN tickets t ON t.rowid=f.rowid WHERE ticket_text MATCH ? AND " +
        scope +
        " ORDER BY f.rank LIMIT ?",
      params: [terms.map((term) => '"' + term + '"').join(" OR "), space, limit],
    };
  // Short titles benefit from one indexable trigram lookup per term. Each
  // branch contributes at most one vote per ticket, even for repeated words.
  const patterns = terms.map(substring);
  if (terms.length <= 3) {
    const matches = `SELECT t.id, t.number FROM tickets t WHERE ${scope} AND ${body} LIKE yourtask_search_text(?) ESCAPE '!'`;
    return {
      sql: `WITH hits AS (${terms.map(() => matches).join(" UNION ALL ")}),
        ranked AS (SELECT id, number, count(*) AS score FROM hits
          GROUP BY id, number ORDER BY score DESC, number LIMIT ?)
        SELECT t.* FROM ranked r JOIN tickets t ON t.id=r.id ORDER BY r.score DESC,r.number`,
      params: [...patterns.flatMap((pattern) => [space, pattern]), limit],
    };
  }
  // Many common terms can repeatedly match the entire space. Normalize each
  // row once (OFFSET 0 prevents inlining) and retain only the top scores.
  const tests = terms.map(() => "(n.body LIKE yourtask_search_text(?) ESCAPE '!')::integer");
  return {
    sql: `WITH ranked AS MATERIALIZED (
        SELECT t.id, t.number, ${tests.join(" + ")} AS score FROM tickets t
        CROSS JOIN LATERAL (SELECT ${body} AS body OFFSET 0) n
        WHERE ${scope} ORDER BY score DESC, t.number LIMIT ?
      )
      SELECT t.* FROM ranked r JOIN tickets t ON t.id=r.id
      WHERE r.score > 0 ORDER BY r.score DESC,r.number`,
    params: [...patterns, space, limit],
  };
}
