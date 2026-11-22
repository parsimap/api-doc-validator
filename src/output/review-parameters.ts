import type { JsonValue } from '../types.js';
import { escapeMarkdown } from '../util.js';
import {
  parameterKey,
  type ParameterProvenanceMap,
} from './parameter-provenance.js';

export interface ReviewParameter {
  name?: string;
  in?: string;
  required?: boolean;
  type?: string;
  default?: JsonValue;
  enum?: JsonValue[];
  description?: string;
}

function cell(value: JsonValue | undefined): string {
  if (value !== null && typeof value === 'object')
    return escapeMarkdown(JSON.stringify(value));
  return escapeMarkdown(value as Exclude<JsonValue, object> | undefined);
}

/** A description with the sources that state it, or a note that no evidence does. */
function describedBy(
  parameter: ReviewParameter,
  provenance: ParameterProvenanceMap | undefined,
): string {
  const description = parameter.description ?? '';
  if (!description || !provenance) return description;
  const stated = provenance[
    parameterKey(parameter.in ?? 'unknown', parameter.name ?? '')
  ]?.descriptions.find((entry) => entry.value === description);
  return stated
    ? `${description} (from ${stated.sources.join(', ')})`
    : `${description} (not reconciled)`;
}

/**
 * The `Contract` table of `review.md`. Its values are the reconciled contract; with provenance,
 * each row names its sources and each description the sources that state it (#140).
 */
export function parameterSection(
  parameters: ReviewParameter[] | undefined,
  provenance?: ParameterProvenanceMap,
): string[] {
  if (!parameters?.length) return ['_No parameters were parsed._'];
  const headers = [
    'Parameter',
    'In',
    'Required',
    'Type',
    'Default',
    'Allowed',
    'Description',
    ...(provenance ? ['Sources'] : []),
  ];
  const rows = parameters.map((parameter) => [
    cell(parameter.name),
    cell(parameter.in ?? ''),
    parameter.required === undefined ? '?' : String(parameter.required),
    cell(parameter.type ?? ''),
    cell(parameter.default),
    cell(parameter.enum?.join(', ') ?? ''),
    cell(describedBy(parameter, provenance)),
    ...(provenance
      ? [
          cell(
            provenance[
              parameterKey(parameter.in ?? 'unknown', parameter.name ?? '')
            ]?.sources.join(', ') || '—',
          ),
        ]
      : []),
  ]);
  return [
    ...(provenance
      ? [
          'Values are reconciled from every source. **Sources** lists the sources with evidence for each parameter. A description names the sources that state it, or says `not reconciled` when it comes from the extracted contract without supporting evidence.',
          '',
        ]
      : []),
    `| ${headers.join(' | ')} |`,
    `| ${headers.map(() => '---').join(' | ')} |`,
    ...rows.map((row) => `| ${row.join(' | ')} |`),
  ];
}
