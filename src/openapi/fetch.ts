import type { TextFetcher, TextFetchResult } from './references.js';

export interface FetchSettings {
  timeoutMs: number;
  userAgent: string;
}

const MAX_REDIRECTS = 5;

/** Reads at most `maxBytes` of a response body; larger documents are refused rather than truncated. */
async function boundedText(
  response: Response,
  maxBytes: number,
): Promise<{ text?: string; error?: string }> {
  if (!response.body) return { text: '' };
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    bytes += value.byteLength;
    if (bytes > maxBytes) {
      await reader.cancel();
      return { error: `document exceeds ${maxBytes} bytes` };
    }
    chunks.push(value);
  }
  return { text: Buffer.concat(chunks).toString('utf8') };
}

/**
 * Fetches specification documents with GET only, a timeout, and a size bound. Redirects are followed
 * one hop at a time, and each target is checked with `admit` before it is requested, so a redirect can
 * never make the validator contact a location outside the caller's boundary.
 */
export function createTextFetcher(settings: FetchSettings): TextFetcher {
  return async (url, maxBytes, admit): Promise<TextFetchResult> => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), settings.timeoutMs);
    let current = url;
    try {
      for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
        const response = await fetch(current, {
          method: 'GET',
          headers: {
            'user-agent': settings.userAgent,
            accept:
              'application/json, application/yaml, text/yaml, application/javascript, text/javascript, text/plain, */*;q=0.5',
          },
          redirect: 'manual',
          signal: controller.signal,
        });
        const location = response.headers.get('location');
        if (response.status >= 300 && response.status < 400 && location) {
          await response.body?.cancel();
          const next = new URL(location, current).toString();
          const denial = admit?.(next);
          if (denial)
            return {
              ok: false,
              status: response.status,
              finalUrl: next,
              error: `redirect to ${next} was refused: ${denial}`,
            };
          current = next;
          continue;
        }
        const body = await boundedText(response, maxBytes);
        return {
          ok: response.ok && body.text !== undefined,
          status: response.status,
          finalUrl: current,
          text: body.text,
          error: body.error,
        };
      }
      return {
        ok: false,
        status: 0,
        finalUrl: current,
        error: `more than ${MAX_REDIRECTS} redirects`,
      };
    } catch (error) {
      return {
        ok: false,
        status: 0,
        finalUrl: current,
        error: error instanceof Error ? error.message : String(error),
      };
    } finally {
      clearTimeout(timer);
    }
  };
}
