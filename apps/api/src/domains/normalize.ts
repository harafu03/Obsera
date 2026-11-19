import { BadRequestException } from '@nestjs/common';
import { isIP } from 'node:net';

export function normalizeDomain(input: string): {
  hostname: string;
  scheme: 'http' | 'https';
} {
  const value = input.trim();
  try {
    if (
      !value ||
      /[\\\s\u0000-\u001f\u007f]/u.test(value) ||
      value.startsWith('//')
    )
      throw new Error();
    const url = new URL(
      /^[\w+.-]+:\/\//.test(value) ? value : `https://${value}`,
    );
    if (
      !['https:', 'http:'].includes(url.protocol) ||
      url.port ||
      url.username ||
      url.password
    )
      throw new Error();
    const hostname = url.hostname.replace(/\.$/, '');
    const labels = hostname.split('.');
    const suffix = labels.at(-1);
    if (
      hostname.length > 253 ||
      isIP(hostname) ||
      labels.length < 2 ||
      !suffix ||
      !/^[a-z]/.test(suffix) ||
      /^(localhost|local|internal|lan|home|test|invalid|example|onion|arpa)$/.test(
        suffix,
      ) ||
      labels.some(
        (label) => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label),
      )
    )
      throw new Error();
    return { hostname, scheme: url.protocol === 'http:' ? 'http' : 'https' };
  } catch {
    throw new BadRequestException({
      code: 'INVALID_DOMAIN',
      message: '공개 도메인 또는 HTTP(S) URL을 입력하세요.',
    });
  }
}
