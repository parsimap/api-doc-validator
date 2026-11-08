type JsonSchema = Readonly<Record<string, unknown>>;

export const PLUGINS_SCHEMA_VERSION = '1.0.0' as const;

const nonEmptyString = { type: 'string', minLength: 1 } as const;
const artifactPath = { type: 'string', minLength: 1 } as const;

export const PLUGINS_SCHEMA_PATH = 'schemas/plugins.schema.json' as const;

const pluginIdentitySchema = {
  type: 'object',
  required: ['name', 'version'],
  properties: { name: nonEmptyString, version: nonEmptyString },
  additionalProperties: false,
} as const;
const extensionKinds = [
  'documentation-adapter',
  'evidence-provider',
  'request-builder',
  'authentication-provider',
  'acceptance-classifier',
  'probe-provider',
];

export const pluginsSchema: JsonSchema = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: PLUGINS_SCHEMA_PATH,
  title: 'PluginRegistry',
  type: 'object',
  required: ['schemaVersion', 'extensionApiVersion', 'plugins', 'diagnostics'],
  properties: {
    schemaVersion: { const: PLUGINS_SCHEMA_VERSION },
    extensionApiVersion: nonEmptyString,
    plugins: {
      type: 'array',
      items: {
        type: 'object',
        required: [
          'name',
          'version',
          'apiVersion',
          'module',
          'provides',
          'requires',
          'extensions',
        ],
        properties: {
          name: nonEmptyString,
          version: nonEmptyString,
          apiVersion: nonEmptyString,
          module: nonEmptyString,
          provides: {
            type: 'array',
            uniqueItems: true,
            items: { enum: extensionKinds },
          },
          requires: {
            type: 'object',
            required: ['network', 'credentials'],
            properties: {
              network: { type: 'boolean' },
              credentials: { type: 'array', items: nonEmptyString },
            },
            additionalProperties: false,
          },
          extensions: {
            type: 'array',
            items: {
              type: 'object',
              required: ['kind', 'name', 'version'],
              properties: {
                kind: { enum: extensionKinds },
                name: nonEmptyString,
                version: nonEmptyString,
                sourceKinds: { type: 'array', items: nonEmptyString },
              },
              additionalProperties: false,
            },
          },
        },
        additionalProperties: false,
      },
    },
    diagnostics: {
      type: 'array',
      items: {
        type: 'object',
        required: [
          'code',
          'severity',
          'plugin',
          'extension',
          'operation',
          'message',
          'recovery',
        ],
        properties: {
          code: {
            enum: [
              'PLUGIN_EXTENSION_FAILED',
              'PLUGIN_OUTPUT_INVALID',
              'PLUGIN_EXTENSION_AMBIGUOUS',
            ],
          },
          severity: { const: 'warning' },
          plugin: pluginIdentitySchema,
          extension: {
            type: 'object',
            required: ['kind', 'name'],
            properties: {
              kind: { enum: extensionKinds },
              name: nonEmptyString,
            },
            additionalProperties: false,
          },
          operation: nonEmptyString,
          message: nonEmptyString,
          recovery: nonEmptyString,
          operationId: nonEmptyString,
          configuredSourceId: nonEmptyString,
          locator: nonEmptyString,
          endpointReport: artifactPath,
        },
        additionalProperties: false,
      },
    },
  },
  additionalProperties: false,
};
