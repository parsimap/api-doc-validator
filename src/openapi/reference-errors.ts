import {
  JSONParserErrorGroup,
  ResolverError,
} from '@apidevtools/json-schema-ref-parser';

export function reportRefErrors(
  error: unknown,
  diagnostic: (
    code: string,
    message: string,
    reference: string,
    suggestion?: string,
  ) => void,
  locator: (location: string) => string,
): void {
  if (!(error instanceof JSONParserErrorGroup)) throw error;
  // The guard reports its own failures. The parser rejects remote-to-local references first.
  for (const failure of error.errors) {
    if (
      !(failure instanceof ResolverError) ||
      !failure.source ||
      !failure.message.startsWith('Cannot resolve local file "')
    )
      continue;
    const reference = locator(failure.source);
    diagnostic(
      'OPENAPI_EXTERNAL_REFERENCE_BLOCKED',
      `External reference in ${reference} was not loaded: a remote specification cannot reference local files.`,
      reference,
      'Inline the referenced definitions or use a permitted remote location.',
    );
  }
}
