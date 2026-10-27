// Collect diagnostic / warning codes from every top-level artifact and endpoint report.
import path from 'node:path';
import fs from 'node:fs/promises';
import { listFiles } from './harness.mjs';

export async function allCodes(result) {
  const codes = new Map();
  const walk = (value, where) => {
    if (Array.isArray(value)) value.forEach((item) => walk(item, where));
    else if (value && typeof value === 'object') {
      if (typeof value.code === 'string' && /^[A-Z][A-Z0-9_]+$/.test(value.code)) {
        if (!codes.has(value.code)) codes.set(value.code, new Set());
        codes.get(value.code).add(where);
      }
      Object.values(value).forEach((item) => walk(item, where));
    }
  };
  for (const file of await listFiles(result.outDir)) {
    if (!file.endsWith('.json') || file.includes(`${path.sep}schemas${path.sep}`)) continue;
    try { walk(JSON.parse(await fs.readFile(file, 'utf8')), path.relative(result.outDir, file)); } catch { /* not JSON */ }
  }
  return codes;
}

export async function codeList(result) {
  return [...(await allCodes(result)).keys()];
}
