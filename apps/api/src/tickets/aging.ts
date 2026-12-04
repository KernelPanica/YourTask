/** Shared by board indicators and TQL; the ticket owns its thresholds even on cross-space boards.
 * A null threshold disables that status class. Equality at the day boundary counts as aged.
 */
export const AGED_SQL = `EXISTS (
  SELECT 1 FROM spaces aging_space JOIN scheme_statuses aging_status ON aging_status.id = t.status_id
  WHERE aging_space.id = t.space_id AND t.status_changed_at <= ? -
    (CASE WHEN aging_status.waiting = 1 THEN aging_space.waiting_aging_days ELSE aging_space.aging_days END) * 86400000
)`;
