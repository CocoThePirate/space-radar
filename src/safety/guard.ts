import { isSameOrInside, normalizePath } from '../diagnose/paths.js';
import { POSIX_SYSTEM_DIRS, WINDOWS_SYSTEM_DIRS, WINDOWS_SYSTEM_FILES } from '../diagnose/rules.js';

/**
 * Last line of defence before anything is moved to the Trash. This is deliberately
 * independent of the diagnostic rules and of anything the browser sends: even if a rule
 * were wrong, or a request were forged, these paths can never be deleted.
 */
export interface GuardContext {
  platform: NodeJS.Platform;
  home: string;
  /** Deletions are only allowed strictly inside the folder that was scanned. */
  scanRoot: string;
}

export type GuardResult = { ok: true } | { ok: false; reason: string };

/** Segments that lock a path wherever they appear in it. */
const LOCKED_SEGMENTS = new Set(['.git', '.ssh', '.gnupg', '.aws', '.kube', '.password-store']);

/** Folders directly under home that must never be removed as a whole. */
const HOME_CONTAINERS = new Set([
  'documents', 'desktop', 'downloads', 'pictures', 'photos', 'music', 'videos', 'movies', 'library', 'appdata',
  'applications', 'onedrive', 'icloud drive', 'dropbox', 'google drive', '.config', '.local', 'public', 'templates',
  'favorites', 'contacts', 'links', 'saved games', 'searches', '3d objects', 'creative cloud files', '.cache', '.trash',
]);

/** Deeper home locations that are structural containers (their contents may be cleanable, they are not). */
const HOME_STRUCTURAL: string[][] = [
  ['appdata', 'local'],
  ['appdata', 'roaming'],
  ['appdata', 'locallow'],
  ['appdata', 'local', 'temp'],
  ['appdata', 'local', 'programs'],
  ['library', 'developer'],
  ['.local', 'share', 'trash'],
  ['library', 'application support'],
  ['library', 'caches'],
  ['library', 'containers'],
  ['library', 'group containers'],
  ['library', 'preferences'],
  ['library', 'mobile documents'],
  ['library', 'keychains'],
  ['.local', 'share'],
  ['.local', 'bin'],
];

/** Home locations that are locked including everything inside. */
const HOME_LOCKED_TREES: string[][] = [
  ['library', 'keychains'],
  ['library', 'mobile documents'], // iCloud Drive: deleting locally deletes everywhere
  ['library', 'mail'],
  ['library', 'messages'],
  ['library', 'photos'],
  ['appdata', 'roaming', 'microsoft', 'credentials'],
  ['appdata', 'local', 'microsoft', 'credentials'],
  ['.local', 'share', 'keyrings'],
];

const deny = (reason: string): GuardResult => ({ ok: false, reason });

function isAbsoluteFor(platform: NodeJS.Platform, p: string): boolean {
  if (platform === 'win32') return /^[a-zA-Z]:[\\/]/.test(p);
  return p.startsWith('/');
}

export function checkDeletable(target: string, ctx: GuardContext): GuardResult {
  if (typeof target !== 'string' || target.trim() === '') return deny('Empty path');
  if (target.includes('\0')) return deny('Invalid path');
  if (/^[\\/]{2}[?.][\\/]/.test(target)) return deny('Device paths are not allowed');
  if (ctx.platform === 'win32' && /^[\\/]{2}/.test(target)) return deny('Network (UNC) paths are not allowed');
  if (!isAbsoluteFor(ctx.platform, target)) return deny('Path must be absolute');
  if (target.split(/[\\/]/).some((s) => s === '..' || s === '.')) return deny('Relative path segments are not allowed');
  if (ctx.platform === 'win32' && /[*?"<>|]/.test(target.slice(2))) return deny('Wildcards are not allowed');

  const t = normalizePath(target);
  const root = normalizePath(ctx.scanRoot);
  const home = normalizePath(ctx.home);

  if (t.segs.length === 0) return deny('Refusing to delete a drive or filesystem root');
  if (isSameOrInside(home.norm, t.norm)) return deny('Refusing to delete your home folder or one of its parents');

  const first = t.segs[0]!;
  if (t.drive) {
    if (WINDOWS_SYSTEM_DIRS.has(first) || WINDOWS_SYSTEM_FILES.has(first)) return deny(`“${first}” is a protected Windows system location`);
    if (first === 'users' && t.segs.length <= 2) return deny('Refusing to delete a user profile folder');
  } else if (POSIX_SYSTEM_DIRS.has(first)) {
    return deny(`/${first} is a protected system location`);
  } else if ((first === 'users' || first === 'home') && t.segs.length <= 2) {
    return deny('Refusing to delete a user profile folder');
  }

  const lockedSeg = t.segs.find((s) => LOCKED_SEGMENTS.has(s));
  if (lockedSeg) return deny(`Paths inside ${lockedSeg} are locked (history, keys or credentials)`);

  if (isInsideHome(t, home)) {
    const rel = t.segs.slice(home.segs.length);
    if (rel.length === 1 && HOME_CONTAINERS.has(rel[0]!)) return deny(`Refusing to delete your ${rel[0]} folder itself`);
    if (HOME_STRUCTURAL.some((s) => s.length === rel.length && s.every((x, i) => x === rel[i]))) {
      return deny('Refusing to delete a structural system folder in your home directory');
    }
    if (HOME_LOCKED_TREES.some((s) => s.length <= rel.length && s.every((x, i) => x === rel[i]))) {
      return deny('This location holds credentials, mail or synced data and is locked');
    }
  }

  // Scope check. Case-sensitive on Linux so /home/me/Proj is not treated as inside /home/me/proj.
  const caseSensitive = ctx.platform !== 'win32' && ctx.platform !== 'darwin';
  const tScope = caseSensitive ? posixClean(target) : t.norm;
  const rootScope = caseSensitive ? posixClean(ctx.scanRoot) : root.norm;
  if (!(isSameOrInside(tScope, rootScope) && tScope !== rootScope)) {
    return deny('Path is outside the scanned folder');
  }
  return { ok: true };
}

function posixClean(p: string): string {
  const s = p.replace(/\/{2,}/g, '/');
  return s.length > 1 && s.endsWith('/') ? s.slice(0, -1) : s;
}

function isInsideHome(t: ReturnType<typeof normalizePath>, home: ReturnType<typeof normalizePath>): boolean {
  return t.drive === home.drive && t.segs.length > home.segs.length && home.segs.every((s, i) => s === t.segs[i]);
}
