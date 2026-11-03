import type { UnknownRecord } from '../core/json.js';

export interface DocumentationPage {
  url: string;
  status?: number;
  contentType?: string;
  html: string;
}

export interface CrawlProgress {
  type: string;
  url: string;
  visited: number;
  queued: number;
}

export interface CrawlResult {
  pages: DocumentationPage[];
  failures: UnknownRecord[];
  truncated: boolean;
  mode: string;
  stats: {
    visited?: number;
    fetched?: number;
    failed?: number;
    remaining?: number;
  };
}

export interface SemanticToken {
  kind: 'code' | 'text' | 'heading' | 'pre';
  text: string;
  listDepth?: number;
  level?: number;
  [key: string]: unknown;
}
