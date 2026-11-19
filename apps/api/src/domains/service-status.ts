// The unique (domain_id,type) key gives each domain one canonical HTTP monitor.
export const httpMonitorJoin =
  "LEFT JOIN monitors m ON m.domain_id=d.id AND m.type='HTTP'";
export const serviceStatus =
  "CASE WHEN m.enabled=0 THEN 'PAUSED' ELSE COALESCE(m.status,'UNKNOWN') END";

export function certificateDays(value?: string | null, now = Date.now()) {
  const expires = Date.parse(value ?? '');
  return Number.isFinite(expires)
    ? Math.ceil((expires - now) / 86400000)
    : null;
}
