import type { CheerioAPI } from 'cheerio';
import type { AnyNode } from 'domhandler';
import { normalizeWhitespace } from './util.js';
import {
  normalizeDocumentedValue,
  normalizeTableType,
} from './value-normalization.js';
import { canonicalPath } from './path-model.js';
import type { ParameterContract, ResponseField } from './types.js';
import type { StructuredFieldReader } from './structured-fields.js';

/**
 * GitBook's rendered OpenAPI blocks (`.openapi-operation.openapi-block`). Everything this module
 * knows about GitBook's class names stays here; the generic extractor only sees the
 * `StructuredFieldReader` it exports.
 */

function gitBookExample(
  $: CheerioAPI,
  presentation: AnyNode,
): string | undefined {
  const element = $(presentation).find('.openapi-schema-example').first();
  const code = normalizeWhitespace(element.find('code').first().text());
  if (code) return code;
  return (
    normalizeWhitespace(element.text()).replace(/^example:\s*/i, '') ||
    undefined
  );
}

function gitBookType(
  $: CheerioAPI,
  presentation: AnyNode,
): {
  normalized?: string;
  raw?: string;
} {
  const raw = normalizeWhitespace(
    $(presentation).find('.openapi-schema-type').first().text(),
  ).split(' · ')[0];
  return { raw: raw || undefined, normalized: normalizeTableType(raw) };
}

/** Structured fields rendered by GitBook's OpenAPI block, kept local to the operation block. */
function gitBookOpenApiParameters($: CheerioAPI): ParameterContract[] {
  const parameters: ParameterContract[] = [];
  $('.openapi-section.openapi-parameters').each((sectionIndex, section) => {
    const heading = normalizeWhitespace(
      $(section).find('.openapi-parameters-header-content').first().text(),
    );
    const location = /path/i.test(heading)
      ? 'path'
      : /header/i.test(heading)
        ? 'header'
        : /body|payload/i.test(heading)
          ? 'body'
          : 'query';
    $(section)
      .find('.openapi-schema-presentation')
      .each((fieldIndex, presentation) => {
        const name = normalizeWhitespace(
          $(presentation).find('.openapi-schema-propertyname').first().text(),
        );
        if (!name || parameters.some((parameter) => parameter.name === name))
          return;
        const type = gitBookType($, presentation);
        parameters.push({
          name,
          type: type.normalized,
          rawType: type.raw,
          location,
          required:
            $(presentation).find('.openapi-schema-required').length > 0
              ? true
              : $(presentation).find('.openapi-schema-optional').length > 0
                ? false
                : undefined,
          description:
            normalizeWhitespace(
              $(presentation)
                .find('.openapi-schema-description')
                .first()
                .text(),
            ) || undefined,
          example: gitBookExample($, presentation),
          evidence: {
            class: 'documented',
            source: `gitbook:parameter:${sectionIndex}:${fieldIndex}`,
            heading,
          },
        });
      });
  });
  return parameters;
}

function gitBookPresentationName($: CheerioAPI, presentation: AnyNode): string {
  return normalizeWhitespace(
    $(presentation).find('.openapi-schema-propertyname').first().text(),
  );
}

function gitBookPresentationSegment(
  $: CheerioAPI,
  presentation: AnyNode,
): string {
  const name = gitBookPresentationName($, presentation);
  return gitBookType($, presentation).normalized === 'array'
    ? `${name}[]`
    : name;
}

function gitBookOpenApiResponseFields($: CheerioAPI): ResponseField[] {
  const responseGroups = $('.openapi-section.openapi-responses').find(
    '.openapi-disclosure-group',
  );
  const successful = responseGroups
    .filter(
      (_, group) => $(group).find('.openapi-statuscode-success').length > 0,
    )
    .first();
  const response = successful.length ? successful : responseGroups.first();
  if (!response.length) return [];
  const fields: ResponseField[] = [];
  response.find('.openapi-schema-presentation').each((index, presentation) => {
    const name = gitBookPresentationName($, presentation);
    if (!name) return;
    const segments: string[] = [];
    for (const disclosure of $(presentation)
      .parents('.openapi-disclosure')
      .toArray()
      .reverse()) {
      const ancestorPresentation = $(disclosure)
        .children('.openapi-disclosure-trigger')
        .find('.openapi-schema-presentation')
        .first()[0];
      if (!ancestorPresentation || ancestorPresentation === presentation)
        continue;
      const segment = gitBookPresentationSegment($, ancestorPresentation);
      if (segment) segments.push(segment);
    }
    const ownSegment = gitBookPresentationSegment($, presentation);
    if (!ownSegment) return;
    segments.push(ownSegment);
    const path = canonicalPath(segments.join('.'));
    const type = gitBookType($, presentation);
    const key = `${path}|${type.normalized ?? ''}`;
    if (fields.some((field) => `${field.path}|${field.type ?? ''}` === key))
      return;
    fields.push({
      name,
      type: type.normalized,
      rawType: type.raw,
      required:
        $(presentation).find('.openapi-schema-required').length > 0
          ? true
          : $(presentation).find('.openapi-schema-optional').length > 0
            ? false
            : undefined,
      description:
        normalizeWhitespace(
          $(presentation).find('.openapi-schema-description').first().text(),
        ) || undefined,
      example: normalizeDocumentedValue(
        gitBookExample($, presentation),
        type.normalized,
      ),
      path,
      pathConfidence: 'explicit',
      evidence: {
        class: 'documented',
        source: `gitbook:response-field:${index}`,
        heading: 'Responses',
      },
    });
  });
  return fields;
}

/** The method and path in a GitBook operation block's summary, without the server prefix. */
function gitBookIdentity(
  $: CheerioAPI,
  element: AnyNode,
): { method: string; path: string } {
  const summary = $(element).find('.openapi-summary').first();
  return {
    method: summary.find('.openapi-method').first().text(),
    path: summary
      .find('.openapi-path-title')
      .first()
      .clone()
      .find('.openapi-path-server')
      .remove()
      .end()
      .text(),
  };
}

export const gitBookOpenApiReader: StructuredFieldReader = {
  name: 'gitbook-openapi',
  format: 'gitbook-openapi',
  formatEvidenceKey: 'gitbookOpenApi',
  parameters: gitBookOpenApiParameters,
  responseFields: gitBookOpenApiResponseFields,
  endpointBlocks: {
    selector: '.openapi-operation.openapi-block',
    identity: gitBookIdentity,
    source: 'gitbook:openapi-summary',
  },
};
