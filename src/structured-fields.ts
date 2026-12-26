import type { CheerioAPI } from 'cheerio';
import type { AnyNode } from 'domhandler';
import type { ParameterContract, ResponseField } from './types.js';
import {
  DEFAULT_STRUCTURED_FIELDS,
  type HtmlExtractionSettings,
  type StructuredFieldReaderName,
  type StructuredMarkupSelectors,
} from './configuration/model.js';
import { gitBookOpenApiReader } from './gitbook-structured-fields.js';
import { readFieldPresentation } from './structured-field-presentation.js';
import { arrayItemPath, joinPath } from './path-model.js';
import { normalizeDocumentedValue } from './value-normalization.js';

/**
 * Reads parameters and response fields from a renderer's structured markup, such as the schema
 * blocks a documentation generator emits for an OpenAPI operation. Settings and profiles can
 * select built-in readers and configure a reader using CSS selectors.
 */
export interface StructuredFieldReader {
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

function endpointBlockReader(
  endpoint: StructuredMarkupSelectors['endpoint'],
): StructuredFieldReader['endpointBlocks'] {
  if (!endpoint) return undefined;
  return {
    selector: endpoint.container,
    identity($, element) {
      if (!$(element).is(endpoint.container)) return { method: '', path: '' };
      return {
        method: $(element).find(endpoint.method).first().text().trim(),
        path: $(element).find(endpoint.path).first().text().trim(),
      };
    },
    source: 'structured-html:endpoint',
  };
}

function selectorReader(
  settings: StructuredMarkupSelectors,
): StructuredFieldReader {
  const { endpoint, parameters, responseFields } = settings;
  return {
    format: 'structured-html',
    formatEvidenceKey: 'structuredHtml',
    parameters($) {
      if (!parameters) return [];
      return $(parameters.row)
        .toArray()
        .flatMap((element, index) => {
          const field = readFieldPresentation(
            $,
            element,
            parameters,
            parameters,
          );
          if (!field.name) return [];
          const location = parameters.location
            ? $(element)
                .find(parameters.location)
                .first()
                .text()
                .trim()
                .toLowerCase()
            : undefined;
          return [
            {
              ...field,
              location: location || undefined,
              evidence: {
                class: 'documented',
                source: `structured-html:parameter:${index}`,
              },
            },
          ];
        });
    },
    responseFields($) {
      if (!responseFields) return [];
      const fieldPaths = new Map<AnyNode, string>();
      return $(responseFields.row)
        .toArray()
        .flatMap((element, index) => {
          const field = readFieldPresentation(
            $,
            element,
            responseFields,
            responseFields,
          );
          if (!field.name) return [];
          const parent = $(element)
            .parents(responseFields.row)
            .toArray()
            .map((ancestor) => fieldPaths.get(ancestor))
            .find((path) => path !== undefined);
          const path = joinPath(parent ?? '$', field.name);
          // Nested rows describe the array's items; the row itself is the container.
          fieldPaths.set(
            element,
            field.type === 'array' ? arrayItemPath(path) : path,
          );
          return [
            {
              ...field,
              example: normalizeDocumentedValue(field.example, field.type),
              path,
              pathConfidence: 'explicit',
              evidence: {
                class: 'documented',
                source: `structured-html:response-field:${index}`,
              },
            },
          ];
        });
    },
    endpointBlocks: endpointBlockReader(endpoint),
  };
}

/** The readers the settings select, in order; `DEFAULT_STRUCTURED_FIELDS` when unset. */
export function structuredFieldReaders(
  settings: HtmlExtractionSettings = {},
): StructuredFieldReader[] {
  const builtIns = (settings.structuredFields ?? DEFAULT_STRUCTURED_FIELDS).map(
    (name) => READERS[name],
  );
  return settings.structuredFieldSelectors
    ? [selectorReader(settings.structuredFieldSelectors), ...builtIns]
    : builtIns;
}
