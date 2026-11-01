import { Ajv2020, type ErrorObject } from 'ajv/dist/2020.js';
import { foundationalArtifactSchemas } from './artifact-schemas.js';

const ajv = new Ajv2020({
  allErrors: true,
  strict: false,
  allowUnionTypes: true,
});
ajv.addFormat('date-time', {
  type: 'string',
  validate(value: string) {
    return Number.isFinite(Date.parse(value));
  },
});
for (const { schema } of Object.values(foundationalArtifactSchemas))
  ajv.addSchema(schema);

function validationMessage(errors: ErrorObject[]): string {
  return errors
    .map(
      (error) =>
        `${error.instancePath || '/'} ${error.message ?? 'is invalid'}`,
    )
    .join('; ');
}

export function validateArtifact(schemaPath: string, value: unknown): string[] {
  const validate = ajv.getSchema(schemaPath);
  if (!validate)
    return [`No published artifact schema is registered for ${schemaPath}`];
  return validate(value)
    ? []
    : (validate.errors ?? []).map(
        (error: ErrorObject) =>
          `${error.instancePath || '/'} ${error.message ?? 'is invalid'}`,
      );
}

export function assertValidArtifact(
  schemaPath: string,
  value: unknown,
  artifact = schemaPath,
): void {
  const validate = ajv.getSchema(schemaPath);
  if (!validate)
    throw new Error(
      `Artifact validation failed for ${artifact}: no published schema is registered for ${schemaPath}`,
    );
  if (!validate(value))
    throw new Error(
      `Artifact validation failed for ${artifact}: ${validationMessage(validate.errors ?? [])}`,
    );
}
