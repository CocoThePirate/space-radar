/**
 * Platform-independent path helpers used by the diagnostic rules and the safety guard.
 * Rules must classify macOS, Windows and Linux paths identically no matter which OS
 * Space Radar is running on (that's also what makes them testable everywhere).
 */

export interface NormalizedPath {
  /** Lower-cased, forward slashes, no trailing slash. "c:/users/me" or "/users/me". */
  norm: string;
  /** Path segments without the drive/root. ["users", "me"] */
  segs: string[];
  /** Windows drive ("c:") or null for POSIX paths. */
  drive: string | null;
  /** True for \\server\share or \\?\ device paths. */
  unc: boolean;
}

export function normalizePath(p: string): NormalizedPath {
  const unc = /^[\\/]{2}/.test(p);
  let s = p.replace(/\\/g, '/').toLowerCase();
  s = s.replace(/\/{2,}/g, '/');
  if (s.length > 1 && s.endsWith('/')) s = s.slice(0, -1);
  const driveMatch = /^([a-z]:)(\/|$)/.exec(s);
  const drive = driveMatch ? driveMatch[1]! : null;
  const rest = drive ? s.slice(drive.length) : s;
  const segs = rest.split('/').filter((x) => x.length > 0);
  return { norm: s, segs, drive, unc };
}

/** True if `segs` ends with `pattern`. `*` in the pattern matches any one segment. */
export function endsWithSegs(segs: readonly string[], pattern: readonly string[]): boolean {
  if (pattern.length > segs.length) return false;
  const off = segs.length - pattern.length;
  for (let i = 0; i < pattern.length; i++) {
    const want = pattern[i]!;
    if (want !== '*' && want !== segs[off + i]) return false;
  }
  return true;
}

/** True if `segs` contains `pattern` as a contiguous run anywhere. */
export function containsSegs(segs: readonly string[], pattern: readonly string[]): boolean {
  outer: for (let i = 0; i + pattern.length <= segs.length; i++) {
    for (let j = 0; j < pattern.length; j++) {
      const want = pattern[j]!;
      if (want !== '*' && want !== segs[i + j]) continue outer;
    }
    return true;
  }
  return false;
}

/** Extension(s) of a file name, lower-cased: "a.tar.gz" -> ".gz" (and see `hasExt`). */
export function extOf(name: string): string {
  const i = name.lastIndexOf('.');
  return i > 0 ? name.slice(i).toLowerCase() : '';
}

export function hasExt(name: string, exts: readonly string[]): boolean {
  const lower = name.toLowerCase();
  return exts.some((e) => lower.endsWith(e));
}

/** a is the same as, or inside, b (both NormalizedPath.norm values). */
export function isSameOrInside(a: string, b: string): boolean {
  if (a === b) return true;
  const base = b.endsWith('/') ? b : `${b}/`;
  return a.startsWith(base);
}
