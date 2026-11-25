import type { EvidenceItem } from '../evidence/model.js';
import { isRouteDeclaration } from '../evidence/route-declaration.js';
import type {
  DocumentationContract,
  PlanningBlock,
} from '../contracts/documentation-contract.js';
import {
  BODY_LOCATIONS,
  isSettledLocation,
} from '../contracts/parameter-locations.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** What makes a path segment literal or concrete beyond its own spelling. */
export interface PathSegmentEvidence {
  /** The configured API base path, such as `/2` in `https://api.example.com/2/`. */
  basePath?: string;
  /** Routes that a source declares for the operation. */
  declaredRoutes?: readonly string[];
  /** Configured patterns that also mark a segment as a concrete value, such as prefixed IDs. */
  concreteSegmentPatterns?: readonly RegExp[];
}

/**
 * Whether one path segment looks like a concrete value or an unrecognized placeholder rather than a
 * literal path word. `{name}` placeholders are templates and are removed before the check. A
 * `:name` segment stays concrete: requests fill only `{name}` templates, so it would be sent as is.
 */
function parameterLike(segment: string): boolean {
  const literal = segment.replace(/\{[^{}/]+\}/g, '');
  if (literal !== segment && !literal) return false;
  return (
    /^\d+$/.test(literal) ||
    UUID.test(literal) ||
    (/^[0-9a-f]{8,}$/i.test(literal) && /\d/.test(literal)) ||
    /[{}<>]/.test(literal) ||
    literal.startsWith(':')
  );
}

const pathSegments = (path: string): string[] =>
  path.split('?')[0].split('/').filter(Boolean);

/** How many leading segments of `segments` are the configured base path. */
function basePathLength(segments: string[], basePath?: string): number {
  const base = pathSegments(basePath ?? '');
  return base.length && base.every((segment, i) => segments[i] === segment)
    ? base.length
    : 0;
}

/**
 * The first segment of `path` that looks like a concrete value, such as `42` in `/items/42`, or
 * undefined when every segment is a literal word or a template. Such a path names one record, not
 * the operation, so no template is inferred and no request is planned for it. A digit-only segment
 * is not exempt by its position: only the configured base path and a route a source declares make
 * such segments literal. Configured `concreteSegmentPatterns` apply before that exemption, so a
 * declared route can still be concrete.
 */
export function concretePathSegment(
  path: string,
  evidence: PathSegmentEvidence = {},
): string | undefined {
  const segments = pathSegments(path).slice(
    basePathLength(pathSegments(path), evidence.basePath),
  );
  // Configured patterns are explicit, so they apply even to a route a source declares.
  const configured = segments.find((segment) =>
    evidence.concreteSegmentPatterns?.some((pattern) => pattern.test(segment)),
  );
  if (configured) return configured;
  const declared = evidence.declaredRoutes?.some(
    (route) => pathSegments(route).join('/') === pathSegments(path).join('/'),
  );
  if (declared) return undefined;
  return segments.find((segment) => parameterLike(segment));
}

/** Routes that sources declare for the operation, from their path evidence. */
export function declaredRoutes(
  operationId: string,
  evidence: readonly EvidenceItem[],
): string[] {
  return [
    ...new Set(
      evidence
        .filter(
          (item) =>
            item.subject.operationId === operationId &&
            isRouteDeclaration(item),
        )
        .map((item) => String(item.value)),
    ),
  ];
}

const TEMPLATE = /\{([^{}/]+)\}/g;
const BODY_METHODS = new Set(['POST', 'PUT', 'PATCH']);

/** The configured or logical sources whose evidence identifies the operation, sorted. */
export function identifyingSources(
  operationId: string,
  evidence: readonly EvidenceItem[],
): string[] {
  return [
    ...new Set(
      evidence
        .filter(
          (item) =>
            item.subject.operationId === operationId &&
            item.subject.kind === 'operation' &&
            (item.subject.property === 'method' ||
              item.subject.property === 'path') &&
            item.state === 'supports',
        )
        .map((item) => item.source.sourceId),
    ),
  ].sort();
}

function block(
  code: PlanningBlock['code'],
  reason: string,
  identifiedBy: string[],
): PlanningBlock {
  return { code, reason, identifiedBy };
}

/**
 * Why no request may be planned for an operation, or undefined when planning may proceed. The
 * concrete-path rule applies to every operation, whichever sources describe it. An operation whose
 * contract was projected from evidence alone also needs every parameter location settled and a value
 * for every path template and required parameter, and is not planned when it would need a request
 * body that no evidence describes.
 */
export function planningBlockFor(
  contract: DocumentationContract,
  options: {
    evidenceOnly: boolean;
    identifiedBy: string[];
    pathEvidence?: PathSegmentEvidence;
  },
): PlanningBlock | undefined {
  if (contract.planningBlock) return contract.planningBlock;
  const endpoint = contract.endpoint;
  if (!endpoint) return undefined;
  const label = `${endpoint.method} ${endpoint.path}`;
  const segment = concretePathSegment(endpoint.path, options.pathEvidence);
  if (segment)
    return block(
      'CONCRETE_PATH',
      `The path of ${label} has the segment "${segment}", which looks like a concrete value rather than a template, so a request would test one record rather than the operation. No template was inferred and no request was planned. Document the path as a template, such as {id}, to validate it; a segment that is part of the API's base path belongs in apiBaseUrl.`,
      options.identifiedBy,
    );
  if (!options.evidenceOnly) return undefined;
  const parameters = contract.parameters ?? [];
  // `unknown`, or any value a request cannot carry, is as unsettled as no location at all.
  const unlocated = parameters.filter(
    (parameter) => !isSettledLocation(parameter.location),
  );
  if (unlocated.length)
    return block(
      'PARAMETER_LOCATION_UNKNOWN',
      `The sources that describe ${label} do not settle where ${unlocated.map((parameter) => `"${parameter.name}"`).join(', ')} go in the request, so no request was planned. State each parameter's location, or supply a contract for the operation.`,
      options.identifiedBy,
    );
  const body = parameters.filter((parameter) =>
    BODY_LOCATIONS.has(String(parameter.location)),
  );
  // No evidence kind carries a request body yet, so an evidence-only contract cannot say whether a
  // write method needs one, or what it holds. Sending it without one would be a guess.
  if (body.length || BODY_METHODS.has(endpoint.method.toUpperCase()))
    return block(
      'NO_REQUEST_BODY_EVIDENCE',
      `${label} ${body.length ? `takes request-body fields (${body.map((parameter) => `"${parameter.name}"`).join(', ')})` : 'uses a method that usually carries a request body'}, but no source supplied request-body evidence, and request bodies are not synthesized, so no request was planned. Supply a contract with a request example to validate it.`,
      options.identifiedBy,
    );
  const missing = missingValues(endpoint.path, parameters);
  if (missing.length)
    return block(
      'PARAMETER_VALUE_UNKNOWN',
      `The sources that describe ${label} give no value for ${missing.map((name) => `"${name}"`).join(', ')}, so no reproducible request can be built and none was planned. Supply an example for each path template and required parameter, or a contract for the operation.`,
      options.identifiedBy,
    );
  return undefined;
}

/**
 * The path templates and required parameters that no evidence gives a value for, in the order the
 * path and the parameters name them. A value is an example, a default, or the first allowed value,
 * as the built-in baseline chooses it; a path template also needs a parameter located in the path.
 */
function missingValues(
  path: string,
  parameters: NonNullable<DocumentationContract['parameters']>,
): string[] {
  const valued = (parameter: (typeof parameters)[number]) =>
    (parameter.example ?? parameter.default ?? parameter.allowedValues?.[0]) !=
    null;
  const templates = [...path.split('?')[0].matchAll(TEMPLATE)]
    .map((match) => match[1])
    .filter(
      (name) =>
        !parameters.some(
          (parameter) =>
            parameter.name === name &&
            parameter.location === 'path' &&
            valued(parameter),
        ),
    );
  const required = parameters
    .filter((parameter) => parameter.required && !valued(parameter))
    .map((parameter) => parameter.name);
  return [...new Set([...templates, ...required])];
}
