import type { EvidenceItem } from './model.js';
import type { ContractFact } from './manual-overrides.js';

/**
 * Metadata a provider puts on operation-path evidence when the path is a route that the source
 * declares, as an OpenAPI `paths` key or a contract file does, rather than one request it shows.
 * The literal segments of a declared route are path words, even when they look like values.
 */
export const ROUTE_DECLARATION_METADATA = 'path:declaration';
export const ROUTE_DECLARATION = 'route-template';

/** Whether the fact is an operation's path, which route-declaring sources mark. */
export function declaresRoute(fact: Pick<ContractFact, 'subject'>): boolean {
  return fact.subject.kind === 'operation' && fact.subject.property === 'path';
}

/** Whether the evidence item declares its operation's route. */
export function isRouteDeclaration(item: EvidenceItem): boolean {
  return (
    item.subject.kind === 'operation' &&
    item.subject.property === 'path' &&
    item.state === 'supports' &&
    typeof item.value === 'string' &&
    item.metadata?.[ROUTE_DECLARATION_METADATA] === ROUTE_DECLARATION
  );
}
