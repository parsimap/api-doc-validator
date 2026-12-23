import {
  HEADING_ROLES,
  STRUCTURED_FIELD_READERS,
  PARAMETER_COLUMN_ROLES,
  RESPONSE_COLUMN_ROLES,
  TABLE_SELECTOR_ROLES,
} from './model.js';

const stringList = {
  type: 'array',
  items: { type: 'string', minLength: 1 },
} as const;
const nonEmptyString = { type: 'string', minLength: 1 } as const;

function aliasMap(roles: readonly string[]) {
  return {
    type: 'object',
    properties: Object.fromEntries(roles.map((role) => [role, stringList])),
    additionalProperties: false,
  } as const;
}

function selectorMap(roles: readonly string[]) {
  return {
    type: 'object',
    properties: Object.fromEntries(roles.map((role) => [role, nonEmptyString])),
    additionalProperties: false,
  } as const;
}

const structuredRowSelectors = [
  'row',
  'name',
  'type',
  'required',
  'optional',
  'description',
  'example',
];

export const htmlSettingsSchema = {
  type: 'object',
  properties: {
    contentSelector: nonEmptyString,
    endpointSelector: nonEmptyString,
    ignoreSelectors: stringList,
    headings: aliasMap(HEADING_ROLES),
    tableColumns: aliasMap(PARAMETER_COLUMN_ROLES),
    responseTableColumns: aliasMap(RESPONSE_COLUMN_ROLES),
    selectors: {
      type: 'object',
      properties: {
        sections: selectorMap(HEADING_ROLES),
        tables: selectorMap(TABLE_SELECTOR_ROLES),
        columns: {
          type: 'object',
          properties: {
            parameters: selectorMap(PARAMETER_COLUMN_ROLES),
            responseFields: selectorMap(RESPONSE_COLUMN_ROLES),
          },
          additionalProperties: false,
        },
      },
      additionalProperties: false,
    },
    requestExampleSelector: nonEmptyString,
    responseExampleSelector: nonEmptyString,
    attributes: {
      type: 'object',
      properties: { method: nonEmptyString, path: nonEmptyString },
      additionalProperties: false,
    },
    structuredFields: {
      type: 'array',
      items: { enum: [...STRUCTURED_FIELD_READERS] },
      uniqueItems: true,
    },
    structuredFieldSelectors: {
      type: 'object',
      properties: {
        endpoint: {
          ...selectorMap(['container', 'method', 'path']),
          required: ['container', 'method', 'path'],
        },
        parameters: {
          ...selectorMap([...structuredRowSelectors, 'location']),
          required: ['row', 'name'],
        },
        responseFields: {
          ...selectorMap(structuredRowSelectors),
          required: ['row', 'name'],
        },
      },
      additionalProperties: false,
    },
  },
  additionalProperties: false,
} as const;
