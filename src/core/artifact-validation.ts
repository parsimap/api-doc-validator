import type { AnySchema, ErrorObject } from 'ajv/dist/2020.js';
import { compileSchema, schemaValidator } from './schema-validator.js';

function message(errors: ErrorObject[]): string[] {
  return errors.map(
    (error) => `${error.instancePath || '/'} ${error.message ?? 'is invalid'}`,
  );
}

export function validateSchema(schema: AnySchema, value: unknown): string[] {
  const validate = compileSchema(schema);
  return validate(value) ? [] : message(validate.errors ?? []);
}

export function validateArtifact(schemaPath: string, value: unknown): string[] {
  const validate = schemaValidator.getSchema(schemaPath);
  if (!validate)
    return [`No published artifact schema is registered for ${schemaPath}`];
  return validate(value) ? [] : message(validate.errors ?? []);
}

export function assertValidArtifact(
  schemaPath: string,
  value: unknown,
  artifact = schemaPath,
): void {
  if (!schemaValidator.getSchema(schemaPath))
    throw new Error(
      `Artifact validation failed for ${artifact}: no published schema is registered for ${schemaPath}`,
    );
  const issues = validateArtifact(schemaPath, value);
  if (issues.length)
    throw new Error(
      `Artifact validation failed for ${artifact}: ${issues.join('; ')}`,
    );
}
