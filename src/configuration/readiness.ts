export const READINESS_GATE_IDS = [
  'resolved-contract',
  'runtime-validation',
  'high-severity-findings',
  'pending-decisions',
  'source-conflicts',
  'response-extraction',
  'reproducible-baseline',
] as const;

export type ReadinessGateId = typeof READINESS_GATE_IDS[number];

const nonEmptyString = { type: 'string', minLength: 1 } as const;

export const readinessConfigurationSchema = {
  type: 'object',
  properties: {
    gates: {
      type: 'object',
      properties: Object.fromEntries(READINESS_GATE_IDS.map((id) => [id, {
        type: 'object',
        minProperties: 1,
        properties: {
          enabled: { type: 'boolean' },
          unmet: { enum: ['review-required', 'blocked'] },
        },
        additionalProperties: false,
      }])),
      additionalProperties: false,
    },
    exceptions: {
      type: 'array',
      items: {
        type: 'object',
        required: ['operation', 'gate', 'reason', 'approvedBy', 'references'],
        properties: {
          operation: { type: 'string', pattern: '^(?:operation:[a-z]+:/\\S*|[A-Za-z]+ /\\S*)$' },
          gate: { enum: [...READINESS_GATE_IDS] },
          reason: nonEmptyString,
          approvedBy: nonEmptyString,
          references: { type: 'array', minItems: 1, items: nonEmptyString },
        },
        additionalProperties: false,
      },
    },
  },
  additionalProperties: false,
} as const;
