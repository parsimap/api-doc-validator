import type { ErrorObject } from 'ajv/dist/2020.js';
import { compileSchema } from '../core/schema-validator.js';
import {
  HEADING_ROLES,
  PARAMETER_COLUMN_ROLES,
  RESPONSE_COLUMN_ROLES,
  TABLE_SELECTOR_ROLES,
  type ConfigurationIssue,
} from './model.js';
import { readinessConfigurationSchema } from './readiness.js';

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
  },
  additionalProperties: false,
} as const;

export const profileSchema = {
  type: 'object',
  required: ['html'],
  properties: {
    description: { type: 'string' },
    extends: nonEmptyString,
    detect: {
      type: 'object',
      properties: { generator: stringList, selectors: stringList },
      additionalProperties: false,
    },
    html: htmlSettingsSchema,
  },
  additionalProperties: false,
} as const;

const sourceSchema = {
  type: 'object',
  required: ['id', 'kind', 'location'],
  properties: {
    id: { type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9._-]*$' },
    kind: { type: 'string', pattern: '^[a-z0-9-]+/[A-Za-z0-9._-]+$' },
    location: nonEmptyString,
    label: nonEmptyString,
    revision: nonEmptyString,
    environment: nonEmptyString,
    provider: nonEmptyString,
    adapter: nonEmptyString,
    profile: nonEmptyString,
    html: htmlSettingsSchema,
    pages: stringList,
    maxPages: { type: 'integer', minimum: 1 },
    allow: stringList,
    deny: stringList,
    lineage: {
      type: 'array',
      items: {
        type: 'object',
        required: ['relation', 'sourceId'],
        properties: { relation: nonEmptyString, sourceId: nonEmptyString },
        additionalProperties: false,
      },
    },
    openapi: {
      type: 'object',
      properties: {
        pathPrefix: { type: 'string', pattern: '^(?:servers|none|/.*)$' },
        references: {
          type: 'object',
          properties: {
            external: { enum: ['none', 'same-location', 'allow-list'] },
            allow: stringList,
            maxDocuments: { type: 'integer', minimum: 1 },
            maxBytes: { type: 'integer', minimum: 1 },
            maxTotalBytes: { type: 'integer', minimum: 1 },
          },
          additionalProperties: false,
        },
      },
      additionalProperties: false,
    },
    openapiDiscovery: {
      type: 'object',
      properties: {
        enabled: { type: 'boolean' },
        allow: stringList,
        extractHtml: { type: 'boolean' },
        maxSpecifications: { type: 'integer', minimum: 1 },
      },
      additionalProperties: false,
    },
  },
  additionalProperties: false,
} as const;

const subjectMatchSchema = {
  type: 'object',
  minProperties: 1,
  properties: {
    subject: nonEmptyString,
    operation: nonEmptyString,
    kind: nonEmptyString,
    property: { anyOf: [nonEmptyString, stringList] },
  },
  additionalProperties: false,
} as const;

const pluginSchema = {
  type: 'object',
  required: ['module'],
  properties: {
    module: nonEmptyString,
    options: { type: 'object' },
    allowNetwork: { type: 'boolean' },
    secrets: { type: 'object', additionalProperties: { type: 'string' } },
    // setTimeout overflows above 2^31 - 1 ms and fires after 1 ms instead.
    timeoutMs: { type: 'integer', minimum: 1, maximum: 2_147_483_647 },
  },
  additionalProperties: false,
} as const;

export const reconciliationSchema = {
  type: 'object',
  properties: {
    policies: {
      type: 'array',
      items: {
        type: 'object',
        required: ['id', 'match', 'prefer'],
        properties: {
          id: { type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9._:-]*$' },
          description: { type: 'string' },
          match: subjectMatchSchema,
          prefer: {
            type: 'object',
            minProperties: 1,
            properties: {
              sources: { type: 'array', minItems: 1, items: nonEmptyString },
              modalities: {
                type: 'array',
                minItems: 1,
                items: { enum: ['declared', 'observed', 'decided', 'derived'] },
              },
            },
            additionalProperties: false,
          },
          stages: {
            type: 'array',
            minItems: 1,
            items: { enum: ['planning', 'resolved'] },
          },
        },
        additionalProperties: false,
      },
    },
  },
  additionalProperties: false,
} as const;

export const configurationFileSchema = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: 'schemas/validator-config.schema.json',
  title: 'ValidatorConfiguration',
  type: 'object',
  properties: {
    $schema: { type: 'string' },
    docsRoot: { type: ['string', 'null'] },
    apiBaseUrl: { type: ['string', 'null'] },
    outputDir: nonEmptyString,
    postmanCollection: { type: ['string', 'null'] },
    pages: stringList,
    dryRun: { type: 'boolean' },
    allowWriteMethods: { type: 'boolean' },
    maxPages: { type: 'integer', minimum: 1 },
    allow: stringList,
    deny: stringList,
    request: {
      type: 'object',
      properties: {
        timeoutMs: { type: 'integer', minimum: 1 },
        retries: { type: 'integer', minimum: 0 },
        concurrency: { type: 'integer', minimum: 1 },
        minIntervalMsPerHost: { type: 'integer', minimum: 0 },
        maxResponseBytes: { type: 'integer', minimum: 1 },
        userAgent: nonEmptyString,
      },
      additionalProperties: false,
    },
    probe: {
      type: 'object',
      properties: {
        maxGeneratedPerEndpoint: { type: 'integer', minimum: 0 },
        testOptionalOmission: { type: 'boolean' },
        testRequiredOmission: { type: 'boolean' },
        testBooleans: { type: 'boolean' },
        testEnums: { type: 'boolean' },
        testInvalidEnums: { type: 'boolean' },
        testDocumentedBounds: { type: 'boolean' },
        maxProbesPerProvider: { type: 'integer', minimum: 0 },
        unauthenticatedNegatives: { type: 'boolean' },
      },
      additionalProperties: false,
    },
    acceptance: {
      type: 'object',
      properties: {
        classifier: nonEmptyString,
        booleanField: {
          type: 'object',
          required: ['path'],
          properties: {
            path: nonEmptyString,
            acceptedValue: { type: 'boolean' },
          },
          additionalProperties: false,
        },
        applicationStatus: {
          type: 'object',
          properties: {
            fieldNames: stringList,
            fieldPaths: stringList,
            successValues: { type: 'array' },
            failureValues: { type: 'array' },
          },
          additionalProperties: false,
        },
      },
      additionalProperties: false,
    },
    auth: {
      type: 'object',
      properties: {
        type: {
          enum: ['static', 'bearer', 'basic', 'api-key', 'cookie', 'plugin'],
        },
        headers: { type: 'object', additionalProperties: { type: 'string' } },
        query: { type: 'object', additionalProperties: { type: 'string' } },
        token: { type: 'string' },
        username: { type: 'string' },
        password: { type: 'string' },
        in: { enum: ['header', 'query'] },
        name: nonEmptyString,
        value: { type: 'string' },
        provider: nonEmptyString,
        securitySchemes: {
          type: 'object',
          propertyNames: nonEmptyString,
          additionalProperties: {
            anyOf: [
              { const: 'configured' },
              {
                type: 'object',
                required: ['type'],
                properties: {
                  type: {
                    enum: ['static', 'bearer', 'basic', 'api-key', 'cookie'],
                  },
                  headers: {
                    type: 'object',
                    additionalProperties: { type: 'string' },
                  },
                  query: {
                    type: 'object',
                    additionalProperties: { type: 'string' },
                  },
                  token: { type: 'string' },
                  username: { type: 'string' },
                  password: { type: 'string' },
                  in: { enum: ['header', 'query'] },
                  name: nonEmptyString,
                  value: { type: 'string' },
                },
                additionalProperties: false,
              },
              {
                type: 'object',
                required: ['plugin'],
                properties: { plugin: nonEmptyString },
                additionalProperties: false,
              },
            ],
          },
        },
      },
      additionalProperties: false,
    },
    manualOverrides: {
      type: 'object',
      additionalProperties: { type: 'object' },
    },
    sources: { type: 'array', items: sourceSchema },
    profiles: { type: 'object', additionalProperties: profileSchema },
    reconciliation: reconciliationSchema,
    readiness: readinessConfigurationSchema,
    openapiOutput: {
      type: 'object',
      properties: {
        enabled: { type: 'boolean' },
        title: nonEmptyString,
        version: nonEmptyString,
      },
      additionalProperties: false,
    },
    plugins: { type: 'array', items: pluginSchema },
  },
  additionalProperties: false,
} as const;

/**
 * Fields that existed under another name or that users commonly guess. Renamed fields fail
 * with migration guidance instead of being ignored.
 */
const RENAMED_FIELDS: Record<string, Record<string, string>> = {
  '': {
    postman: 'postmanCollection',
    postmanCollectionPath: 'postmanCollection',
    overrides: 'manualOverrides',
    docsUrl: 'docsRoot',
    documentationRoot: 'docsRoot',
    docs: 'docsRoot',
    apiBase: 'apiBaseUrl',
    baseUrl: 'apiBaseUrl',
    api: 'apiBaseUrl',
    output: 'outputDir',
    out: 'outputDir',
    probes: 'probe',
    requests: 'request',
    authentication: 'auth',
    page: 'pages',
  },
  source: {
    url: 'location',
    path: 'location',
    type: 'kind',
    name: 'label',
    selectors: 'html',
    version: 'revision',
  },
  plugin: {
    path: 'module',
    file: 'module',
    package: 'module',
    config: 'options',
    settings: 'options',
    network: 'allowNetwork',
    env: 'secrets',
  },
  html: {
    content: 'contentSelector',
    contentRoot: 'contentSelector',
    endpointContainer: 'endpointSelector',
    ignore: 'ignoreSelectors',
    columns: 'tableColumns',
  },
};

function renameContext(instancePath: string): string | undefined {
  if (instancePath === '') return '';
  if (/^\/sources\/\d+$/.test(instancePath)) return 'source';
  if (/^\/plugins\/\d+$/.test(instancePath)) return 'plugin';
  if (/\/html$/.test(instancePath)) return 'html';
  return undefined;
}

function editDistance(left: string, right: string): number {
  const a = left.toLowerCase();
  const b = right.toLowerCase();
  const row = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i++) {
    let previous = row[0];
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const current = row[j];
      row[j] = Math.min(
        row[j] + 1,
        row[j - 1] + 1,
        previous + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
      previous = current;
    }
  }
  return row[b.length];
}

export function closestName(
  name: string,
  candidates: readonly string[],
): string | undefined {
  const ranked = candidates
    .map((candidate) => ({
      candidate,
      distance: editDistance(name, candidate),
    }))
    .filter(
      ({ distance, candidate }) =>
        distance <= Math.max(2, Math.floor(candidate.length / 3)),
    )
    .sort(
      (a, b) =>
        a.distance - b.distance || a.candidate.localeCompare(b.candidate),
    );
  return ranked[0]?.candidate;
}

export function issuePath(instancePath: string, property?: string): string {
  const segments = instancePath.split('/').filter(Boolean);
  if (property !== undefined) segments.push(property);
  return segments.join('.');
}

function issueFromError(error: ErrorObject): ConfigurationIssue {
  if (error.keyword === 'additionalProperties') {
    const property = String(
      (error.params as { additionalProperty: string }).additionalProperty,
    );
    const context = renameContext(error.instancePath);
    const renamed =
      context === undefined ? undefined : RENAMED_FIELDS[context]?.[property];
    if (renamed) {
      return {
        path: issuePath(error.instancePath, property),
        message: `Field "${property}" is not supported; it was renamed to "${renamed}".`,
        suggestion: `Rename "${property}" to "${renamed}"`,
      };
    }
    const known = Object.keys(
      ((error.parentSchema ?? {}) as { properties?: Record<string, unknown> })
        .properties ?? {},
    );
    const closest = closestName(property, known);
    return {
      path: issuePath(error.instancePath, property),
      message: `Unknown field "${property}".`,
      suggestion: closest
        ? `Did you mean "${closest}"?`
        : known.length
          ? `Supported fields: ${known.join(', ')}`
          : undefined,
    };
  }
  if (error.keyword === 'enum') {
    return {
      path: issuePath(error.instancePath),
      message: `must be one of ${(error.params as { allowedValues: unknown[] }).allowedValues.map((value) => JSON.stringify(value)).join(', ')}`,
    };
  }
  return {
    path: issuePath(error.instancePath),
    message: error.message ?? 'is invalid',
  };
}

const validateConfigurationSchema = compileSchema(configurationFileSchema);

/** Validates the shape of a configuration file before any defaults are merged. */
export function validateConfigurationShape(
  value: unknown,
): ConfigurationIssue[] {
  if (validateConfigurationSchema(value)) return [];
  const issues = (validateConfigurationSchema.errors ?? [])
    // `anyOf` and `if` wrappers repeat the useful branch errors.
    .filter((error) => error.keyword !== 'anyOf')
    .map(issueFromError);
  const seen = new Set<string>();
  return issues.filter((issue) => {
    const key = `${issue.path}\n${issue.message}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
