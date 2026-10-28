import test from 'node:test';
import assert from 'node:assert/strict';
import { generateVerificationCases } from '../src/probes.js';

const config = {
  docsRoot: 'https://docs.example.test/',
  apiBaseUrl: 'https://api.example.test/',
  auth: { headers: {}, query: {} },
  request: { userAgent: 'test' },
  probe: {
    maxGeneratedPerEndpoint: 10,
    testOptionalOmission: true,
    testRequiredOmission: true,
    testBooleans: true,
    testEnums: true,
    testInvalidEnums: true,
    testDocumentedBounds: true,
  },
};

test('builds deterministic bounded probes from documented parameters', () => {
  const contract = {
    endpoint: { method: 'GET', path: '/item' },
    sampleRequests: [{ method: 'GET', url: 'https://api.example.test/item?details=true&mode=compact&limit=1', headers: {}, evidence: { class: 'documented' } }],
    parameters: [
      { name: 'details', location: 'query', type: 'boolean', required: false, evidence: { class: 'documented' } },
      { name: 'mode', location: 'query', allowedValues: ['compact', 'full'], required: true, evidence: { class: 'documented' } },
      { name: 'limit', location: 'query', min: 0, max: 3, required: false, evidence: { class: 'documented' } },
    ],
  };
  const plan = generateVerificationCases(contract, config);
  const rules = plan.cases.map((c) => c.rule);
  assert.ok(rules.includes('documented-example'));
  assert.ok(rules.includes('optional-omission'));
  assert.ok(rules.includes('boolean-toggle'));
  assert.ok(rules.includes('documented-enum'));
  assert.ok(rules.includes('documented-boundary'));
});

test('item-style plan retains documented limit boundaries under the default cap', () => {
  const itemConfig = structuredClone(config);
  itemConfig.probe.maxGeneratedPerEndpoint = 12;
  itemConfig.auth.query = { key: 'secret' };
  const contract = {
    endpoint: { method: 'GET', path: '/catalog/item' },
    sampleRequests: [{
      method: 'GET',
      url: 'https://api.example.test/catalog/item?key=YOUR_API_KEY&ids=alpha%7Cbeta&format=json&details=true&include_metadata=true',
      headers: {}, evidence: { class: 'documented' },
    }],
    parameters: [
      { name: 'key', location: 'query', required: true, example: 'YOUR_API_KEY', evidence: { class: 'documented' } },
      { name: 'ids', location: 'query', required: true, example: 'alpha|beta', evidence: { class: 'documented' } },
      { name: 'details', location: 'query', type: 'boolean', required: false, default: 'false', evidence: { class: 'documented' } },
      { name: 'format', location: 'query', type: 'string', allowedValues: ['json', 'csv', '0', '1'], required: false, evidence: { class: 'documented' } },
      { name: 'limit', location: 'query', type: 'integer', min: 0, max: 3, required: false, default: '0', evidence: { class: 'documented' } },
      { name: 'include_metadata', location: 'query', type: 'boolean', required: false, evidence: { class: 'documented' } },
      { name: 'request_id', location: 'query', type: 'string', required: false, evidence: { class: 'documented' } },
    ],
  };
  const plan = generateVerificationCases(contract, itemConfig);
  const ids = new Set(plan.cases.map((c) => c.id));
  assert.ok(ids.has('min-limit-0'));
  assert.ok(ids.has('max-limit-3'));
});


test('generates generic negative probes for required omission and invalid enum', () => {
  const contract = {
    endpoint: { method: 'GET', path: '/x' },
    sampleRequests: [{ method: 'GET', url: 'https://api.example.test/x?required_id=1&mode=a', headers: {} }],
    parameters: [
      { name: 'required_id', location: 'query', required: true },
      { name: 'mode', location: 'query', required: true, allowedValues: ['a', 'b'] },
    ],
  };
  const plan = generateVerificationCases(contract, config);
  const required = plan.cases.find((c) => c.rule === 'required-omission' && c.parameter === 'required_id');
  const invalid = plan.cases.find((c) => c.rule === 'invalid-enum' && c.parameter === 'mode');
  assert.equal(required.expectedAcceptance, 'rejected');
  assert.equal(invalid.expectedAcceptance, 'rejected');
});

test('uses same-type out-of-range invalid enum probes for bounded integers', () => {
  const contract = {
    endpoint: { method: 'GET', path: '/x' },
    sampleRequests: [{ method: 'GET', url: 'https://api.example.test/x?limit=1', headers: {} }],
    parameters: [{ name: 'limit', location: 'query', type: 'integer', min: 0, max: 3, allowedValues: ['0', '1', '2', '3'] }],
  };
  const plan = generateVerificationCases(contract, { ...config, probe: { ...config.probe, maxGeneratedPerEndpoint: 20 } });
  const invalid = plan.cases.filter((c) => c.rule === 'invalid-enum' && c.parameter === 'limit');
  assert.deepEqual(invalid.map((c) => c.probe.value), [-1, 4]);
  assert.ok(invalid.every((c) => typeof c.probe.value === 'number'));
});

test('generates array-item enum probes without wrapper fragments', () => {
  const contract = {
    endpoint: { method: 'GET', path: '/lookup' },
    sampleRequests: [{ method: 'GET', url: 'https://api.example.test/lookup?category_ids=100', headers: {} }],
    parameters: [{
      name: 'category_ids', location: 'query', type: 'array', itemsType: 'string',
      allowedValues: ['100', '104', '101', '121', '120'],
    }],
  };
  const plan = generateVerificationCases(contract, { ...config, probe: { ...config.probe, maxGeneratedPerEndpoint: 20 } });
  const values = plan.cases
    .filter((candidate) => candidate.rule === 'documented-enum' && candidate.parameter === 'category_ids')
    .map((candidate) => candidate.probe.value);
  assert.deepEqual(values, ['104', '101', '121', '120']);
  assert.ok(values.every((value) => !/[<>]/.test(value)));
});

test('blocks the plan instead of failing when no request URL can be built', () => {
  const contract = {
    endpoint: { method: 'GET', path: '/items' },
    parameters: [{ name: 'limit', location: 'query', type: 'integer', example: 1, evidence: { class: 'documented' } }],
  };
  const plan = generateVerificationCases(contract, { ...config, docsRoot: null, apiBaseUrl: null });
  assert.equal(plan.baseline, null);
  assert.deepEqual(plan.cases, []);
  assert.match(plan.blockedReason, /no apiBaseUrl is configured/);
});

test('documented bounds become boundary probes only when they are finite numbers', () => {
  const contract = {
    endpoint: { method: 'GET', path: '/x' },
    sampleRequests: [{ method: 'GET', url: 'https://api.example.test/x?a=1', headers: {} }],
    parameters: [
      { name: 'a', location: 'query', required: false, min: '2', max: 9.5 },
      { name: 'b', location: 'query', required: false, min: 'about ten', max: 'Infinity' },
      { name: 'c', location: 'query', required: false, min: '', max: '1e3' },
    ],
  };
  const plan = generateVerificationCases(contract, { ...config, probe: { ...config.probe, maxGeneratedPerEndpoint: 20 } });
  const planned = plan.cases.filter((c) => c.rule === 'documented-boundary').map((c) => c.id).sort();
  assert.deepEqual(planned, ['max-a-9-5', 'min-a-2']);
  const unplanned = plan.omitted.filter((c) => c.rule === 'documented-boundary').map((c) => c.id).sort();
  assert.deepEqual(unplanned, ['max-b-infinity', 'max-c-1e3', 'min-b-about-ten', 'min-c-endpoint']);
  for (const id of unplanned) assert.match(plan.omissionReasons[id], /is not a finite number/);
});
