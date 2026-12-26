import * as cheerio from '#cheerio';
import { closestName } from './schema.js';
import {
  HEADING_ROLES,
  PARAMETER_COLUMN_ROLES,
  RESPONSE_COLUMN_ROLES,
  type ConfigurationIssue,
  type HtmlExtractionSettings,
  type HtmlRoleSelectors,
  type ProfileDefinition,
} from './model.js';

/**
 * Built-in declarative profiles. A profile only supplies HTML extraction hints; it cannot
 * execute code, and it never overrides validation of the contracts it helps extract.
 */
export const BUILT_IN_PROFILES: Readonly<Record<string, ProfileDefinition>> = {
  generic: {
    description:
      'Generic semantic HTML: main/body content with the built-in heading and table vocabulary.',
    html: {},
  },
  docusaurus: {
    description: 'Static Docusaurus v2/v3 documentation pages.',
    detect: {
      generator: ['docusaurus'],
      selectors: ['#__docusaurus', '.theme-doc-markdown'],
    },
    html: {
      contentSelector: 'article .theme-doc-markdown, article',
      ignoreSelectors: [
        'nav.navbar',
        '.theme-doc-sidebar-container',
        '.theme-doc-breadcrumbs',
        '.theme-doc-toc-desktop',
        '.theme-doc-toc-mobile',
        '.theme-doc-footer',
        '.pagination-nav',
        'a.hash-link',
        'button.clean-btn',
        'footer',
      ],
    },
  },
  'mkdocs-material': {
    description: 'Static MkDocs pages using the Material for MkDocs theme.',
    detect: {
      generator: ['mkdocs-material', 'mkdocs'],
      selectors: ['.md-content', '.md-typeset'],
    },
    html: {
      contentSelector: 'article.md-content__inner, .md-content',
      ignoreSelectors: [
        '.md-header',
        '.md-tabs',
        '.md-sidebar',
        '.md-footer',
        '.md-source-file',
        'a.headerlink',
        'button.md-clipboard',
        'nav.md-nav',
      ],
    },
  },
  gitbook: {
    description: 'Static GitBook pages.',
    detect: {
      generator: ['gitbook'],
      selectors: ['[data-gitbook-page]', '.openapi-operation.openapi-block'],
    },
    html: {
      structuredFields: ['gitbook-openapi'],
      contentSelector: 'main',
      ignoreSelectors: [
        'header',
        'aside',
        'nav',
        'footer',
        '[aria-label="Copy"]',
        '[data-testid="page.outline"]',
      ],
    },
  },
};

export interface ProfileMatch {
  profile: string;
  reason: string;
}

/**
 * Suggests profiles whose declared generator markers or structural selectors appear in a page.
 * Detection is advisory: it is reported by inspection and never applied implicitly.
 */
export function detectProfiles(
  html: string,
  registry: ProfileRegistry = BUILT_IN_PROFILES,
): ProfileMatch[] {
  const $ = cheerio.load(html);
  const generator = String(
    $('meta[name="generator"]').attr('content') ?? '',
  ).toLowerCase();
  const matches: ProfileMatch[] = [];
  for (const [name, definition] of Object.entries(registry).sort(
    ([left], [right]) => left.localeCompare(right),
  )) {
    const marker = definition.detect?.generator?.find((candidate) =>
      generator.includes(candidate.toLowerCase()),
    );
    if (marker) {
      matches.push({
        profile: name,
        reason: `generator meta tag mentions "${marker}"`,
      });
      continue;
    }
    const selector = definition.detect?.selectors?.find((candidate) => {
      try {
        return $(candidate).length > 0;
      } catch {
        return false;
      }
    });
    if (selector)
      matches.push({ profile: name, reason: `page contains "${selector}"` });
  }
  // A specific generator marker outranks a generic family marker ("mkdocs-material" over "mkdocs").
  return matches.sort(
    (a, b) =>
      Number(b.reason.startsWith('generator')) -
        Number(a.reason.startsWith('generator')) ||
      (registry[b.profile].detect?.generator?.[0]?.length ?? 0) -
        (registry[a.profile].detect?.generator?.[0]?.length ?? 0) ||
      a.profile.localeCompare(b.profile),
  );
}

export type ProfileRegistry = Readonly<Record<string, ProfileDefinition>>;

function unique(values: readonly string[]): string[] {
  return [...new Set(values)];
}

function mergeAliases<Role extends string>(
  base: Partial<Record<Role, string[]>> | undefined,
  override: Partial<Record<Role, string[]>> | undefined,
): Partial<Record<Role, string[]>> | undefined {
  if (!base && !override) return undefined;
  const out: Partial<Record<Role, string[]>> = {};
  for (const role of unique([
    ...Object.keys(base ?? {}),
    ...Object.keys(override ?? {}),
  ]) as Role[]) {
    out[role] = unique([...(base?.[role] ?? []), ...(override?.[role] ?? [])]);
  }
  return out;
}

function mergeSelectors<Role extends string>(
  base: Partial<Record<Role, string>> | undefined,
  override: Partial<Record<Role, string>> | undefined,
): Partial<Record<Role, string>> | undefined {
  if (!base && !override) return undefined;
  return { ...base, ...override };
}

function mergeRoleSelectors(
  base: HtmlRoleSelectors | undefined,
  override: HtmlRoleSelectors | undefined,
): HtmlRoleSelectors | undefined {
  if (!base && !override) return undefined;
  const columns =
    base?.columns || override?.columns
      ? Object.fromEntries(
          Object.entries({
            parameters: mergeSelectors(
              base?.columns?.parameters,
              override?.columns?.parameters,
            ),
            responseFields: mergeSelectors(
              base?.columns?.responseFields,
              override?.columns?.responseFields,
            ),
          }).filter(([, value]) => value !== undefined),
        )
      : undefined;
  return Object.fromEntries(
    Object.entries({
      sections: mergeSelectors(base?.sections, override?.sections),
      tables: mergeSelectors(base?.tables, override?.tables),
      columns,
    }).filter(([, value]) => value !== undefined),
  ) as HtmlRoleSelectors;
}

/**
 * Layers HTML settings. Selectors in the override replace the base; ignored regions and
 * aliases accumulate so a source can extend a profile's vocabulary without restating it.
 */
export function mergeHtmlSettings(
  base: HtmlExtractionSettings = {},
  override: HtmlExtractionSettings = {},
): HtmlExtractionSettings {
  const merged: HtmlExtractionSettings = {
    contentSelector: override.contentSelector ?? base.contentSelector,
    endpointSelector: override.endpointSelector ?? base.endpointSelector,
    ignoreSelectors:
      base.ignoreSelectors || override.ignoreSelectors
        ? unique([
            ...(base.ignoreSelectors ?? []),
            ...(override.ignoreSelectors ?? []),
          ])
        : undefined,
    headings: mergeAliases(base.headings, override.headings),
    tableColumns: mergeAliases(base.tableColumns, override.tableColumns),
    responseTableColumns: mergeAliases(
      base.responseTableColumns,
      override.responseTableColumns,
    ),
    selectors: mergeRoleSelectors(base.selectors, override.selectors),
    requestExampleSelector:
      override.requestExampleSelector ?? base.requestExampleSelector,
    responseExampleSelector:
      override.responseExampleSelector ?? base.responseExampleSelector,
    attributes:
      base.attributes || override.attributes
        ? { ...(base.attributes ?? {}), ...(override.attributes ?? {}) }
        : undefined,
    structuredFields: override.structuredFields ?? base.structuredFields,
    structuredFieldSelectors:
      base.structuredFieldSelectors || override.structuredFieldSelectors
        ? {
            ...base.structuredFieldSelectors,
            ...override.structuredFieldSelectors,
          }
        : undefined,
  };
  return Object.fromEntries(
    Object.entries(merged).filter(([, value]) => value !== undefined),
  ) as HtmlExtractionSettings;
}

export function createProfileRegistry(
  userProfiles: Record<string, ProfileDefinition> = {},
): { registry: ProfileRegistry; issues: ConfigurationIssue[] } {
  const issues: ConfigurationIssue[] = [];
  for (const name of Object.keys(userProfiles)) {
    if (BUILT_IN_PROFILES[name]) {
      issues.push({
        path: `profiles.${name}`,
        message: `Profile name "${name}" is reserved by a built-in profile.`,
        suggestion: `Choose another name and set "extends": "${name}"`,
      });
    }
  }
  return { registry: { ...userProfiles, ...BUILT_IN_PROFILES }, issues };
}

export interface ResolvedProfile {
  chain: string[];
  settings: HtmlExtractionSettings;
}

export function resolveProfile(
  name: string,
  registry: ProfileRegistry,
  path: string,
): { profile?: ResolvedProfile; issues: ConfigurationIssue[] } {
  const chain: string[] = [];
  let current: string | undefined = name;
  while (current) {
    if (chain.includes(current)) {
      return {
        issues: [
          {
            path,
            message: `Profile inheritance contains a cycle: ${[...chain, current].join(' -> ')}`,
          },
        ],
      };
    }
    const definition: ProfileDefinition | undefined = registry[current];
    if (!definition) {
      const suggestion = closestName(current, Object.keys(registry));
      return {
        issues: [
          {
            path,
            message: chain.length
              ? `Profile "${chain.at(-1)}" extends unknown profile "${current}".`
              : `Unknown profile "${current}".`,
            suggestion: suggestion
              ? `Did you mean "${suggestion}"?`
              : `Available profiles: ${Object.keys(registry).sort().join(', ')}`,
          },
        ],
      };
    }
    chain.push(current);
    current = definition.extends;
  }
  chain.reverse();
  const settings = chain.reduce(
    (merged, profileName) =>
      mergeHtmlSettings(merged, registry[profileName].html),
    {} as HtmlExtractionSettings,
  );
  return { profile: { chain, settings }, issues: [] };
}

const probeDocument = cheerio.load('<main></main>');

function selectorIssue(
  selector: string,
  path: string,
): ConfigurationIssue | undefined {
  try {
    probeDocument(selector);
    return undefined;
  } catch (error) {
    return {
      path,
      message: `Invalid CSS selector "${selector}": ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

function validateRoleSelectors(
  settings: HtmlExtractionSettings,
  path: string,
): ConfigurationIssue[] {
  const groups = [
    ['sections', settings.selectors?.sections],
    ['tables', settings.selectors?.tables],
    ['columns.parameters', settings.selectors?.columns?.parameters],
    ['columns.responseFields', settings.selectors?.columns?.responseFields],
  ] as const;
  return groups.flatMap(([group, selectors]) =>
    Object.entries(selectors ?? {}).flatMap(([role, selector]) => {
      const issue = selectorIssue(
        selector,
        `${path}.selectors.${group}.${role}`,
      );
      return issue ? [issue] : [];
    }),
  );
}

function validateStructuredSelectors(
  settings: HtmlExtractionSettings,
  path: string,
): ConfigurationIssue[] {
  const issues: ConfigurationIssue[] = [];
  for (const [group, selectors] of Object.entries(
    settings.structuredFieldSelectors ?? {},
  )) {
    for (const [role, selector] of Object.entries(selectors)) {
      if (typeof selector !== 'string') continue;
      const issue = selectorIssue(
        selector,
        `${path}.structuredFieldSelectors.${group}.${role}`,
      );
      if (issue) issues.push(issue);
    }
  }
  return issues;
}

export function validateHtmlSettings(
  settings: HtmlExtractionSettings | undefined,
  path: string,
): ConfigurationIssue[] {
  if (!settings) return [];
  const issues: ConfigurationIssue[] = [];
  for (const key of [
    'contentSelector',
    'endpointSelector',
    'requestExampleSelector',
    'responseExampleSelector',
  ] as const) {
    const selector = settings[key];
    const issue = selector
      ? selectorIssue(selector, `${path}.${key}`)
      : undefined;
    if (issue) issues.push(issue);
  }
  for (const [index, selector] of (settings.ignoreSelectors ?? []).entries()) {
    const issue = selectorIssue(selector, `${path}.ignoreSelectors.${index}`);
    if (issue) issues.push(issue);
  }
  issues.push(...validateRoleSelectors(settings, path));
  issues.push(...validateStructuredSelectors(settings, path));
  for (const [key, attribute] of Object.entries(settings.attributes ?? {})) {
    if (!/^[A-Za-z_][\w.:-]*$/.test(attribute))
      issues.push({
        path: `${path}.attributes.${key}`,
        message: `Invalid attribute name "${attribute}"`,
      });
  }
  const aliasGroups = [
    ['headings', HEADING_ROLES, settings.headings],
    ['tableColumns', PARAMETER_COLUMN_ROLES, settings.tableColumns],
    [
      'responseTableColumns',
      RESPONSE_COLUMN_ROLES,
      settings.responseTableColumns,
    ],
  ] as const;
  for (const [group, , aliases] of aliasGroups) {
    for (const [role, values] of Object.entries(aliases ?? {})) {
      if (!values?.length)
        issues.push({
          path: `${path}.${group}.${role}`,
          message: 'Alias lists must not be empty',
        });
    }
  }
  return issues;
}

export function validateProfiles(
  registry: ProfileRegistry,
  userProfiles: Record<string, ProfileDefinition> = {},
): ConfigurationIssue[] {
  return Object.keys(userProfiles).flatMap((name) => [
    ...resolveProfile(name, registry, `profiles.${name}`).issues,
    ...validateHtmlSettings(userProfiles[name].html, `profiles.${name}.html`),
    ...(userProfiles[name].detect?.selectors ?? []).flatMap(
      (selector, index) => {
        const issue = selectorIssue(
          selector,
          `profiles.${name}.detect.selectors.${index}`,
        );
        return issue ? [issue] : [];
      },
    ),
  ]);
}
