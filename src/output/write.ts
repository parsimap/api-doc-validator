import type { RedactionPolicy } from '../redact.js';
import fs from 'node:fs/promises';
import path from 'node:path';
import { redactDeep, redactString } from '../redact.js';
import { ReportText } from '../report-prose.js';
import { ensureDir } from '../util.js';

/** Every writer redacts; `secrets` is required so known-secret redaction cannot be skipped. */
export async function writeJson<T>(
  file: string,
  value: T,
  secrets: RedactionPolicy,
): Promise<void> {
  await ensureDir(path.dirname(file));
  await fs.writeFile(
    file,
    JSON.stringify(redactDeep(value, secrets), null, 2) + '\n',
    'utf8',
  );
}

export async function writeCompactJson<T>(
  file: string,
  value: T,
  secrets: RedactionPolicy,
): Promise<void> {
  await ensureDir(path.dirname(file));
  await fs.writeFile(
    file,
    JSON.stringify(redactDeep(value, secrets)) + '\n',
    'utf8',
  );
}

export async function writeText<T>(
  file: string,
  value: T,
  secrets: RedactionPolicy,
): Promise<void> {
  await ensureDir(path.dirname(file));
  await fs.writeFile(
    file,
    value instanceof ReportText
      ? redactString(value.text, secrets, 'report', value.trusted)
      : redactString(String(value), secrets, 'report'),
    'utf8',
  );
}
