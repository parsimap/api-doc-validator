import type { CheerioAPI } from 'cheerio';
import type { AnyNode } from 'domhandler';
import type { StructuredFieldSelectors } from './configuration/model.js';
import { normalizeWhitespace } from './util.js';
import { normalizeTableType } from './value-normalization.js';

/** Reads the presentation of one field, independently of how the renderer groups its rows. */
export function readFieldPresentation(
  $: CheerioAPI,
  element: AnyNode,
  selectors: Omit<StructuredFieldSelectors, 'row'>,
  options: { row?: string; typeText?: (value: string) => string } = {},
) {
  const find = (selector?: string) => {
    const matches = selector ? $(element).find(selector) : $([]);
    const row = options.row;
    return row
      ? matches.filter((_, child) => $(child).closest(row)[0] === element)
      : matches;
  };
  const text = (selector?: string) =>
    normalizeWhitespace(find(selector).first().text());
  const typeText = text(selectors.type);
  const rawType =
    (options.typeText ? options.typeText(typeText) : typeText) || undefined;
  const required = find(selectors.required).length > 0;
  const optional = find(selectors.optional).length > 0;
  return {
    name: text(selectors.name),
    type: normalizeTableType(rawType ?? ''),
    rawType,
    required: required ? true : optional ? false : undefined,
    description: text(selectors.description) || undefined,
    example: text(selectors.example) || undefined,
  };
}
