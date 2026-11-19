import { Injectable } from '@nestjs/common';
import { Resolver } from 'node:dns/promises';
import { connect } from 'node:tls';
import { requestPublic, resolvePublic } from './network';

export type Outcome = 'SUCCESS' | 'FAILURE' | 'UNKNOWN';
export type MonitorType = 'HTTP' | 'SSL' | 'DNS' | 'DOMAIN_EXPIRY';
export interface Check {
  outcome: Outcome;
  duration: number;
  details: Record<string, unknown>;
}
export interface Target {
  hostname: string;
  scheme: 'http' | 'https';
  type: MonitorType;
  timeout_ms: number;
  settings?: { allowedStatuses?: number[] };
}

const retainedHeaders = [
  'content-type',
  'strict-transport-security',
  'content-security-policy',
  'x-frame-options',
  'x-content-type-options',
  'referrer-policy',
  'permissions-policy',
];

export function httpSucceeded(status: number, allowed?: number[]) {
  return allowed?.length
    ? allowed.includes(status)
    : status >= 200 && status <= 399;
}

export function daysUntil(value: string, now = Date.now()) {
  const time = Date.parse(value);
  return Number.isFinite(time) ? Math.ceil((time - now) / 86400000) : null;
}

@Injectable()
export class Checkers {
  async run(target: Target): Promise<Check> {
    const start = performance.now();
    const signal = AbortSignal.timeout(target.timeout_ms);
    let result: Omit<Check, 'duration'>;
    try {
      if (target.type === 'HTTP') result = await this.http(target, signal);
      else if (target.type === 'SSL')
        result = await this.ssl(target.hostname, signal);
      else if (target.type === 'DNS')
        result = await this.dns(target.hostname, signal);
      else result = await this.rdap(target.hostname, signal);
    } catch (error) {
      const code = signal.aborted
        ? 'TIMEOUT'
        : String((error as NodeJS.ErrnoException)?.code ?? 'CHECK_ERROR').slice(
            0,
            100,
          );
      result = {
        outcome:
          target.type === 'DOMAIN_EXPIRY' ||
          code === 'BLOCKED_DESTINATION' ||
          code === 'CHECK_ERROR'
            ? 'UNKNOWN'
            : 'FAILURE',
        details: { code },
      };
    }
    return { ...result, duration: Math.round(performance.now() - start) };
  }

  private async http(
    target: Target,
    signal: AbortSignal,
  ): Promise<Omit<Check, 'duration'>> {
    let url = new URL(`${target.scheme}://${target.hostname}/`);
    for (let redirects = 0; redirects <= 5; redirects++) {
      const { status, headers } = await requestPublic(url, signal);
      if (
        typeof headers.location === 'string' &&
        [301, 302, 303, 307, 308].includes(status)
      ) {
        if (redirects === 5)
          return {
            outcome: 'FAILURE',
            details: { code: 'REDIRECT_LIMIT', status },
          };
        url = new URL(headers.location, url);
        continue;
      }
      const safeHeaders = Object.fromEntries(
        retainedHeaders
          .filter((name) => headers[name])
          .map((name) => [name, headers[name]]),
      );
      return {
        outcome: httpSucceeded(status, target.settings?.allowedStatuses)
          ? 'SUCCESS'
          : 'FAILURE',
        details: {
          status,
          redirects,
          finalUrl: url.origin + url.pathname,
          headers: safeHeaders,
        },
      };
    }
    throw new Error('Redirect limit');
  }

  private async ssl(
    hostname: string,
    signal: AbortSignal,
  ): Promise<Omit<Check, 'duration'>> {
    const peer = await resolvePublic(hostname, signal);
    return new Promise((resolve, reject) => {
      const socket = connect({
        host: peer.address,
        port: 443,
        servername: hostname,
        rejectUnauthorized: false,
      });
      const abort = () => socket.destroy(signal.reason);
      signal.addEventListener('abort', abort, { once: true });
      socket.once('close', () => signal.removeEventListener('abort', abort));
      socket.once('error', reject);
      if (signal.aborted) abort();
      socket.once('secureConnect', () => {
        const cert = socket.getPeerCertificate();
        const expiresAt = Number.isFinite(Date.parse(cert.valid_to))
          ? new Date(cert.valid_to).toISOString()
          : null;
        const authorized = socket.authorized && !!expiresAt;
        resolve({
          outcome: authorized ? 'SUCCESS' : 'FAILURE',
          details: {
            expiresAt,
            remainingDays: expiresAt ? daysUntil(expiresAt) : null,
            authorized,
            issuer: cert.issuer,
            subject: cert.subject,
            subjectAltName: cert.subjectaltname,
            code: socket.authorizationError || undefined,
          },
        });
        socket.destroy();
      });
    });
  }

  private async dns(
    hostname: string,
    signal: AbortSignal,
  ): Promise<Omit<Check, 'duration'>> {
    const resolver = new Resolver({ timeout: 2500, tries: 1 });
    if (signal.aborted) throw signal.reason;
    const abort = () => resolver.cancel();
    signal.addEventListener('abort', abort, { once: true });
    try {
      const types = ['A', 'AAAA', 'CNAME', 'MX', 'NS', 'TXT'];
      const answers = await Promise.all(
        types.map(async (type) => {
          try {
            const records = await resolver.resolve(`${hostname}.`, type);
            const values = (Array.isArray(records) ? records : []).map(
              (record) => {
                if (type === 'TXT')
                  return Array.isArray(record)
                    ? record.join('')
                    : String(record);
                if (
                  type === 'MX' &&
                  typeof record === 'object' &&
                  'exchange' in record
                ) {
                  return `${record.priority} ${record.exchange.toLowerCase().replace(/\.$/, '')}`;
                }
                return String(record).toLowerCase().replace(/\.$/, '');
              },
            );
            return [type, [...new Set(values)].sort()] as const;
          } catch (error) {
            if (
              ['ENODATA', 'ENOTFOUND'].includes(
                (error as NodeJS.ErrnoException)?.code,
              )
            )
              return [type, []] as const;
            throw error;
          }
        }),
      );
      const records = Object.fromEntries<readonly string[]>(answers);
      const found = Object.values(records).some((values) => values.length);
      return {
        outcome: found ? 'SUCCESS' : 'FAILURE',
        details: { records, code: found ? undefined : 'NO_RECORDS' },
      };
    } finally {
      signal.removeEventListener('abort', abort);
      resolver.cancel();
    }
  }

  private async rdap(
    hostname: string,
    signal: AbortSignal,
  ): Promise<Omit<Check, 'duration'>> {
    const response = await requestPublic(
      new URL('https://data.iana.org/rdap/dns.json'),
      signal,
      { bodyLimit: 262144 },
    );
    if (response.status !== 200)
      return {
        outcome: 'UNKNOWN',
        details: { code: 'RDAP_BOOTSTRAP_UNAVAILABLE' },
      };
    const bootstrap = JSON.parse(response.body) as {
      services: [string[], string[]][];
    };
    const labels = hostname.split('.');
    const endpoint = bootstrap.services
      .find(([suffixes]) => suffixes.includes(labels.at(-1)))?.[1]
      .find((value) => value.startsWith('https://'));
    if (!endpoint)
      return { outcome: 'UNKNOWN', details: { code: 'RDAP_UNSUPPORTED' } };
    for (let index = 0; index < labels.length - 1 && index < 5; index++) {
      const name = labels.slice(index).join('.');
      let url = new URL(`domain/${encodeURIComponent(name)}`, endpoint);
      for (let redirects = 0; redirects <= 3; redirects++) {
        const answer = await requestPublic(url, signal, { bodyLimit: 262144 });
        if (
          [301, 302, 303, 307, 308].includes(answer.status) &&
          typeof answer.headers.location === 'string'
        ) {
          url = new URL(answer.headers.location, url);
          if (url.protocol !== 'https:')
            return {
              outcome: 'UNKNOWN',
              details: { code: 'RDAP_INSECURE_REDIRECT' },
            };
          continue;
        }
        if (answer.status === 404) break;
        if (answer.status !== 200)
          return { outcome: 'UNKNOWN', details: { code: 'RDAP_UNAVAILABLE' } };
        const data = JSON.parse(answer.body);
        const events: { eventAction: string; eventDate: string }[] =
          Array.isArray(data.events) ? data.events : [];
        const expiresAt = events.find(
          (event) => event.eventAction === 'expiration',
        )?.eventDate;
        const registeredAt = events.find(
          (event) => event.eventAction === 'registration',
        )?.eventDate;
        const registrar = data.entities?.find((entity) =>
          entity.roles?.includes('registrar'),
        );
        return {
          outcome:
            expiresAt && daysUntil(expiresAt) !== null ? 'SUCCESS' : 'UNKNOWN',
          details: {
            name,
            expiresAt,
            registeredAt,
            status: data.status,
            registrar:
              registrar?.vcardArray?.[1]?.find(
                (field) => field[0] === 'fn',
              )?.[3] ?? registrar?.handle,
            remainingDays: expiresAt ? daysUntil(expiresAt) : null,
          },
        };
      }
    }
    return { outcome: 'UNKNOWN', details: { code: 'RDAP_NOT_FOUND' } };
  }
}
