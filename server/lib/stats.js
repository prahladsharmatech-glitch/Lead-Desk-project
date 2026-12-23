const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

// Returns UTC Date boundaries for the current calendar day in Asia/Kolkata (IST),
// independent of the server's local timezone.
export function istDayBounds(now = new Date()) {
  const ymd = new Date(now.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);
  const start = new Date(`${ymd}T00:00:00.000+05:30`);
  const end = new Date(`${ymd}T23:59:59.999+05:30`);
  return { ymd, start, end };
}

export function countLeadsToday(db, now = new Date()) {
  const { start, end } = istDayBounds(now);
  const { count } = db
    .prepare('SELECT COUNT(*) AS count FROM leads WHERE created_at >= ? AND created_at <= ?')
    .get(start.toISOString(), end.toISOString());
  return count;
}
