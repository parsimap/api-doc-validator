import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  BUILT_IN_PROFILES,
  detectProfiles,
  validateHtmlSettings,
} from '../src/configuration/profiles.js';
import { semanticHtmlAdapter } from '../src/sources/documentation-adapters/semantic-html.js';
import type { HtmlExtractionSettings } from '../src/configuration/model.js';
import type { DocumentationContract } from '../src/types.js';

const fixtureRoot = path.resolve('test', 'fixtures', 'profiles');

async function fixture(
  profile: string,
  name: string,
): Promise<{ url: string; html: string }> {
  return {
    url: `https://docs.example.test/${name}`,
    html: await fs.readFile(
      path.join(fixtureRoot, profile, `${name}.html`),
      'utf8',
    ),
  };
}

async function extract(
  page: { url: string; html: string },
  htmlSettings?: HtmlExtractionSettings,
) {
  return semanticHtmlAdapter.extract(page, {
    capturedAt: '2026-01-01T00:00:00.000Z',
    provider: { name: 'html-documentation', version: '1.0.0' },
    htmlSettings,
  });
}

async function single(
  page: { url: string; html: string },
  htmlSettings?: HtmlExtractionSettings,
): Promise<DocumentationContract> {
  const result = await extract(page, htmlSettings);
  assert.equal(result.operationCandidates.length, 1);
  return result.operationCandidates[0].contract;
}

function parameterSummary(contract: DocumentationContract) {
  return contract.parameters.map((parameter) => ({
    name: parameter.name,
    location: parameter.location,
    type: parameter.type,
    required: parameter.required,
    ...(parameter.default !== undefined ? { default: parameter.default } : {}),
    ...(parameter.allowedValues
      ? { allowedValues: parameter.allowedValues }
      : {}),
  }));
}

function fieldSummary(contract: DocumentationContract) {
  return contract.documentedResponseFields.map((field) => [
    field.path,
    field.pathConfidence,
    field.type,
  ]);
}

function statuses(contract: DocumentationContract) {
  const completeness = contract.sourceCompleteness as Record<
    string,
    { status: string }
  >;
  return {
    parameters: completeness.parameters.status,
    responses: completeness.responses.status,
  };
}

test('every shipped profile except generic has sanitized fixtures and valid settings', async () => {
  const directories = new Set(await fs.readdir(fixtureRoot));
  for (const [name, profile] of Object.entries(BUILT_IN_PROFILES)) {
    assert.ok(directories.has(name), `missing fixtures for profile ${name}`);
    assert.deepEqual(
      validateHtmlSettings(profile.html, `profiles.${name}.html`),
      [],
    );
  }
  for (const directory of directories) {
    for (const file of await fs.readdir(path.join(fixtureRoot, directory))) {
      const html = await fs.readFile(
        path.join(fixtureRoot, directory, file),
        'utf8',
      );
      const hosts = [...html.matchAll(/https?:\/\/([^/"'\s<>]+)/g)].map(
        (match) => match[1],
      );
      for (const host of hosts)
        assert.match(
          host,
          /(?:^|\.)example\.test$/,
          `${directory}/${file} references non-sanitized host ${host}`,
        );
      assert.doesNotMatch(
        html,
        /<script\b/i,
        `${directory}/${file} contains script content`,
      );
    }
  }
});

test('docusaurus profile extracts a clean contract and drops navigation and anchors', async () => {
  const page = await fixture('docusaurus', 'list-widgets');
  const contract = await single(page, BUILT_IN_PROFILES.docusaurus.html);
  assert.equal(contract.service, 'List widgets');
  assert.deepEqual(
    contract.endpoint && [contract.endpoint.method, contract.endpoint.path],
    ['GET', '/v1/widgets'],
  );
  assert.deepEqual(parameterSummary(contract), [
    { name: 'key', location: 'query', type: 'string', required: true },
    {
      name: 'limit',
      location: 'query',
      type: 'integer',
      required: false,
      default: 20,
    },
    {
      name: 'sort',
      location: 'query',
      type: 'string',
      required: false,
      allowedValues: ['name', 'created'],
    },
  ]);
  assert.deepEqual(
    contract.sampleRequests.map((request) => request.url),
    ['https://api.example.test/v1/widgets?key=YOUR_API_KEY&limit=10&sort=name'],
  );
  assert.deepEqual(
    contract.sampleResponses.map((response) => response.value),
    [{ status: 'OK', widgets: [{ id: 1, name: 'Sprocket' }] }],
  );
  assert.deepEqual(fieldSummary(contract), [
    ['status', 'structural-root', 'string'],
    ['widgets', 'structural-root', 'array'],
    ['widgets.id', 'structural-parent', 'integer'],
    ['widgets.name', 'structural-parent', 'string'],
  ]);
  assert.deepEqual(statuses(contract), {
    parameters: 'complete',
    responses: 'complete',
  });
  assert.deepEqual(contract.referencedUrls, [
    'https://api.example.test/v1/widgets?key=YOUR_API_KEY&limit=10&sort=name',
  ]);

  // Without the profile, sidebar tables leak in and anchor characters hide the response schema.
  const generic = await single(page);
  assert.ok(
    generic.parameters.some((parameter) => parameter.name === 'sidebar_plan'),
  );
  assert.equal(generic.documentedResponseFields.length, 0);
});

test('mkdocs-material profile extracts explicit response paths and ignores sidebars', async () => {
  const page = await fixture('mkdocs-material', 'get-invoice');
  const contract = await single(
    page,
    BUILT_IN_PROFILES['mkdocs-material'].html,
  );
  assert.equal(contract.service, 'Get invoice');
  assert.deepEqual(
    contract.endpoint && [contract.endpoint.method, contract.endpoint.path],
    ['GET', '/v2/invoices/{invoice_id}'],
  );
  assert.deepEqual(parameterSummary(contract), [
    { name: 'invoice_id', location: 'path', type: 'string', required: true },
    {
      name: 'expand',
      location: 'query',
      type: 'string',
      required: false,
      allowedValues: ['lines', 'payments'],
    },
  ]);
  assert.equal(contract.sampleResponses.length, 1);
  assert.deepEqual(fieldSummary(contract), [
    ['status', 'explicit', 'string'],
    ['invoice.id', 'explicit', 'string'],
    ['invoice.lines', 'explicit', 'array'],
    ['invoice.lines[].amount', 'explicit', 'number'],
  ]);
  assert.deepEqual(statuses(contract), {
    parameters: 'complete',
    responses: 'complete',
  });
  assert.equal(
    contract.parameters.some((parameter) =>
      ['$.status', 'status', 'amount'].includes(parameter.name),
    ),
    false,
  );

  const generic = await single(page);
  assert.ok(
    generic.parameters.some((parameter) => parameter.name === 'free_tier'),
  );
});

test('gitbook profile extracts the page and excludes navigation, outline, and footer', async () => {
  const page = await fixture('gitbook', 'search-places');
  const contract = await single(page, BUILT_IN_PROFILES.gitbook.html);
  assert.equal(contract.service, 'Search places');
  assert.deepEqual(
    contract.endpoint && [contract.endpoint.method, contract.endpoint.path],
    ['GET', '/v1/places/search'],
  );
  assert.deepEqual(parameterSummary(contract), [
    { name: 'api_key', location: 'query', type: 'string', required: true },
    { name: 'q', location: 'query', type: 'string', required: true },
    {
      name: 'limit',
      location: 'query',
      type: 'integer',
      required: false,
      default: 10,
    },
  ]);
  assert.deepEqual(fieldSummary(contract), [
    ['status', 'structural-root', 'string'],
    ['results', 'structural-root', 'array'],
    ['results.title', 'structural-parent', 'string'],
    ['results.distance', 'structural-parent', 'number'],
  ]);
  assert.deepEqual(statuses(contract), {
    parameters: 'complete',
    responses: 'complete',
  });

  const generic = await single(page);
  assert.ok(
    generic.parameters.some((parameter) => parameter.name === 'sidebar_region'),
  );
});

test('GitBook OpenAPI blocks yield block-local structured operation contracts', async () => {
  const result = await extract(
    await fixture('gitbook', 'openapi-reference'),
    BUILT_IN_PROFILES.gitbook.html,
  );
  assert.deepEqual(
    result.operationCandidates.map((candidate) => candidate.id),
    ['operation:get:/v1/items', 'operation:get:/v1/items/{itemId}'],
  );
  const [list, get] = result.operationCandidates.map(
    (candidate) => candidate.contract,
  );
  assert.deepEqual(parameterSummary(list), [
    {
      name: 'limit',
      location: 'query',
      type: 'integer',
      required: false,
    },
  ]);
  assert.deepEqual(fieldSummary(list), [
    ['items[]', 'explicit', 'array'],
    ['items[].id', 'explicit', 'string'],
  ]);
  assert.deepEqual(parameterSummary(get), [
    {
      name: 'itemId',
      location: 'path',
      type: 'string',
      required: true,
    },
  ]);
  assert.deepEqual(fieldSummary(get), [['id', 'explicit', 'string']]);
  assert.ok(
    result.diagnostics.some(
      (diagnostic) => diagnostic.code === 'MULTIPLE_ENDPOINT_BLOCKS',
    ),
  );
});

test('generic profile pages with endpoint blocks yield multiple operations without collision', async () => {
  const result = await extract(
    await fixture('generic', 'routes'),
    BUILT_IN_PROFILES.generic.html,
  );
  assert.deepEqual(
    result.operationCandidates.map((candidate) => candidate.id),
    ['operation:get:/v1/routes', 'operation:delete:/v1/routes/{route_id}'],
  );
  const deleteRoute = result.operationCandidates[1].contract;
  assert.deepEqual(parameterSummary(deleteRoute), [
    { name: 'route_id', location: 'path', type: 'string', required: true },
  ]);
  assert.equal(
    new Set(result.evidence.map((item) => item.id)).size,
    result.evidence.length,
  );
});

test('profile detection suggests the generator-specific profile and never guesses for plain HTML', async () => {
  assert.equal(
    detectProfiles((await fixture('docusaurus', 'list-widgets')).html)[0]
      ?.profile,
    'docusaurus',
  );
  assert.equal(
    detectProfiles((await fixture('mkdocs-material', 'get-invoice')).html)[0]
      ?.profile,
    'mkdocs-material',
  );
  assert.equal(
    detectProfiles((await fixture('gitbook', 'search-places')).html)[0]
      ?.profile,
    'gitbook',
  );
  assert.deepEqual(
    detectProfiles((await fixture('generic', 'routes')).html),
    [],
  );
});

test('profiles are inert structural settings and cannot upgrade completeness without matching evidence', async () => {
  const marker = '__apiDocValidatorProfileScriptExecuted';
  delete (globalThis as Record<string, unknown>)[marker];
  const result = await extract(
    {
      url: 'https://docs.example.test/inert-profile',
      html: `<html><head><meta name="generator" content="Docusaurus v3"></head><body>
      <script>globalThis.${marker} = true; document.body.innerHTML = '<pre>GET https://evil.example.test/admin</pre>';</script>
      <article><div class="theme-doc-markdown">
        <section data-method="GET" data-path="/v1/widgets"><h1>Widgets</h1>
          <pre>GET https://api.example.test/v1/widgets</pre>
          <h2>Inputs</h2><p>No recognized parameter structure.</p>
          <h2>Outputs</h2><p>No recognized response structure.</p>
        </section>
      </div></article>
    </body></html>`,
    },
    BUILT_IN_PROFILES.docusaurus.html,
  );

  assert.equal((globalThis as Record<string, unknown>)[marker], undefined);
  assert.equal(result.operationCandidates.length, 1);
  const contract = result.operationCandidates[0].contract;
  assert.deepEqual(
    contract.endpoint && [contract.endpoint.method, contract.endpoint.path],
    ['GET', '/v1/widgets'],
  );
  assert.doesNotMatch(JSON.stringify(contract), /evil\.example\.test/);
  assert.deepEqual(statuses(contract), {
    parameters: 'unavailable',
    responses: 'unavailable',
  });
  assert.equal(result.completeness, 'partial');
});

test('GitBook structured markup is read only through the selected structured-field readers (#180)', async () => {
  const page = await fixture('gitbook', 'openapi-reference');
  const ids = async (html: HtmlExtractionSettings) =>
    (await extract(page, html)).operationCandidates.map(
      (candidate) => candidate.id,
    );
  const expected = [
    'operation:get:/v1/items',
    'operation:get:/v1/items/{itemId}',
  ];
  // The default and the gitbook profile both select the reader.
  assert.deepEqual(BUILT_IN_PROFILES.gitbook.html.structuredFields, [
    'gitbook-openapi',
  ]);
  assert.deepEqual(await ids({}), expected);
  assert.deepEqual(await ids(BUILT_IN_PROFILES.gitbook.html), expected);
  // With no readers the GitBook blocks are not endpoint blocks and their schema markup is not read.
  const off = await extract(page, { structuredFields: [] });
  assert.notDeepEqual(
    off.operationCandidates.map((candidate) => candidate.id),
    expected,
  );
  assert.ok(
    off.operationCandidates.every(
      (candidate) =>
        !candidate.contract.parameters?.some((parameter) =>
          String(parameter.evidence?.source).startsWith('gitbook:'),
        ),
    ),
  );
  assert.equal(
    detectProfiles(page.html).some((match) => match.profile === 'gitbook'),
    true,
  );
});

test('renderer class names stay out of the generic extractor and segmenter (#180)', async () => {
  for (const file of [
    'src/extract.ts',
    'src/sources/documentation-adapters/semantic-html.ts',
  ]) {
    const source = await fs.readFile(path.resolve(file), 'utf8');
    assert.doesNotMatch(source, /\.openapi-|gitBook/, file);
  }
});
test('a selector profile reads a second structured renderer without an adapter (#180)', async () => {
  const page = await fixture('selector-profile', 'catalog');
  const settings: HtmlExtractionSettings = {
    structuredFields: [],
    structuredFieldSelectors: {
      endpoint: { container: '.operation', method: '.verb', path: '.route' },
      parameters: {
        row: '.input',
        name: '.name',
        type: '.type',
        location: '.location',
        required: '.required',
        description: '.doc',
        example: '.example',
      },
      responseFields: {
        row: '.property',
        name: '.name',
        type: '.type',
        optional: '.optional',
        example: '.example',
      },
    },
  };
  assert.deepEqual(validateHtmlSettings(settings, 'html'), []);
  const result = await extract(page, settings);
  assert.deepEqual(
    result.operationCandidates.map(({ id }) => id),
    ['operation:get:/catalog', 'operation:post:/catalog'],
  );
  const [get, post] = result.operationCandidates.map(
    ({ contract }) => contract,
  );
  assert.ok(get.source && get.parameters && get.documentedResponseFields);
  assert.equal(get.source.format, 'structured-html');
  assert.deepEqual(
    get.parameters.map(
      ({ name, type, location, required, description, example }) => ({
        name,
        type,
        location,
        required,
        description,
        example,
      }),
    ),
    [
      {
        name: 'limit',
        type: 'integer',
        location: 'query',
        required: true,
        description: 'Maximum items.',
        example: 5,
      },
    ],
  );
  assert.deepEqual(fieldSummary(get), [
    ['items[]', 'explicit', 'array'],
    ['items[].id', 'explicit', 'integer'],
  ]);
  assert.equal(get.documentedResponseFields[0].example, undefined);
  assert.equal(get.documentedResponseFields[1].required, false);
  assert.equal(get.documentedResponseFields[1].example, 42);
  assert.deepEqual(post.parameters, []);
  assert.deepEqual(fieldSummary(post), [['accepted', 'explicit', 'boolean']]);
});
