import { Ajv2020, type AnySchema } from 'ajv/dist/2020.js';

/** Shared JSON Schema validator for configuration, plugin options, and published artifacts. */
export const schemaValidator = new Ajv2020({
  allErrors: true,
  strict: false,
  allowUnionTypes: true,
  verbose: true,
});

schemaValidator.addFormat('date-time', {
  type: 'string',
  validate(value: string) {
    return Number.isFinite(Date.parse(value));
  },
});

/** Compiles a schema through the process-wide validator. */
export function compileSchema(schema: AnySchema) {
  return schemaValidator.compile(schema);
}
