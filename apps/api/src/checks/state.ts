import type { Outcome } from './checkers';

export function nextState(
  outcome: Outcome,
  failures: number,
  successes: number,
  incidentOpen: boolean,
  status: string,
) {
  if (outcome === 'UNKNOWN')
    return { status: 'UNKNOWN', failures: 0, successes: 0 };
  if (outcome === 'FAILURE') {
    failures++;
    return {
      status: incidentOpen || failures >= 3 ? 'DOWN' : 'DEGRADED',
      failures,
      successes: 0,
    };
  }
  successes = status === 'RECOVERING' ? successes + 1 : 1;
  return {
    status: incidentOpen && successes < 2 ? 'RECOVERING' : 'UP',
    failures: 0,
    successes,
  };
}
