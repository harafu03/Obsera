import { normalizeDomain } from './normalize';

describe('normalizeDomain', () => {
  it('normalizes IDNs, case, default ports and paths', () => {
    expect(normalizeDomain('HTTPS://Bücher.Example.com.:443/path?q=1')).toEqual(
      {
        hostname: 'xn--bcher-kva.example.com',
        scheme: 'https',
      },
    );
    expect(normalizeDomain('http://www.Example.com:80')).toEqual({
      hostname: 'www.example.com',
      scheme: 'http',
    });
  });

  it.each([
    'localhost',
    'http://127.1',
    'http://[::1]',
    'example.local',
    'https://example.com:8443',
    'ftp://example.com',
    'https://user@example.com',
    '//example.com',
  ])('rejects %s', (value) => {
    expect(() => normalizeDomain(value)).toThrow();
  });
});
