import type { RequestInput } from './types.js';

const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'HEAD'];

function shellSplit(input: string): string[] | null {
  const source = String(input).replace(/\\\r?\n/g, ' ');
  const out: string[] = [];
  let token = '';
  let quote: string | null = null;
  let escaped = false;

  for (let i = 0; i < source.length; i++) {
    const ch = source[i];
    if (escaped) {
      token += ch;
      escaped = false;
      continue;
    }
    if (ch === '\\' && quote !== "'") {
      escaped = true;
      continue;
    }
    if (quote) {
      if (ch === quote) quote = null;
      else token += ch;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (/\s/.test(ch)) {
      if (token) {
        out.push(token);
        token = '';
      }
      continue;
    }
    token += ch;
  }
  if (quote || escaped) return null;
  if (token) out.push(token);
  return out;
}

function validAbsoluteHttpUrl(
  value: string | null | undefined,
): value is string {
  if (!value) return false;
  try {
    return ['http:', 'https:'].includes(new URL(value).protocol);
  } catch {
    return false;
  }
}

function appendEncodedPair(url: string, pair: string): string {
  const idx = pair.indexOf('=');
  if (idx < 0) return url;
  const name = pair.slice(0, idx);
  const value = pair.slice(idx + 1);
  const parsed = new URL(url);
  parsed.searchParams.append(name, value);
  return parsed.toString();
}

export function parseCurl(code: string): RequestInput | null {
  if (!/^\s*curl\b/i.test(String(code))) return null;
  const args = shellSplit(code);
  if (!args?.length || args[0].toLowerCase() !== 'curl') return null;

  let method: string | null = null;
  let forceGet = false;
  let url: string | null = null;
  const headers: Record<string, string> = {};
  const data: string[] = [];
  const dataUrlEncoded: string[] = [];
  let malformed = false;

  const takeAttachedOrNext = (
    arg: string,
    longName: string,
    shortName: string | null,
    index: number,
  ): { value: string | undefined; next: number } | null => {
    if (arg.startsWith(`${longName}=`))
      return { value: arg.slice(longName.length + 1), next: index };
    if (arg === longName || arg === shortName)
      return { value: args[index + 1], next: index + 1 };
    return null;
  };

  for (let i = 1; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--get' || arg === '-G') {
      forceGet = true;
      continue;
    }

    const request = takeAttachedOrNext(arg, '--request', '-X', i);
    if (request) {
      method = request.value?.toUpperCase();
      i = request.next;
      continue;
    }

    const explicitUrl = takeAttachedOrNext(arg, '--url', null, i);
    if (explicitUrl) {
      url = explicitUrl.value;
      i = explicitUrl.next;
      continue;
    }

    const header = takeAttachedOrNext(arg, '--header', '-H', i);
    if (header) {
      const idx = String(header.value ?? '').indexOf(':');
      if (idx > 0)
        headers[header.value.slice(0, idx).trim()] = header.value
          .slice(idx + 1)
          .trim();
      else malformed = true;
      i = header.next;
      continue;
    }

    const encoded = takeAttachedOrNext(arg, '--data-urlencode', null, i);
    if (encoded) {
      if (encoded.value != null) dataUrlEncoded.push(encoded.value);
      i = encoded.next;
      continue;
    }

    if (
      /^(?:--data(?:-raw|-binary)?|-d)$/.test(arg) ||
      /^(?:--data(?:-raw|-binary)?)=/.test(arg)
    ) {
      const value = arg.includes('=')
        ? arg.slice(arg.indexOf('=') + 1)
        : args[++i];
      if (value != null) data.push(value);
      continue;
    }

    if (!arg.startsWith('-') && /^https?:\/\//i.test(arg) && !url) url = arg;
  }

  if (malformed || !validAbsoluteHttpUrl(url)) return null;
  method =
    method ??
    (forceGet ? 'GET' : data.length || dataUrlEncoded.length ? 'POST' : 'GET');
  if (forceGet) method = 'GET';
  if (!METHODS.includes(method)) return null;

  if (method === 'GET' || method === 'HEAD') {
    for (const pair of [...data, ...dataUrlEncoded])
      url = appendEncodedPair(url, pair);
    return { method, url, headers, source: 'curl' };
  }

  const bodyParts = [...data, ...dataUrlEncoded];
  const body = bodyParts.length ? bodyParts.join('&') : undefined;
  return {
    method,
    url,
    headers,
    ...(body === undefined ? {} : { body }),
    source: 'curl',
  };
}

export function parseRequestCode(code: string): RequestInput | null {
  const curl = parseCurl(code);
  if (curl) return curl;

  const direct = String(code).match(
    new RegExp(
      `^\\s*(${METHODS.join('|')})\\s+(https?:\\/\\/[^\\s]+|\\/[^\\s]+)`,
      'i',
    ),
  );
  if (direct)
    return {
      method: direct[1].toUpperCase(),
      url: direct[2],
      headers: {},
      source: 'method-url',
    };

  if (/^\s*https?:\/\//i.test(String(code).trim())) {
    const url = String(code).trim().split(/\s/)[0];
    return validAbsoluteHttpUrl(url)
      ? { method: 'GET', url, headers: {}, source: 'url' }
      : null;
  }
  return null;
}
