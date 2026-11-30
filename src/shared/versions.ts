/** Splits "2.1.333" or "v0.117.0-beta.1" into its numbers; null when it holds no dotted version. */
export function parseVersion(text: string): number[] | null {
  const match = /(\d+)\.(\d+)\.(\d+)/.exec(text);
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null;
}

/** Whether `latest` is a newer release than `installed`. An unreadable version on either side is never "newer". */
export function isNewerVersion(installed: string | undefined, latest: string | undefined): boolean {
  if (!installed || !latest) return false;
  const have = parseVersion(installed);
  const want = parseVersion(latest);
  if (!have || !want) return false;
  for (let i = 0; i < 3; i++) {
    const a = have[i] ?? 0;
    const b = want[i] ?? 0;
    if (b !== a) return b > a;
  }
  return false;
}
