import type { CheerioAPI } from 'cheerio';
import type { AnyNode } from 'domhandler';
import { normalizeWhitespace } from './util.js';
import { normalizeDocumentedValue } from './value-normalization.js';
import { canonicalPath } from './path-model.js';
import type { ParameterContract, ResponseField } from './types.js';
import type { StructuredFieldReader } from './structured-fields.js';
import { readFieldPresentation } from './structured-field-presentation.js';

/**
 * GitBook's rendered OpenAPI blocks (`.openapi-operation.openapi-block`). Everything this module
 * knows about GitBook's class names stays here; the generic extractor only sees the
 * `StructuredFieldReader` it exports.
 */

const FIELD_SELECTORS = {
  name: '.openapi-schema-propertyname',
  type: '.openapi-schema-type',
  required: '.openapi-schema-required',
  optional: '.openapi-schema-optional',
  description: '.openapi-schema-description',
  example: '.openapi-schema-example',
};

function gitBookField($: CheerioAPI, presentation: AnyNode): ParameterContract {
  const field = readFieldPresentation($, presentation, FIELD_SELECTORS, {
    typeText: (value) => value.split(' · ')[0],
  });
  const code = normalizeWhitespace(
    $(presentation)
      .find(FIELD_SELECTORS.example)
      .first()
      .find('code')
      .first()
      .text(),
  );
  return {
    ...field,
    example: code || field.example?.replace(/^example:\s*/i, '') || undefined,
  };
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
        const { name, type, rawType, ...field } = gitBookField($, presentation);
        if (!name || parameters.some((parameter) => parameter.name === name))
          return;
        parameters.push({
          name,
          type,
          rawType,
          location,
          ...field,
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

function fieldSegment({ name, type }: ParameterContract): string {
  return type === 'array' ? `${name}[]` : name;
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
    const field = gitBookField($, presentation);
    if (!field.name) return;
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
      const segment = fieldSegment(gitBookField($, ancestorPresentation));
      if (segment) segments.push(segment);
    }
    // Ancestors contribute item paths; an array field itself is the container.
    segments.push(field.name);
    const path = canonicalPath(segments.join('.'));
    const key = `${path}|${field.type ?? ''}`;
    if (fields.some((field) => `${field.path}|${field.type ?? ''}` === key))
      return;
    fields.push({
      ...field,
      example: normalizeDocumentedValue(field.example, field.type),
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
