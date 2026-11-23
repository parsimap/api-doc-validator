const nonEmptyString = { type: 'string', minLength: 1 } as const;
const stringList = { type: 'array', items: nonEmptyString } as const;

const subjectMatchSchema = {
  type: 'object',
  minProperties: 1,
  properties: {
    subject: nonEmptyString,
    operation: nonEmptyString,
    kind: nonEmptyString,
    property: { anyOf: [nonEmptyString, stringList] },
  },
  additionalProperties: false,
} as const;

export const reconciliationSchema = {
  type: 'object',
  properties: {
    policies: {
      type: 'array',
      items: {
        type: 'object',
        required: ['id', 'match', 'prefer'],
        properties: {
          id: { type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9._:-]*$' },
          description: { type: 'string' },
          match: subjectMatchSchema,
          prefer: {
            type: 'object',
            minProperties: 1,
            properties: {
              sources: { type: 'array', minItems: 1, items: nonEmptyString },
              modalities: {
                type: 'array',
                minItems: 1,
                items: { enum: ['declared', 'observed', 'decided', 'derived'] },
              },
            },
            additionalProperties: false,
          },
          stages: {
            type: 'array',
            minItems: 1,
            items: { enum: ['planning', 'resolved'] },
          },
        },
        additionalProperties: false,
      },
    },
    operationExistence: {
      type: 'array',
      maxItems: 1,
      items: {
        type: 'object',
        required: ['id', 'referenceSources', 'outsideReferenceSources'],
        properties: {
          id: { type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9._:-]*$' },
          referenceSources: {
            type: 'array',
            minItems: 1,
            uniqueItems: true,
            items: nonEmptyString,
          },
          outsideReferenceSources: {
            enum: ['list', 'do-not-plan', 'finding'],
          },
        },
        additionalProperties: false,
      },
    },
  },
  additionalProperties: false,
} as const;
