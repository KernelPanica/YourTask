/** Product queries use literal substring matching. Escape LIKE wildcards in bound values. */
function substring(term: string) {
  return "%" + term.replace(/[!%_]/g, "!$&") + "%";
}
const body =
  "yourtask_search_text(t.key || ' ' || t.title || ' ' || t.description || ' ' || coalesce(t.legacy_number,''))";
export function matchingTicketIds(postgres: boolean, term: string) {
  const phrase = '"' + term.replaceAll('"', '""') + '"';
  if (!postgres)
    return {
      sql: "SELECT id FROM tickets WHERE rowid IN (SELECT rowid FROM ticket_text WHERE ticket_text MATCH ?) UNION SELECT ticket_id FROM comment_text WHERE comment_text MATCH ?",
      params: [phrase, phrase],
    };
  const match = " LIKE yourtask_search_text(?) ESCAPE '!'";
  return {
    sql:
      "SELECT t.id FROM tickets t WHERE " +
      body +
      match +
      " UNION SELECT ticket_id FROM ticket_comments WHERE deleted_at IS NULL AND yourtask_search_text(body)" +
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
  // Rank matching sources before the existing bounded access/parent scoring pass.
  const tests = terms.map(() => body + " LIKE yourtask_search_text(?) ESCAPE '!'");
  const patterns = terms.map(substring);
  return {
    sql:
      "SELECT t.* FROM tickets t WHERE (" +
      tests.join(" OR ") +
      ") AND " +
      scope +
      " ORDER BY (" +
      tests.map((test) => "(" + test + ")::integer").join("+") +
      ") DESC,t.number LIMIT ?",
    params: [...patterns, space, ...patterns, limit],
  };
}
