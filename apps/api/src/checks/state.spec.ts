import { daysUntil, httpSucceeded } from './checkers';
import { isPublicAddress } from './network';
import { nextState } from './state';

describe('check policies', () => {
  it('requires three failures and two consecutive successes for recovery', () => {
    expect(nextState('FAILURE', 0, 0, false, 'PENDING').status).toBe(
      'DEGRADED',
    );
    expect(nextState('FAILURE', 2, 0, false, 'DEGRADED').status).toBe('DOWN');
    expect(nextState('SUCCESS', 3, 0, true, 'DOWN').status).toBe('RECOVERING');
    expect(nextState('SUCCESS', 0, 1, true, 'RECOVERING').status).toBe('UP');
    expect(nextState('UNKNOWN', 0, 1, true, 'RECOVERING')).toEqual({
      status: 'UNKNOWN',
      failures: 0,
      successes: 0,
    });
    expect(nextState('SUCCESS', 0, 0, true, 'UNKNOWN').status).toBe(
      'RECOVERING',
    );
  });

  it('applies HTTP status rules and calculates expiry', () => {
    expect(
      [200, 302, 403, 404, 429, 500].map((status) => httpSucceeded(status)),
    ).toEqual([true, true, false, false, false, false]);
    expect(httpSucceeded(403, [403])).toBe(true);
    expect(
      daysUntil('2026-11-20T00:00:00Z', Date.parse('2026-11-19T23:00:00Z')),
    ).toBe(1);
    expect(daysUntil('invalid')).toBeNull();
  });

  it.each([
    '127.0.0.1',
    '10.0.1.1',
    '169.254.169.254',
    '224.0.0.1',
    '::1',
    'fc00::1',
    'fe80::1',
    '::ffff:127.0.0.1',
    '2001:db8::1',
    '3fff::1',
  ])('blocks non-public address %s', (address) => {
    expect(isPublicAddress(address)).toBe(false);
  });

  it.each(['1.1.1.1', '2606:4700:4700::1111'])(
    'allows global address %s',
    (address) => {
      expect(isPublicAddress(address)).toBe(true);
    },
  );
});
