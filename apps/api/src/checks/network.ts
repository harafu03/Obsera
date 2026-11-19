import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { request as http, RequestOptions } from 'node:http';
import { request as https } from 'node:https';
import * as ipaddr from 'ipaddr.js';
import { normalizeDomain } from '../domains/normalize';

export function isPublicAddress(address: string) {
  if (!ipaddr.isValid(address)) return false;
  const ip = ipaddr.process(address);
  if (ip.range() !== 'unicast') return false;
  if (ip.kind() === 'ipv4')
    return !(ip as ipaddr.IPv4).match(ipaddr.IPv4.parse('198.18.0.0'), 15);
  // Restrict IPv6 to global unicast space and exclude special allocations.
  return (
    (ip as ipaddr.IPv6).match(ipaddr.IPv6.parse('2000::'), 3) &&
    !(ip as ipaddr.IPv6).match(ipaddr.IPv6.parse('2001::'), 23) &&
    !(ip as ipaddr.IPv6).match(ipaddr.IPv6.parse('3fff::'), 20)
  );
}

export async function resolvePublic(hostname: string, signal: AbortSignal) {
  if (signal.aborted) throw signal.reason;
  const records = await new Promise<Awaited<ReturnType<typeof lookupAll>>>(
    (resolve, reject) => {
      const abort = () => reject(signal.reason);
      signal.addEventListener('abort', abort, { once: true });
      void lookupAll(hostname)
        .then(resolve, reject)
        .finally(() => signal.removeEventListener('abort', abort));
    },
  );
  if (
    !records.length ||
    records.some(({ address }) => !isPublicAddress(address))
  ) {
    throw Object.assign(new Error('Non-public destination'), {
      code: 'BLOCKED_DESTINATION',
    });
  }
  return records[0];
}

const lookupAll = (hostname: string) =>
  lookup(hostname.endsWith('.') ? hostname : `${hostname}.`, { all: true });

export async function requestPublic(
  url: URL,
  signal: AbortSignal,
  options: { bodyLimit?: number } = {},
) {
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    url.port ||
    url.username ||
    url.password ||
    isIP(url.hostname.replace(/^\[|\]$/g, ''))
  ) {
    throw Object.assign(new Error('Invalid destination'), {
      code: 'BLOCKED_DESTINATION',
    });
  }
  try {
    normalizeDomain(url.origin);
  } catch {
    throw Object.assign(new Error('Invalid destination'), {
      code: 'BLOCKED_DESTINATION',
    });
  }
  const peer = await resolvePublic(url.hostname, signal);
  const request = url.protocol === 'https:' ? https : http;
  return new Promise<{
    status: number;
    headers: Record<string, string | string[]>;
    body: string;
  }>((resolve, reject) => {
    const requestOptions: RequestOptions & { autoSelectFamily: boolean } = {
      signal,
      agent: false,
      autoSelectFamily: false,
      maxHeaderSize: 16384,
      lookup: (_hostname, _options, callback) =>
        callback(null, peer.address, peer.family),
    };
    const req = request(url, requestOptions, (res) => {
      const headers = res.headers;
      const status = res.statusCode;
      if (!options.bodyLimit) {
        resolve({ status, headers, body: '' });
        res.destroy();
        return;
      }
      const chunks: Buffer[] = [];
      let size = 0;
      res.on('error', reject);
      res.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > options.bodyLimit) {
          res.destroy(new Error('Response too large'));
          return;
        }
        chunks.push(chunk);
      });
      res.on('end', () =>
        resolve({
          status,
          headers,
          body: Buffer.concat(chunks).toString('utf8'),
        }),
      );
    });
    req.on('error', reject);
    req.end();
  });
}
