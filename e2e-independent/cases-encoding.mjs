import { add } from './cases-inputs.mjs';
import { ORIGINS, SOURCE, specDocument } from './harness.mjs';
import { contracts, codes } from './cases-openapi.mjs';
import { pluginSource } from './cases-plugins.mjs';
import { normalizedContract } from './cases-artifacts.mjs';

for (const encoding of ['utf8-bom', 'utf16le', 'invalid-utf8'])
  add({
    id: `IA-021-encoding-${encoding}`,
    name: `Specification encoding ${encoding} remains bounded and explicit`,
    source: SOURCE.openapi,
    traffic: { docs: 0, api: 0 },
    prepare: async (c) => {
      const text = JSON.stringify(specDocument());
      const bytes =
        encoding === 'utf8-bom'
          ? Buffer.concat([Buffer.from([239, 187, 191]), Buffer.from(text)])
          : encoding === 'utf16le'
            ? Buffer.from('\ufeff' + text, 'utf16le')
            : Buffer.from([123, 34, 255, 254, 34, 58, 125]);
      const file = await c.write('encoded.json', bytes);
      return {
        dryRun: true,
        sources: [{ id: 'encoded', kind: 'openapi/document', location: file }],
      };
    },
    verify: (c) => {
      c.assert.observation(
        'encoding support is not explicitly promised; extraction/diagnostics retained',
        { operations: contracts(c).length, codes: codes(c) },
        SOURCE.openapi,
      );
    },
  });
for (const over of [false, true])
  add({
    id: `IA-067-document-bytes-${over ? 'over' : 'exact'}`,
    name: 'Plugin document acquisition at 10 MB boundary',
    source: SOURCE.plugin,
    traffic: { docs: ['GET /catalog.json'], api: over ? 0 : 1 },
    deadline: 45000,
    prepare: async (c) => {
      const contract = JSON.stringify(normalizedContract());
      const limit = 10000000;
      const text =
        contract +
        ' '.repeat(limit - Buffer.byteLength(contract) + (over ? 1 : 0));
      c.handlers.docs = () => ({
        body: text,
        headers: { 'content-type': 'application/json' },
      });
      const module = await c.write('plugin.mjs', pluginSource('provider'));
      return {
        sources: [
          {
            id: 'catalog',
            kind: 'independent/catalog',
            location: `${ORIGINS.docs}/catalog.json`,
          },
        ],
        plugins: [{ module }],
      };
    },
    verify: (c) => {
      c.assert.equal(
        'provider document size boundary',
        contracts(c).length,
        over ? 0 : 1,
        SOURCE.plugin,
      );
      if (over)
        c.assert.truth(
          'oversize source failure visible',
          codes(c).length > 0 || c.result.stderr.length > 0,
          SOURCE.plugin,
        );
    },
  });
