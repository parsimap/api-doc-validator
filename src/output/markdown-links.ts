/**
 * A relative Markdown link to a file inside the validation package. A target that is absolute,
 * carries a scheme, or climbs out of its directory is rendered as inline code instead, so a
 * human-first report never links outside the package.
 */
export function packageLink(
  target: string | undefined,
  label: string = target ?? '',
): string {
  if (!target) return '';
  const segments = target.split('/');
  const insidePackage =
    !/^[A-Za-z][A-Za-z0-9+.-]*:/.test(target) &&
    !target.startsWith('/') &&
    !target.includes('\\') &&
    segments.every((segment) => segment !== '..' && segment !== '');
  if (!insidePackage) return `\`${target}\``;
  const href = segments
    .map((segment) =>
      encodeURIComponent(segment).replace(
        /[()]/g,
        (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`,
      ),
    )
    .join('/');
  return `[${label.replace(/([\\[\]])/g, '\\$1')}](${href})`;
}
