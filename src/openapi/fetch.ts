import type { TextFetcher, TextFetchResult } from './references.js';

export interface FetchSettings {
  timeoutMs: number;
  userAgent: string;
}

/** Reads at most `maxBytes` of a response body; larger documents are refused rather than truncated. */
async function boundedText(response: Response, maxBytes: number): Promise<{ text?: string; error?: string }> {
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

/** Fetches specification documents with GET only, a timeout, and a size bound. */
export function createTextFetcher(settings: FetchSettings): TextFetcher {
  return async (url: string, maxBytes: number): Promise<TextFetchResult> => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), settings.timeoutMs);
    try {
      const response = await fetch(url, {
        method: 'GET',
        headers: { 'user-agent': settings.userAgent, accept: 'application/json, application/yaml, text/yaml, application/javascript, text/javascript, text/plain, */*;q=0.5' },
        redirect: 'follow',
        signal: controller.signal,
      });
      const body = await boundedText(response, maxBytes);
      return { ok: response.ok && body.text !== undefined, status: response.status, finalUrl: response.url || url, text: body.text, error: body.error };
    } catch (error) {
      return { ok: false, status: 0, finalUrl: url, error: error instanceof Error ? error.message : String(error) };
    } finally {
      clearTimeout(timer);
    }
  };
}
