import * as cheerio from 'cheerio';
import { matchesAny, stripHash, withinRoot } from './util.js';
import type { CrawlProgress, CrawlResult, DocumentationPage, ResolvedValidatorConfig, UnknownRecord } from './types.js';

const SKIP_EXT = /\.(?:png|jpe?g|gif|svg|webp|ico|css|js|mjs|map|pdf|zip|gz|xml|json|txt|woff2?|ttf|eot)(?:$|\?)/i;

interface FetchHtmlResult {
  ok: boolean;
  status: number;
  finalUrl: string;
  contentType: string;
  html: string | null;
  error?: string;
}

function shouldVisit(url: string, config: ResolvedValidatorConfig): boolean {
  if (!withinRoot(url, config.docsRoot)) return false;
  if (SKIP_EXT.test(url)) return false;
  if (config.allow?.length && !matchesAny(url, config.allow)) return false;
  if (matchesAny(url, config.deny)) return false;
  return true;
}

export async function fetchHtml(url: string, config: ResolvedValidatorConfig): Promise<FetchHtmlResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), config.request.timeoutMs);
  try {
    const response = await fetch(url, {
      headers: { 'user-agent': config.request.userAgent, accept: 'text/html,application/xhtml+xml' },
      redirect: 'follow',
      signal: controller.signal,
    });
    const contentType = response.headers.get('content-type') ?? '';
    const body = await response.text();
    return {
      ok: response.ok,
      status: response.status,
      finalUrl: response.url || url,
      contentType,
      html: /html|xhtml/i.test(contentType) || body.trimStart().startsWith('<!') || body.includes('<html') ? body : null,
    };
  } catch (error) {
    return { ok: false, status: 0, finalUrl: url, contentType: '', html: null, error: error instanceof Error ? error.message : String(error) };
  } finally {
    clearTimeout(timer);
  }
}

function extractLinks(html: string, pageUrl: string, config: ResolvedValidatorConfig): string[] {
  const $ = cheerio.load(html);
  const links: string[] = [];
  $('a[href]').each((_, el) => {
    const href = $(el).attr('href');
    if (!href || href.startsWith('#') || /^(mailto:|tel:|javascript:)/i.test(href)) return;
    try {
      const resolved = stripHash(new URL(href, pageUrl).toString());
      if (shouldVisit(resolved, config)) links.push(resolved);
    } catch { /* ignore invalid links */ }
  });
  return [...new Set(links)];
}

export async function fetchSelectedDocumentation(config: ResolvedValidatorConfig, onProgress: (progress: CrawlProgress) => void = () => {}): Promise<CrawlResult> {
  const pages: DocumentationPage[] = [];
  const failures: UnknownRecord[] = [];
  const selected = [...new Set(config.pages.map((p) => stripHash(new URL(p, config.docsRoot).toString())))];
  for (let i = 0; i < selected.length; i++) {
    const url = selected[i];
    onProgress({ type: 'page', url, visited: i + 1, queued: selected.length - i - 1 });
    const result = await fetchHtml(url, config);
    if (!result.ok || !result.html) {
      failures.push({ url, status: result.status, error: result.error, contentType: result.contentType });
      continue;
    }
    pages.push({ url: stripHash(result.finalUrl), status: result.status, contentType: result.contentType, html: result.html });
  }
  return { pages, failures, truncated: false, mode: 'selected-pages', stats: { visited: selected.length, fetched: pages.length, failed: failures.length, remaining: 0 } };
}

export async function crawlDocumentation(config: ResolvedValidatorConfig, onProgress: (progress: CrawlProgress) => void = () => {}): Promise<CrawlResult> {
  const root = stripHash(config.docsRoot);
  const queue = [root];
  const queued = new Set(queue);
  const visited = new Set<string>();
  // Final URLs already fetched, so a redirect target is never fetched again under its own address.
  const fetched = new Set<string>();
  const pages: DocumentationPage[] = [];
  const failures: UnknownRecord[] = [];

  const isPending = (url: string) => !visited.has(url) && !fetched.has(url);
  while (queue.length) {
    // Drop entries already visited or reached through a redirect before spending page budget.
    if (!isPending(queue[0])) { queue.shift(); continue; }
    if (visited.size >= config.maxPages) break;
    const url = queue.shift();
    visited.add(url);
    onProgress({ type: 'page', url, visited: visited.size, queued: queue.length });
    const result = await fetchHtml(url, config);
    if (!result.ok || !result.html) {
      failures.push({ url, status: result.status, error: result.error, contentType: result.contentType });
      continue;
    }
    const finalUrl = stripHash(result.finalUrl);
    if (fetched.has(finalUrl)) continue;
    fetched.add(finalUrl);
    queued.add(finalUrl);
    const links = extractLinks(result.html, finalUrl, config);
    pages.push({ url: finalUrl, status: result.status, contentType: result.contentType, html: result.html });
    for (const link of links) if (!visited.has(link) && !queued.has(link)) { queue.push(link); queued.add(link); }
  }

  // Later queue entries can also be redirect targets fetched under an alias; count only genuinely unfetched URLs.
  const remaining = queue.filter(isPending).length;
  return { pages, failures, truncated: remaining > 0, mode: 'site-crawl', stats: { visited: visited.size, fetched: pages.length, failed: failures.length, remaining } };
}

export function loadDocumentation(config: ResolvedValidatorConfig, onProgress: (progress: CrawlProgress) => void = () => {}): Promise<CrawlResult> {
  return config.pages?.length ? fetchSelectedDocumentation(config, onProgress) : crawlDocumentation(config, onProgress);
}
