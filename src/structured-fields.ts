import type { CheerioAPI } from 'cheerio';
import type { AnyNode } from 'domhandler';
import type { ParameterContract, ResponseField } from './types.js';
import {
  DEFAULT_STRUCTURED_FIELDS,
  type HtmlExtractionSettings,
  type StructuredFieldReaderName,
} from './configuration/model.js';
import { gitBookOpenApiReader } from './gitbook-structured-fields.js';

/**
 * Reads parameters and response fields from a renderer's structured markup, such as the schema
 * blocks a documentation generator emits for an OpenAPI operation. Readers are built in and named;
 * settings and profiles select them with `html.structuredFields` but cannot define new ones, so a
 * profile stays declarative. The generic extractor and endpoint-block segmenter call readers only
 * through this interface.
 */
export interface StructuredFieldReader {
  name: StructuredFieldReaderName;
  /** `source.format` of a page on which the reader found fields. */
  format: string;
  /** Key of `source.formatEvidence` that records whether the reader found fields. */
  formatEvidenceKey: string;
  parameters($: CheerioAPI): ParameterContract[];
  responseFields($: CheerioAPI): ResponseField[];
  /** Containers that each document one operation, and how to read the operation's identity. */
  endpointBlocks?: {
    selector: string;
    identity($: CheerioAPI, element: AnyNode): { method: string; path: string };
    /** Evidence source recorded for an identity the reader supplied. */
    source: string;
  };
}

const READERS: Readonly<
  Record<StructuredFieldReaderName, StructuredFieldReader>
> = {
  'gitbook-openapi': gitBookOpenApiReader,
};

/** The readers the settings select, in order; `DEFAULT_STRUCTURED_FIELDS` when unset. */
export function structuredFieldReaders(
  settings: HtmlExtractionSettings = {},
): StructuredFieldReader[] {
  return (settings.structuredFields ?? DEFAULT_STRUCTURED_FIELDS).map(
    (name) => READERS[name],
  );
}
