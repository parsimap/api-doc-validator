import fs from 'node:fs/promises';
import path from 'node:path';
import { TOOL_VERSION } from './tool.js';
import { readJson } from './util.js';
import {
  ConfigurationError,
  type ConfigurationIssue,
} from './configuration/model.js';
import {
  closestName,
  validateConfigurationShape,
} from './configuration/schema.js';
import {
  createProfileRegistry,
  validateProfiles,
} from './configuration/profiles.js';
import {
  isHtmlSource,
  legacySources,
  resolveSources,
} from './configuration/sources.js';
import { validateReconciliationConfiguration } from './reconciliation/configured.js';
import { validateReadinessConfiguration } from './configuration/readiness.js';
import type { SourceConfig } from './configuration/model.js';
import { loadPlugins, type PluginConfig } from './plugins/load.js';
import {
  BUILT_IN_EXTENSION_NAMES,
  createExtensionRegistry,
} from './plugins/registry.js';
import {
  resolveAuthentication,
  validateAuthenticationConfiguration,
} from './configuration/authentication.js';
import { validateAcceptanceConfiguration } from './acceptance.js';
import type {
  CliArgs,
  ConfigValue,
  ResolvedValidatorConfig,
  UnknownRecord,
  ValidatorConfig,
} from './types.js';

const DEFAULTS: ValidatorConfig = {
  docsRoot: null,
  apiBaseUrl: null,
  outputDir: 'validation-output',
  postmanCollection: null,
  pages: [],
  dryRun: false,
  allowWriteMethods: false,
  maxPages: 250,
  allow: [],
  deny: [],
  request: {
    timeoutMs: 12000,
    retries: 1,
    concurrency: 2,
    minIntervalMsPerHost: 350,
    maxResponseBytes: 2_000_000,
    userAgent: `API-Doc-Validator/${TOOL_VERSION}`,
  },
  probe: {
    maxGeneratedPerEndpoint: 12,
    testOptionalOmission: true,
    testRequiredOmission: true,
    testBooleans: true,
    testEnums: true,
    testInvalidEnums: true,
    testDocumentedBounds: true,
    maxProbesPerProvider: 4,
    unauthenticatedNegatives: false,
  },
  acceptance: {
    applicationStatus: {
      fieldNames: ['status'],
      successValues: ['OK'],
      failureValues: ['UNAUTHORIZED', 'ERROR'],
    },
  },
  auth: { headers: {}, query: {} },
  manualOverrides: {},
};

/** Each `planning.concretePathSegmentPatterns` entry must compile as a regular expression. */
function planningPatternIssues(
  patterns: readonly string[] | undefined,
): ConfigurationIssue[] {
  return (patterns ?? []).flatMap((pattern, index) => {
    try {
      new RegExp(pattern);
      return [];
    } catch (error) {
      return [
        {
          path: `planning.concretePathSegmentPatterns.${index}`,
          message: `Invalid regular expression ${pattern}: ${error instanceof Error ? error.message : String(error)}`,
        },
      ];
    }
  });
}

function merge(a: ConfigValue, b: ConfigValue): ConfigValue {
  if (!b || typeof b !== 'object' || Array.isArray(b)) return b ?? a;
  const left =
    a && typeof a === 'object' && !Array.isArray(a) ? (a as UnknownRecord) : {};
  const out: UnknownRecord = { ...left };
  for (const [k, v] of Object.entries(b)) {
    out[k] =
      v && typeof v === 'object' && !Array.isArray(v)
        ? merge((left[k] ?? {}) as ConfigValue, v as ConfigValue)
        : v;
  }
  return out as ConfigValue;
}

/**
 * Replaces `${NAME}` references with environment values. A reference to an unset variable becomes
 * empty and is reported to `missing` with its configuration path, so a credential that was never
 * supplied can be told apart from one deliberately configured as empty.
 */
function interpolate(
  value: ConfigValue,
  env = process.env,
  missing?: (path: string, name: string) => void,
  at = '',
): ConfigValue {
  if (typeof value === 'string') {
    return value.replace(/\$\{([A-Z0-9_]+)\}/g, (_, name) => {
      if (env[name] === undefined) missing?.(at, name);
      return env[name] ?? '';
    });
  }
  if (Array.isArray(value))
    return value.map((v, i) => interpolate(v, env, missing, `${at}[${i}]`));
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [
        k,
        interpolate(v, env, missing, at ? `${at}.${k}` : k),
      ]),
    );
  }
  return value;
}

function pruneEmptyAuth(config: ValidatorConfig): ValidatorConfig {
  const clean = (obj: Record<string, string> = {}) =>
    Object.fromEntries(
      Object.entries(obj).filter(([, v]) => {
        if (v == null) return false;
        if (typeof v !== 'string') return true;
        const trimmed = v.trim();
        return Boolean(trimmed) && !/^(?:Bearer|Basic)$/i.test(trimmed);
      }),
    );
  config.auth.headers = clean(config.auth.headers);
  config.auth.query = clean(config.auth.query);
  for (const source of Object.values(config.auth.securitySchemes ?? {})) {
    if (source === 'configured' || 'plugin' in source) continue;
    source.headers = clean(source.headers);
    source.query = clean(source.query);
  }
  return config;
}

/** Loads a dotenv file; a missing file is ignored unless `required` is set. */
export async function loadDotEnv(
  file = '.env',
  required = false,
): Promise<void> {
  try {
    const text = await fs.readFile(file, 'utf8');
    for (const raw of text.split(/\r?\n/)) {
      const line = raw.trim();
      if (!line || line.startsWith('#')) continue;
      const idx = line.indexOf('=');
      if (idx < 1) continue;
      const key = line.slice(0, idx).trim();
      let value = line.slice(idx + 1).trim();
      if (
        (value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))
      ) {
        value = value.slice(1, -1);
      }
      if (process.env[key] === undefined) process.env[key] = value;
    }
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    if (required)
      throw argumentError(
        '--env',
        `environment file not found: ${file}`,
        'Check the path, or omit --env to use the optional default .env',
      );
  }
}

export async function loadConfig(
  configPath?: string,
  cli: CliArgs = {},
): Promise<ResolvedValidatorConfig> {
  await loadDotEnv(cli.envFile ?? '.env', cli.envFile !== undefined);
  let fileConfig: ConfigValue = {};
  if (configPath) {
    try {
      fileConfig = await readJson<ConfigValue>(configPath);
    } catch (error) {
      throw new ConfigurationError(
        [
          {
            path: '',
            message: `Configuration file could not be read as JSON: ${error instanceof Error ? error.message : String(error)}`,
          },
        ],
        `configuration file ${configPath}`,
      );
    }
    const issues = validateConfigurationShape(fileConfig);
    if (issues.length)
      throw new ConfigurationError(issues, `configuration file ${configPath}`);
  }
  const cliIssues = validateCliArgs(cli);
  if (cliIssues.length)
    throw new ConfigurationError(cliIssues, 'command-line arguments');
  let config = merge(DEFAULTS as ConfigValue, fileConfig) as ValidatorConfig;

  const direct = {
    docsRoot: cli.docsRoot,
    apiBaseUrl: cli.apiBaseUrl,
    outputDir: cli.outputDir,
    postmanCollection: cli.postmanCollection,
    dryRun: cli.dryRun,
    maxPages: cli.maxPages,
    pages: cli.allSite ? [] : cli.pages,
    openapiOutput: cli.openapiOutput ? { enabled: true } : undefined,
  };
  config = merge(
    config as ConfigValue,
    Object.fromEntries(
      Object.entries(direct).filter(([, v]) => v !== undefined),
    ) as ConfigValue,
  ) as ValidatorConfig;
  const unresolvedCredentials: string[] = [];
  config = pruneEmptyAuth(
    interpolate(config as ConfigValue, process.env, (at, name) => {
      if (at === 'auth' || at.startsWith('auth.'))
        unresolvedCredentials.push(
          `${at} references unset environment variable ${name}`,
        );
    }) as ValidatorConfig,
  );

  // Precedence: built-in defaults < selected profiles < configuration file < command line.
  // Source order never implies evidence authority; that belongs to reconciliation policies.
  const profiles = createProfileRegistry(config.profiles);
  const issues = [
    ...profiles.issues,
    ...validateProfiles(profiles.registry, config.profiles),
    ...planningPatternIssues(config.planning?.concretePathSegmentPatterns),
  ];
  // Plugins load only from explicit configuration, and before sources resolve, so plugin source
  // kinds and adapters validate like built-ins and incompatible plugins fail before any network use.
  const loaded = await loadPlugins((config.plugins ?? []) as PluginConfig[]);
  const extensions = createExtensionRegistry(loaded.plugins);
  issues.push(...loaded.issues, ...extensions.issues);
  const pluginAuthenticationProviders = extensions.registry
    .names('authentication-provider')
    .filter(
      (name) =>
        !BUILT_IN_EXTENSION_NAMES['authentication-provider'].includes(name),
    );
  issues.push(
    ...validateAuthenticationConfiguration(
      config.auth,
      pluginAuthenticationProviders,
    ),
  );
  issues.push(
    ...validateAcceptanceConfiguration(
      config.acceptance,
      extensions.registry.names('acceptance-classifier'),
    ),
  );
  const resolution = await resolveSources({
    config,
    fileConfig:
      fileConfig && typeof fileConfig === 'object' && !Array.isArray(fileConfig)
        ? (fileConfig as Record<string, unknown>)
        : {},
    cli,
    profiles: profiles.registry,
    extensions: extensions.registry,
  });
  issues.push(...resolution.issues);
  // Reconciliation policy is validated on its own; it may name any declared source, selected or not.
  const declaredSourceIds = (
    Array.isArray(config.sources)
      ? (config.sources as SourceConfig[])
      : legacySources(config)
  ).map((source) => source.id);
  issues.push(
    ...validateReconciliationConfiguration(
      config.reconciliation,
      declaredSourceIds,
    ),
  );
  issues.push(...validateReadinessConfiguration(config.readiness));
  if (issues.length)
    throw new ConfigurationError(
      issues,
      configPath ? `configuration file ${configPath}` : 'configuration',
    );
  if (!config.apiBaseUrl && !config.dryRun)
    throw new Error(
      'Missing apiBaseUrl. Provide --api or set apiBaseUrl, or use --dry-run.',
    );

  const primaryDocumentation = resolution.sources.find(isHtmlSource);
  config.docsRoot = primaryDocumentation?.location ?? null;
  config.pages = primaryDocumentation?.pages ?? [];
  config.postmanCollection =
    resolution.sources.find((source) => source.kind === 'collection/postman')
      ?.location ?? null;
  if (config.apiBaseUrl)
    config.apiBaseUrl = new URL(config.apiBaseUrl).toString();
  config.outputDir = path.resolve(config.outputDir);
  config.sources = resolution.sources;
  config.referencedSources = resolution.referencedSources;
  config.extensions = extensions.registry;
  config.auth = resolveAuthentication(config.auth);
  // An unset variable is an unresolved credential, not a deliberately empty one, so execution is blocked.
  if (unresolvedCredentials.length)
    config.unresolvedCredentials = [...new Set(unresolvedCredentials)];
  return config as ResolvedValidatorConfig;
}

function validateCliArgs(cli: CliArgs): ConfigurationIssue[] {
  const issues: ConfigurationIssue[] = [];
  if (
    cli.maxPages !== undefined &&
    (!Number.isInteger(cli.maxPages) || cli.maxPages < 1)
  ) {
    issues.push({ path: '--max-pages', message: 'must be a positive integer' });
  }
  for (const [flag, value] of [
    ['--docs', cli.docsRoot],
    ['--api', cli.apiBaseUrl],
  ] as const) {
    if (value === undefined) continue;
    try {
      new URL(value);
    } catch {
      issues.push({
        path: flag,
        message: `must be an absolute URL, received "${value}"`,
      });
    }
  }
  return issues;
}

const CLI_FLAGS = [
  '--config',
  '--docs',
  '--api',
  '--out',
  '--postman',
  '--env',
  '--max-pages',
  '--page',
  '--all',
  '--source',
  '--report',
  '--save-fixtures',
  '--dry-run',
  '--openapi-output',
  '--version',
  '--help',
];

/** A user mistake on the command line, reported like a configuration error rather than as a crash. */
function argumentError(
  path: string,
  message: string,
  suggestion = 'Run with --help to list every option',
): ConfigurationError {
  return new ConfigurationError(
    [{ path, message, suggestion }],
    'command-line arguments',
  );
}

export function parseArgs(argv: string[]): CliArgs {
  const out: CliArgs = {};
  const take = (i: number): string => {
    if (i + 1 >= argv.length) throw argumentError(argv[i], 'requires a value');
    return argv[i + 1];
  };

  let start = 0;
  if (argv[0] === 'inspect' || argv[0] === 'validate') {
    out.command = argv[0];
    start = 1;
  }
  for (let i = start; i < argv.length; i++) {
    const arg = argv[i];
    switch (arg) {
      case '--config':
        out.configPath = take(i++);
        break;
      case '--docs':
        out.docsRoot = take(i++);
        break;
      case '--api':
        out.apiBaseUrl = take(i++);
        break;
      case '--out':
        out.outputDir = take(i++);
        break;
      case '--postman':
        out.postmanCollection = take(i++);
        break;
      case '--env':
        out.envFile = take(i++);
        break;
      case '--max-pages':
        out.maxPages = Number(take(i++));
        break;
      case '--page':
        (out.pages ??= []).push(take(i++));
        break;
      case '--all':
        out.allSite = true;
        out.pages = [];
        break;
      case '--source':
        (out.sourceIds ??= []).push(take(i++));
        break;
      case '--report':
        out.reportPath = take(i++);
        break;
      case '--save-fixtures':
        out.fixturesDir = take(i++);
        break;
      case '--dry-run':
        out.dryRun = true;
        break;
      case '--openapi-output':
        out.openapiOutput = true;
        break;
      case '--version':
        out.version = true;
        break;
      case '--help':
        out.help = true;
        break;
      default: {
        const closest = arg.startsWith('-')
          ? closestName(`--${arg.replace(/^-+/, '')}`, CLI_FLAGS)
          : undefined;
        throw argumentError(
          arg,
          'unknown argument',
          closest
            ? `Did you mean "${closest}"? Run with --help to list every option`
            : undefined,
        );
      }
    }
  }
  if ((out.reportPath || out.fixturesDir) && out.command !== 'inspect')
    throw argumentError(
      out.reportPath ? '--report' : '--save-fixtures',
      'is only available with the inspect command',
      'Use: inspect --config <file> --report <file>',
    );
  return out;
}

export const HELP = `
API Documentation Validator

Usage:
  api-doc-validator --config validator.config.json
  api-doc-validator --docs https://docs.example.test/ --api https://api.example.test/
  api-doc-validator inspect --config validator.config.json [--page <url>] [--report inspection.json] [--save-fixtures fixtures/]

Commands:
  validate (default)    Extract, plan, execute, and write the validation package
  inspect               Read-only: explain what extraction recognized; never calls the API

Options:
  --config <file>       JSON config file
  --docs <url>          Documentation root URL
  --api <url>           Runtime API base URL
  --out <dir>           Output directory (default: validation-output)
  --postman <file>      Optional Postman collection JSON
  --env <file>          Environment file; must exist (default: .env, if present)
  --max-pages <number>  Crawl page limit
  --page <url-or-path>   Analyze only this documentation page; repeatable
  --all                  Force whole-site crawl even if config contains pages
  --source <id>          Use only this configured source; repeatable
  --dry-run             Read sources and plan requests; do not call the API
  --openapi-output      Also write the candidate OpenAPI package under openapi/
  --report <file>       inspect: write the machine-readable inspection report
  --save-fixtures <dir> inspect: write sanitized page fixtures for issue reports
  --version             Print the validator version and exit
  --help                Show this help
`;
