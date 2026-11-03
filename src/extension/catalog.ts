export type ExtensionKind =
  | 'documentation-adapter'
  | 'evidence-provider'
  | 'request-builder'
  | 'authentication-provider'
  | 'acceptance-classifier'
  | 'probe-provider';

export const BUILT_IN_SOURCE_KIND_PROVIDERS: Readonly<Record<string, string>> =
  {
    'documentation/html': 'html-documentation',
    'collection/postman': 'postman-collection',
    'manual/contract': 'manual-contract',
    'openapi/document': 'openapi-document',
  };

export const BUILT_IN_EXTENSION_NAMES: Readonly<
  Record<ExtensionKind, readonly string[]>
> = {
  'documentation-adapter': ['html-semantic'],
  'evidence-provider': Object.values(BUILT_IN_SOURCE_KIND_PROVIDERS),
  'request-builder': ['rest-default'],
  'authentication-provider': ['static', 'bearer', 'basic', 'api-key', 'cookie'],
  'acceptance-classifier': [
    'application-status',
    'http-status',
    'boolean-field',
  ],
  'probe-provider': [],
};
