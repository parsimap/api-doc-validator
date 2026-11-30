/**
 * A glob as configuration writes it: `*` matches any run of characters and `?` one character;
 * everything else is literal. Shared by every setting that matches IDs or routes by pattern.
 */
export function globPattern(glob: string): RegExp {
  const escaped = glob
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '.*')
    .replace(/\?/g, '.');
  return new RegExp(`^${escaped}$`);
}
