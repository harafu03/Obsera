import { certificateDays } from '../domains/service-status';
import { buildTimeline } from './timeline';

describe('dashboard history', () => {
  it('keeps gaps unknown, preserves a pause, and links a recorded incident', () => {
    const state = (
      time: number,
      to: string,
      incident_id: string | null = null,
    ) => ({
      created_at: new Date(time),
      details: { to },
      incident_id,
    });
    const timeline = buildTimeline(
      0,
      100,
      20,
      [10, 35, 75].map((time) => ({ checked_at: new Date(time) })),
      [
        state(10, 'UP'),
        state(35, 'DOWN', '42'),
        state(60, 'PAUSED'),
        state(75, 'UNKNOWN'),
      ],
    );
    expect(
      timeline.map(({ start, end, status, incidentId }) => [
        Date.parse(start),
        Date.parse(end),
        status,
        incidentId,
      ]),
    ).toEqual([
      [0, 10, 'NO_DATA', null],
      [10, 30, 'UP', null],
      [30, 35, 'NO_DATA', null],
      [35, 55, 'DOWN', '42'],
      [55, 60, 'NO_DATA', null],
      [60, 75, 'PAUSED', null],
      [75, 95, 'UNKNOWN', null],
      [95, 100, 'NO_DATA', null],
    ]);
    expect(buildTimeline(0, 100, 20, [], [])).toMatchObject([
      { status: 'NO_DATA' },
    ]);
  });

  it('uses the known state with recent checks after old transition events expire', () => {
    const timeline = buildTimeline(
      0,
      40,
      10,
      [{ checked_at: new Date(15) }],
      [],
      'UP',
    );
    expect(timeline.map(({ status }) => status)).toEqual([
      'NO_DATA',
      'UP',
      'NO_DATA',
    ]);
    expect(buildTimeline(0, 40, 10, [], [], 'PENDING')).toMatchObject([
      { status: 'NO_DATA' },
    ]);
    expect(buildTimeline(0, 40, 10, [], [], 'PAUSED')).toMatchObject([
      { status: 'PAUSED' },
    ]);
  });

  it('calculates remaining days from the certificate date at read time', () => {
    expect(
      certificateDays(
        '2026-11-20T01:00:00Z',
        Date.parse('2026-11-19T00:00:00Z'),
      ),
    ).toBe(2);
    expect(
      certificateDays(
        '2026-11-20T01:00:00Z',
        Date.parse('2026-11-21T02:00:00Z'),
      ),
    ).toBe(-1);
    expect(certificateDays(null)).toBeNull();
  });
});
