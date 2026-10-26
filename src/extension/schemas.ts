/** JSON Schema for one structured provider, adapter, or plugin diagnostic. */
export const extractionDiagnosticSchema = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: 'schemas/extraction-diagnostic.schema.json',
  title: 'ExtractionDiagnostic',
  type: 'object',
  required: ['code', 'severity', 'message'],
  properties: {
    code: { type: 'string', pattern: '^[A-Z][A-Z0-9_]*$' },
    severity: { enum: ['info', 'warning', 'error'] },
    message: { type: 'string', minLength: 1 },
    sourceId: { type: 'string', minLength: 1 },
    operationId: { type: 'string', minLength: 1 },
    suggestion: { type: 'string' },
    details: { type: 'object' },
  },
  additionalProperties: false,
} as const;
