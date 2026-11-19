interface Transition {
  created_at: Date;
  details: { to: string };
  incident_id: string | null;
  cause?: string | null;
}

export interface Segment {
  start: string;
  end: string;
  status: string;
  incidentId: string | null;
  incidentCause: string | null;
}

export function buildTimeline(
  start: number,
  end: number,
  gapMs: number,
  samples: { checked_at: Date }[],
  transitions: Transition[],
  initialStatus?: string,
): Segment[] {
  const boundaries = new Set([start, end]);
  const add = (time: number) => {
    if (time > start && time < end) boundaries.add(time);
  };
  for (const sample of samples) {
    add(+sample.checked_at);
    add(+sample.checked_at + gapMs);
  }
  for (const transition of transitions) add(+transition.created_at);
  const times = [...boundaries].sort((first, second) => first - second);
  const segments: Segment[] = [];
  let checkIndex = 0;
  let eventIndex = 0;
  let lastCheck = -Infinity;
  let transition: Transition | undefined;
  for (const [index, time] of times.slice(0, -1).entries()) {
    while (
      checkIndex < samples.length &&
      +samples[checkIndex].checked_at <= time
    ) {
      lastCheck = +samples[checkIndex++].checked_at;
    }
    while (
      eventIndex < transitions.length &&
      +transitions[eventIndex].created_at <= time
    ) {
      transition = transitions[eventIndex++];
    }
    const explicit = transition?.details.to ?? initialStatus;
    const status =
      explicit === 'PAUSED' ||
      (explicit === 'PENDING' && !!transition) ||
      time - lastCheck < gapMs
        ? (explicit ?? 'NO_DATA')
        : 'NO_DATA';
    const incidentId =
      status === 'DOWN' || status === 'RECOVERING'
        ? (transition?.incident_id ?? null)
        : null;
    const next = new Date(times[index + 1]).toISOString();
    const previous = segments.at(-1);
    if (previous?.status === status && previous.incidentId === incidentId) {
      previous.end = next;
    } else {
      segments.push({
        start: new Date(time).toISOString(),
        end: next,
        status,
        incidentId,
        incidentCause: incidentId ? (transition?.cause ?? null) : null,
      });
    }
  }
  return segments;
}
