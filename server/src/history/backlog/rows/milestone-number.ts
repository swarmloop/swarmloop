/** The number a backlog's next milestone takes: one above the highest number it gave, or above the highest milestone it holds when that is more. */
export const NEXT_MILESTONE_NUMBER = `GREATEST(last_milestone_number,
  (SELECT COALESCE(MAX(number), 0) FROM backlog_milestones WHERE backlog_id = :id)) + 1`;
