import type { ExtractionDiagnostic } from '../evidence/model.js';
import type { Confidence, HandlerTier, SelectedHandler } from './contracts.js';

interface NamedHandler<Input> {
  name: string;
  canHandle(input: Input): boolean | Confidence;
}

interface Registration<T> {
  handler: T;
  tier: HandlerTier;
  order: number;
}

const TIER_SCORE: Record<HandlerTier, number> = {
  registered: 300,
  'built-in-format': 200,
  fallback: 100,
};

function confidence(value: boolean | Confidence): Confidence | null {
  if (value === false) return null;
  if (value === true)
    return { score: 1, reason: 'handler reported compatibility' };
  return value;
}

export class DeterministicHandlerRegistry<
  Input,
  Handler extends NamedHandler<Input>,
> {
  private registrations: Array<Registration<Handler>> = [];

  register(handler: Handler, tier: HandlerTier): this {
    if (this.registrations.some((entry) => entry.handler.name === handler.name))
      throw new Error(`Handler already registered: ${handler.name}`);
    this.registrations.push({
      handler,
      tier,
      order: this.registrations.length,
    });
    return this;
  }

  find(name: string): Handler | undefined {
    return this.registrations.find((entry) => entry.handler.name === name)
      ?.handler;
  }

  /** Selects a handler; `exclude` drops handlers that already failed for this input. */
  select(
    input: Input,
    explicitName?: string,
    kind = 'handler',
    exclude: ReadonlySet<string> = new Set(),
  ): SelectedHandler<Handler> {
    if (explicitName && !exclude.has(explicitName)) {
      const explicit = this.registrations.find(
        (entry) => entry.handler.name === explicitName,
      );
      if (!explicit)
        return {
          diagnostic: this.diagnostic(
            'HANDLER_NOT_FOUND',
            'error',
            `Explicit ${kind} not found: ${explicitName}`,
          ),
        };
      if (!confidence(explicit.handler.canHandle(input))) {
        return {
          diagnostic: this.diagnostic(
            'HANDLER_INCOMPATIBLE',
            'error',
            `Explicit ${kind} ${explicitName} cannot handle this input`,
          ),
        };
      }
      return {
        handler: explicit.handler,
        diagnostic: this.diagnostic(
          'HANDLER_SELECTED',
          'info',
          `Selected explicit ${kind} ${explicitName}`,
          {
            reason: 'explicit user selection',
            handler: explicitName,
            handlerKind: kind,
          },
        ),
      };
    }

    const candidates = this.registrations
      .filter((entry) => !exclude.has(entry.handler.name))
      .flatMap((entry) => {
        const match = confidence(entry.handler.canHandle(input));
        return match
          ? [
              {
                ...entry,
                confidence: match,
                rank: TIER_SCORE[entry.tier] + match.score,
              },
            ]
          : [];
      })
      .sort((a, b) => b.rank - a.rank || a.order - b.order);

    if (!candidates.length)
      return {
        diagnostic: this.diagnostic(
          'NO_HANDLER',
          'error',
          `No compatible ${kind} was registered`,
        ),
      };
    if (candidates.length > 1 && candidates[0].rank === candidates[1].rank) {
      const tied = candidates
        .filter((candidate) => candidate.rank === candidates[0].rank)
        .map((candidate) => candidate.handler.name);
      return {
        diagnostic: this.diagnostic(
          'AMBIGUOUS_HANDLER',
          'error',
          `Multiple ${kind}s have equal precedence`,
          { candidates: tied },
        ),
      };
    }
    const selected = candidates[0];
    return {
      handler: selected.handler,
      diagnostic: this.diagnostic(
        'HANDLER_SELECTED',
        'info',
        `Selected ${kind} ${selected.handler.name}`,
        {
          reason: selected.confidence.reason,
          tier: selected.tier,
          handler: selected.handler.name,
          handlerKind: kind,
        },
      ),
    };
  }

  private diagnostic(
    code: string,
    severity: 'info' | 'error',
    message: string,
    details?: Record<string, string | string[]>,
  ): ExtractionDiagnostic {
    return { code, severity, message, details };
  }
}
