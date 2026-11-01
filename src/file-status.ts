import fs from 'node:fs/promises';

export type FileStatus =
  | { kind: 'file' }
  | { kind: 'missing' }
  | { kind: 'not-file' }
  | { kind: 'unreadable'; code?: string };

function errorCode(error: unknown): string | undefined {
  if (!error || typeof error !== 'object' || !('code' in error))
    return undefined;
  const code = error.code;
  return typeof code === 'string' && code ? code : undefined;
}

/** Classifies a file path without exposing the resolved path in diagnostics. */
export async function fileStatus(file: string): Promise<FileStatus> {
  try {
    return (await fs.stat(file)).isFile()
      ? { kind: 'file' }
      : { kind: 'not-file' };
  } catch (error) {
    const code = errorCode(error);
    // ENOTDIR: a parent path component is a file, so the path cannot exist.
    return code === 'ENOENT' || code === 'ENOTDIR'
      ? { kind: 'missing' }
      : { kind: 'unreadable', ...(code ? { code } : {}) };
  }
}

export function fileStatusMessage(
  status: Exclude<FileStatus, { kind: 'file' }>,
): string {
  if (status.kind === 'missing') return 'does not exist';
  if (status.kind === 'not-file') return 'is not a file';
  return `could not be read${status.code ? ` (${status.code})` : ''}`;
}
