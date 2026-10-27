// OpenAPI fixtures describing the same widgets operation the HTML docs describe.
import YAML from 'yaml';

/** A widgets specification; `version` is '3.0.3' or '3.1.0'. Options adjust paths, servers and extras. */
export function widgetsSpec({ version = '3.0.3', server, path = '/api/widgets', itemSchema, extraParameters = [], security = 'apiKey', limitBounds = true } = {}) {
  const nullableInt = { type: 'integer' };
  const item = itemSchema ?? {
    type: 'object',
    required: ['id', 'name'],
    properties: { id: nullableInt, name: { type: 'string' } },
  };
  const spec = {
    openapi: version,
    info: { title: 'Widgets', version: '2026.1' },
    ...(server ? { servers: [{ url: server }] } : {}),
    paths: {
      [path]: {
        get: {
          operationId: 'listWidgets',
          summary: 'List widgets',
          parameters: [
            { name: 'color', in: 'query', required: true, schema: { type: 'string', enum: ['red', 'blue'] }, example: 'red' },
            { name: 'limit', in: 'query', required: false, schema: { type: 'integer', ...(limitBounds ? { minimum: 1, maximum: 5 } : {}), default: 2 }, example: 2 },
            ...extraParameters,
          ],
          responses: {
            200: {
              description: 'Widgets',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    required: ['status', 'items'],
                    properties: { status: { type: 'string' }, items: { type: 'array', items: item } },
                  },
                  example: { status: 'OK', items: [{ id: 1, name: 'alpha' }] },
                },
              },
            },
          },
        },
      },
    },
    components: {
      securitySchemes: security === 'apiKey'
        ? { key: { type: 'apiKey', in: 'query', name: 'key' } }
        : security,
    },
    security: [{ [Object.keys(security === 'apiKey' ? { key: 1 } : security)[0]]: [] }],
  };
  return spec;
}

export const toYaml = (value) => YAML.stringify(value);
