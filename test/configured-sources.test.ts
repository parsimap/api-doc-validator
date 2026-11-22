import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { loadConfig, parseArgs } from '../src/config.js';
import {
  ConfigurationError,
  type ConfigurationIssue,
} from '../src/configuration/model.js';
import {
  createProfileRegistry,
  mergeHtmlSettings,
} from '../src/configuration/profiles.js';
import { EvidenceLedger } from '../src/evidence/ledger.js';
import { registerConfiguredSources } from '../src/acquisition.js';
import { createDefaultProviderRegistry } from '../src/sources/default-registry.js';
import { semanticHtmlAdapter } from '../src/sources/documentation-adapters/semantic-html.js';
import { configuredSourceIdFor } from '../src/sources/configured.js';
import { validateCoreArtifactReferences } from '../src/output/core-artifacts.js';
import type { CliArgs } from '../src/types.js';

interface TestContext {
  after: (fn: () => Promise<void>) => void;
}

async function workspace(t: TestContext): Promise<string> {
  const dir = await fs.mkdtemp(
    path.join(os.tmpdir(), 'doc-validator-sources-'),
  );
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  await fs.writeFile(
    path.join(dir, 'collection.json'),
    JSON.stringify({ info: { name: 'Fixture' }, item: [] }),
  );
  return dir;
}

async function load(t: TestContext, value: unknown, cli: CliArgs = {}) {
  const dir = await workspace(t);
  const file = path.join(dir, 'validator.config.json');
  const resolved = JSON.parse(
    JSON.stringify(value).replaceAll('$DIR', dir.replaceAll('\\', '/')),
  );
  await fs.writeFile(file, JSON.stringify({ dryRun: true, ...resolved }));
  return loadConfig(file, { envFile: os.devNull, ...cli });
}

async function issuesOf(
  promise: Promise<unknown>,
): Promise<ConfigurationIssue[]> {
  try {
    await promise;
  } catch (error) {
    assert.ok(error instanceof ConfigurationError, String(error));
    return error.issues;
  }
  assert.fail('expected configuration to be rejected');
}

test('legacy top-level fields are synthesized into configured sources', async (t) => {
  const config = await load(t, {
    docsRoot: 'https://docs.example.test/',
    pages: ['/a'],
    postmanCollection: '$DIR/collection.json',
  });
  assert.deepEqual(
    config.sources.map((source) => [source.id, source.kind, source.legacy]),
    [
      ['documentation', 'documentation/html', true],
      ['postman-collection', 'collection/postman', true],
    ],
  );
  assert.deepEqual(config.sources[0].pages, ['https://docs.example.test/a']);
  assert.equal(config.docsRoot, 'https://docs.example.test/');
  assert.equal(config.postmanCollection, config.sources[1].location);
});

test('any number of sources register, including repeated kinds with distinct revisions and environments', async (t) => {
  const config = await load(t, {
    sources: [
      {
        id: 'docs-a',
        kind: 'documentation/html',
        location: 'https://docs.example.test/v1/',
        revision: 'release-a',
        environment: 'staging',
      },
      {
        id: 'docs-b',
        kind: 'documentation/html',
        location: 'https://docs.example.test/v2/',
        revision: 'release-b',
        lineage: [{ relation: 'supersedes', sourceId: 'docs-a' }],
      },
      {
        id: 'collection',
        kind: 'collection/postman',
        location: '$DIR/collection.json',
        revision: 'export-1',
      },
    ],
  });
  assert.deepEqual(
    config.sources.map((source) => source.id),
    ['docs-a', 'docs-b', 'collection'],
  );
  assert.equal(config.docsRoot, 'https://docs.example.test/v1/');
  assert.equal(config.sources[1].lineage?.[0].sourceId, 'docs-a');
});

test('source definitions are validated before acquisition', async (t) => {
  const issues = await issuesOf(
    load(t, {
      sources: [
        {
          id: 'dup',
          kind: 'documentation/html',
          location: 'https://docs.example.test/',
        },
        { id: 'dup', kind: 'documentation/html', location: 'not-a-url' },
        { id: 'unknown', kind: 'traffic/har', location: '$DIR/x.har' },
        {
          id: 'wrong-provider',
          kind: 'collection/postman',
          location: '$DIR/collection.json',
          provider: 'html-documentation',
        },
        {
          id: 'html-on-file',
          kind: 'collection/postman',
          location: '$DIR/collection.json',
          profile: 'generic',
        },
        {
          id: 'missing-file',
          kind: 'collection/postman',
          location: '$DIR/absent.json',
        },
        {
          id: 'bad-lineage',
          kind: 'documentation/html',
          location: 'https://docs.example.test/',
          lineage: [{ relation: 'supersedes', sourceId: 'ghost' }],
        },
        {
          id: 'bad-adapter',
          kind: 'documentation/html',
          location: 'https://docs.example.test/',
          adapter: 'nope',
        },
      ],
    }),
  );
  const messages = issues.map((issue) => `${issue.path}: ${issue.message}`);
  for (const expected of [
    /sources\.1\.id: Duplicate source ID "dup"/,
    /sources\.1\.location: Documentation location must be an absolute/,
    /sources\.2\.kind: No provider is registered for source kind "traffic\/har"/,
    /sources\.3\.provider: Provider "html-documentation" cannot handle/,
    /sources\.4\.profile: "profile" applies only to documentation\/html sources/,
    /sources\.5\.location: Source file does not exist/,
    /sources\.6\.lineage\.0\.sourceId: Lineage references unknown source "ghost"/,
    /sources\.7\.adapter: Unknown documentation adapter "nope"/,
  ])
    assert.ok(
      messages.some((message) => expected.test(message)),
      `missing ${expected}\n${messages.join('\n')}`,
    );
});

test('source file checks distinguish unreadable files from missing paths', async (t) => {
  const stat = fs.stat.bind(fs);
  t.mock.method(fs, 'stat', async (file: Parameters<typeof fs.stat>[0]) => {
    if (String(file).endsWith('blocked.json')) {
      throw Object.assign(new Error('access denied'), { code: 'EACCES' });
    }
    return stat(file);
  });

  const issues = await issuesOf(
    load(t, {
      sources: [
        {
          id: 'blocked',
          kind: 'collection/postman',
          location: '$DIR/blocked.json',
        },
      ],
    }),
  );

  assert.match(issues[0].message, /could not be read \(EACCES\)/);
  assert.doesNotMatch(issues[0].message, /does not exist/);
});

test('conflicting legacy and configured source modes fail early', async (t) => {
  const fileIssues = await issuesOf(
    load(t, {
      docsRoot: 'https://docs.example.test/',
      sources: [
        {
          id: 'docs',
          kind: 'documentation/html',
          location: 'https://docs.example.test/',
        },
      ],
    }),
  );
  assert.match(fileIssues[0].message, /cannot be combined with "sources"/);
  const cliIssues = await issuesOf(
    load(
      t,
      {
        sources: [
          {
            id: 'docs',
            kind: 'documentation/html',
            location: 'https://docs.example.test/',
          },
        ],
      },
      { docsRoot: 'https://other.example.test/' },
    ),
  );
  assert.equal(cliIssues[0].path, '--docs');
});

test('command-line overrides apply to selected sources after file configuration', async (t) => {
  const sources = [
    {
      id: 'docs-a',
      kind: 'documentation/html',
      location: 'https://docs.example.test/a/',
      maxPages: 5,
    },
    {
      id: 'docs-b',
      kind: 'documentation/html',
      location: 'https://docs.example.test/b/',
    },
  ];
  const ambiguous = await issuesOf(
    load(t, { sources }, parseArgs(['--page', 'one'])),
  );
  assert.equal(ambiguous[0].path, '--page');
  const selected = await load(
    t,
    { sources },
    parseArgs(['--source', 'docs-b', '--page', 'one', '--max-pages', '3']),
  );
  assert.deepEqual(
    selected.sources.map((source) => source.id),
    ['docs-b'],
  );
  assert.deepEqual(selected.sources[0].pages, [
    'https://docs.example.test/b/one',
  ]);
  assert.equal(selected.sources[0].maxPages, 3);
  const unknown = await issuesOf(
    load(t, { sources }, parseArgs(['--source', 'docs-c'])),
  );
  assert.match(unknown[0].suggestion ?? '', /docs-a|docs-b/);
});

test('profiles layer under source settings: built-in defaults < profile < source configuration', async (t) => {
  const config = await load(t, {
    profiles: {
      house: {
        html: {
          contentSelector: 'article',
          ignoreSelectors: ['nav'],
          headings: { request: ['Inputs'] },
        },
      },
      'house-v2': {
        extends: 'house',
        html: { endpointSelector: '.op', headings: { request: ['Arguments'] } },
      },
    },
    sources: [
      {
        id: 'docs',
        kind: 'documentation/html',
        location: 'https://docs.example.test/',
        profile: 'house-v2',
        html: {
          contentSelector: 'main article',
          ignoreSelectors: ['.sidebar'],
        },
      },
    ],
  });
  const [source] = config.sources;
  assert.deepEqual(source.profileChain, ['house', 'house-v2']);
  assert.deepEqual(source.htmlSettings, {
    contentSelector: 'main article',
    endpointSelector: '.op',
    ignoreSelectors: ['nav', '.sidebar'],
    headings: { request: ['Inputs', 'Arguments'] },
  });
});

test('missing, cyclic, reserved, and malformed profiles fail with actionable messages', async (t) => {
  const issues = await issuesOf(
    load(t, {
      profiles: {
        generic: { html: {} },
        loop: { extends: 'loop2', html: {} },
        loop2: { extends: 'loop', html: {} },
        broken: { html: { contentSelector: 'div[' } },
      },
      sources: [
        {
          id: 'docs',
          kind: 'documentation/html',
          location: 'https://docs.example.test/',
          profile: 'genric',
          html: { ignoreSelectors: ['a[href'] },
        },
      ],
    }),
  );
  const messages = issues.map(
    (issue) => `${issue.path}: ${issue.message} ${issue.suggestion ?? ''}`,
  );
  assert.ok(
    messages.some((message) => /profiles\.generic: .*reserved/.test(message)),
  );
  assert.ok(messages.some((message) => /cycle/.test(message)));
  assert.ok(
    messages.some((message) =>
      /profiles\.broken\.html\.contentSelector: Invalid CSS selector/.test(
        message,
      ),
    ),
  );
  assert.ok(
    messages.some((message) =>
      /sources\.0\.profile: Unknown profile "genric".*Did you mean "generic"/.test(
        message,
      ),
    ),
  );
  assert.ok(
    messages.some((message) =>
      /sources\.0\.html\.ignoreSelectors\.0: Invalid CSS selector/.test(
        message,
      ),
    ),
  );
});

test('an invalid regular-expression crawl filter fails instead of silently matching nothing', async (t) => {
  const legacy = await issuesOf(
    load(t, {
      docsRoot: 'https://docs.example.test/',
      deny: ['/admin(\\/logout/'],
    }),
  );
  assert.deepEqual(
    legacy.map((issue) => issue.path),
    ['deny.0'],
  );
  assert.match(
    legacy[0].message,
    /^Invalid regular expression \/admin\(\\\/logout\/: /,
  );
  assert.match(legacy[0].suggestion ?? '', /remove the surrounding slashes/);

  const configured = await issuesOf(
    load(t, {
      sources: [
        {
          id: 'docs',
          kind: 'documentation/html',
          location: 'https://docs.example.test/',
          allow: ['/\\/v[12]\\//', '/plain/text'],
          deny: ['/[unclosed/'],
        },
      ],
    }),
  );
  assert.deepEqual(
    configured.map((issue) => issue.path),
    ['sources.0.deny.0'],
  );
});

test('a malformed Postman collection fails with configuration, before any network activity', async (t) => {
  const dir = await workspace(t);
  await fs.writeFile(
    path.join(dir, 'broken.json'),
    JSON.stringify({ item: {} }),
  );
  await fs.writeFile(path.join(dir, 'not-json.json'), '{');
  const file = path.join(dir, 'validator.config.json');
  await fs.writeFile(
    file,
    JSON.stringify({
      dryRun: true,
      sources: [
        {
          id: 'broken',
          kind: 'collection/postman',
          location: path.join(dir, 'broken.json'),
        },
        {
          id: 'not-json',
          kind: 'collection/postman',
          location: path.join(dir, 'not-json.json'),
        },
      ],
    }),
  );
  const issues = await issuesOf(loadConfig(file, { envFile: os.devNull }));
  assert.deepEqual(
    issues.map((issue) => issue.path),
    ['sources.0.location', 'sources.1.location'],
  );
  assert.match(
    issues[0].message,
    /^Postman collection .*broken\.json is invalid: item must be an array$/,
  );
  assert.match(
    issues[1].message,
    /^Postman collection .*not-json\.json is invalid: not readable JSON/,
  );
});

test('valid regular-expression and plain-text crawl filters load unchanged', async (t) => {
  const config = await load(t, {
    docsRoot: 'https://docs.example.test/',
    allow: ['/\\/v[12]\\//', 'reference'],
    deny: ['/logout/'],
  });
  assert.deepEqual(config.sources[0].allow, ['/\\/v[12]\\//', 'reference']);
  assert.deepEqual(config.sources[0].deny, ['/logout/']);
});

test('aliases accumulate while selectors are replaced when settings are layered', () => {
  assert.deepEqual(
    mergeHtmlSettings(
      {
        contentSelector: 'main',
        tableColumns: { name: ['Field'] },
        selectors: {
          sections: { request: '.request' },
          columns: { parameters: { name: 'th.name' } },
        },
        attributes: { method: 'data-verb' },
      },
      {
        contentSelector: 'article',
        tableColumns: { name: ['Key'], type: ['Kind'] },
        selectors: {
          sections: { request: '.inputs', responseSchema: '.response' },
          columns: { parameters: { type: 'th.type' } },
        },
        attributes: { path: 'data-route' },
      },
    ),
    {
      contentSelector: 'article',
      tableColumns: { name: ['Field', 'Key'], type: ['Kind'] },
      selectors: {
        sections: { request: '.inputs', responseSchema: '.response' },
        columns: {
          parameters: { name: 'th.name', type: 'th.type' },
        },
      },
      attributes: { method: 'data-verb', path: 'data-route' },
    },
  );
  assert.equal(createProfileRegistry().issues.length, 0);
});

test('page snapshots link to a stable configured source descriptor', async () => {
  const configuredSource = {
    id: 'docs-a',
    label: 'Docs release A',
    environment: 'staging',
  };
  const result = await semanticHtmlAdapter.extract(
    {
      url: 'https://docs.example.test/item',
      html: '<main><h1>Item</h1><pre>GET https://api.example.test/item?a=1</pre></main>',
    },
    {
      capturedAt: '2026-01-01T00:00:00.000Z',
      provider: { name: 'html-documentation', version: '1.0.0' },
      configuredSource,
    },
  );
  assert.deepEqual(result.source.lineage, [
    { relation: 'member-of', sourceId: 'docs-a' },
  ]);
  assert.equal(result.source.label, 'Docs release A');
  assert.deepEqual(result.source.scope, { environment: 'staging' });

  const ledger = new EvidenceLedger();
  ledger.addProviderResult(result);
  registerConfiguredSources(
    ledger,
    [
      {
        id: 'docs-a',
        kind: 'documentation/html',
        location: 'https://docs.example.test/',
        configuredLocation: 'https://docs.example.test/',
        provider: 'html-documentation',
        label: 'Docs release A',
        revision: 'release-a',
        environment: 'staging',
      },
    ],
    createDefaultProviderRegistry(),
    '2026-01-01T00:00:00.000Z',
  );
  const sources = ledger.snapshot().sources;
  const root = sources.find((source) => source.id === 'docs-a');
  assert.deepEqual(root?.revision, { kind: 'label', value: 'release-a' });
  assert.equal(root?.provider.name, 'html-documentation');
  assert.equal(
    configuredSourceIdFor(
      result.source.id,
      new Map(sources.map((source) => [source.id, source])),
    ),
    'docs-a',
  );
});

test('selecting sources keeps their lineage ancestors registered without acquiring them', async (t) => {
  const config = await load(
    t,
    {
      sources: [
        {
          id: 'docs-0',
          kind: 'documentation/html',
          location: 'https://docs.example.test/v0/',
        },
        {
          id: 'docs-a',
          kind: 'documentation/html',
          location: 'https://docs.example.test/v1/',
          revision: 'release-a',
          lineage: [{ relation: 'supersedes', sourceId: 'docs-0' }],
        },
        {
          id: 'docs-b',
          kind: 'documentation/html',
          location: 'https://docs.example.test/v2/',
          lineage: [{ relation: 'supersedes', sourceId: 'docs-a' }],
        },
        {
          id: 'unrelated',
          kind: 'documentation/html',
          location: 'https://docs.example.test/other/',
        },
      ],
    },
    parseArgs(['--source', 'docs-b']),
  );
  assert.deepEqual(
    config.sources.map((source) => source.id),
    ['docs-b'],
  );
  assert.deepEqual(
    config.referencedSources
      ?.map((source) => [source.id, source.acquired])
      .sort(),
    [
      ['docs-0', false],
      ['docs-a', false],
    ],
  );

  const ledger = new EvidenceLedger();
  registerConfiguredSources(
    ledger,
    [...config.sources, ...(config.referencedSources ?? [])],
    createDefaultProviderRegistry(),
    '2026-01-01T00:00:00.000Z',
  );
  const registered = new Map(
    ledger.snapshot().sources.map((source) => [source.id, source]),
  );
  assert.deepEqual(registered.get('docs-0')?.revision, {
    kind: 'not-acquired',
    value: 'excluded-by-source-selection',
  });
  assert.deepEqual(registered.get('docs-a')?.revision, {
    kind: 'label',
    value: 'release-a',
  });
  for (const source of registered.values()) {
    for (const lineage of source.lineage ?? [])
      assert.ok(
        registered.has(lineage.sourceId),
        `${source.id} -> ${lineage.sourceId}`,
      );
  }
});

test('dangling source lineage fails core artifact reference integrity', () => {
  const issues = validateCoreArtifactReferences({
    ledger: {
      schemaVersion: '1.0.0',
      sources: [
        {
          schemaVersion: '1.2.0',
          id: 'docs-b',
          kind: 'documentation/html',
          locator: 'https://docs.example.test/',
          revision: { kind: 'label', value: 'b' },
          capturedAt: '2026-01-01T00:00:00.000Z',
          provider: { name: 'html-documentation', version: '1.0.0' },
          lineage: [{ relation: 'supersedes', sourceId: 'docs-a' }],
        },
      ],
      evidence: [],
    },
    claimGroups: [],
    sourceConflicts: [],
    operationSetConflicts: [],
    planningContracts: [],
  });
  assert.deepEqual(
    issues.map((issue) => [issue.artifact, issue.reference]),
    [['sources.json', 'docs-a']],
  );
});

test('registers OpenAPI documents from files or URLs with scoped import settings', async (t) => {
  const config = await load(t, {
    sources: [
      {
        id: 'spec-file',
        kind: 'openapi/document',
        location: '$DIR/collection.json',
        openapi: { pathPrefix: 'none', references: { external: 'none' } },
      },
      {
        id: 'spec-remote',
        kind: 'openapi/document',
        location: 'https://specs.example.test/openapi.yaml',
      },
      {
        id: 'docs',
        kind: 'documentation/html',
        location: 'https://docs.example.test/',
        openapiDiscovery: { allow: ['https://specs.example.test/'] },
      },
    ],
  });
  assert.deepEqual(
    config.sources.map((source) => [source.id, source.provider]),
    [
      ['spec-file', 'openapi-document'],
      ['spec-remote', 'openapi-document'],
      ['docs', 'html-documentation'],
    ],
  );
  assert.equal(
    config.sources[1].location,
    'https://specs.example.test/openapi.yaml',
  );

  const issues = await issuesOf(
    load(t, {
      sources: [
        {
          id: 'collection',
          kind: 'collection/postman',
          location: '$DIR/collection.json',
          openapi: { pathPrefix: 'none' },
        },
        {
          id: 'spec',
          kind: 'openapi/document',
          location: '$DIR/collection.json',
          openapiDiscovery: { enabled: false },
        },
      ],
    }),
  );
  assert.ok(issues.some((issue) => issue.path === 'sources.0.openapi'));
  assert.ok(
    issues.some((issue) => issue.path === 'sources.1.openapiDiscovery'),
  );
  const shapeIssues = await issuesOf(
    load(t, {
      sources: [
        {
          id: 'bad-prefix',
          kind: 'openapi/document',
          location: '$DIR/collection.json',
          openapi: { pathPrefix: 'v1' },
        },
      ],
    }),
  );
  assert.ok(
    shapeIssues.some((issue) =>
      issue.path.startsWith('sources.0.openapi.pathPrefix'),
    ),
  );
});
