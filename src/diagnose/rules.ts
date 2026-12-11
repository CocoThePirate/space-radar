import { DAY_MS } from '../format.js';
import type { CleanupAction, Diagnosis, ScanNode } from '../types.js';
import { containsSegs, endsWithSegs, hasExt, type NormalizedPath } from './paths.js';

/** A project untouched for this long is "stale": its dependencies are safe to delete. */
export const STALE_DAYS = 60;
/** Installers in Downloads older than this are considered "already used". */
export const OLD_INSTALLER_DAYS = 30;

const MB = 1024 * 1024;
const GB = 1024 * MB;

export interface RuleContext {
  node: ScanNode;
  parent: ScanNode | undefined;
  np: NormalizedPath;
  /** Lower-cased node name. */
  name: string;
  now: number;
  /** Normalized home directory, if known. */
  home: NormalizedPath | null;
}

export interface Rule {
  id: string;
  category: Diagnosis['category'];
  label: string | ((ctx: RuleContext) => string);
  reason: string | ((ctx: RuleContext) => string);
  locked?: boolean;
  action?: CleanupAction;
  /** Which node kinds the rule applies to. Default: dir and file. */
  kinds?: ScanNode['kind'][];
  test(ctx: RuleContext): boolean;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Folders inside a project that don't count as "the user touched this project". */
const GENERATED_DIRS = new Set([
  'node_modules', '.git', 'target', '.venv', 'venv', 'env', 'dist', 'build', 'out', '.next', '.nuxt',
  '__pycache__', '.pytest_cache', '.mypy_cache', '.gradle', '.turbo', '.parcel-cache', '.cache', 'coverage',
  'deriveddata', 'pods', '.dart_tool', '.angular', '.svelte-kit',
]);

/**
 * Newest modification time among a project's own files, ignoring dependency/build
 * folders (whose timestamps come from package tarballs or the last build, not the user).
 */
export function projectActivityMs(project: ScanNode | undefined): number {
  if (!project?.children) return 0;
  let latest = 0;
  for (const c of project.children) {
    if (c.kind === 'dir' && GENERATED_DIRS.has(c.name.toLowerCase())) continue;
    if (c.mtimeMs > latest) latest = c.mtimeMs;
  }
  return latest;
}

export function isStaleProject(project: ScanNode | undefined, now: number): boolean {
  const activity = projectActivityMs(project);
  return now - activity >= STALE_DAYS * DAY_MS;
}

function ageDays(node: ScanNode, now: number): number {
  return node.mtimeMs ? (now - node.mtimeMs) / DAY_MS : Infinity;
}

function daysAgoText(ms: number, now: number): string {
  if (!ms) return 'no recent activity';
  const d = Math.floor((now - ms) / DAY_MS);
  return d <= 0 ? 'edited today' : d === 1 ? 'last edited yesterday' : `last edited ${d} days ago`;
}

const endsAny = (ctx: RuleContext, patterns: string[][]) => patterns.some((p) => endsWithSegs(ctx.np.segs, p));
const isDir = (ctx: RuleContext) => ctx.node.kind === 'dir';
const inDownloads = (ctx: RuleContext) => containsSegs(ctx.np.segs, ['downloads']);
const isProjectDir = (n: ScanNode | undefined) => !!n?.markers?.some((m) => m !== 'pyvenv.cfg');

function parentEndsWith(ctx: RuleContext, patterns: string[][]): boolean {
  if (ctx.np.segs.length < 2) return false;
  const parentSegs = ctx.np.segs.slice(0, -1);
  return patterns.some((p) => endsWithSegs(parentSegs, p));
}

/** Direct child of ~/Library/Caches or ~/.cache. */
function isInsideHomeCacheRoot(ctx: RuleContext): boolean {
  const h = ctx.home;
  if (!h || h.drive !== ctx.np.drive) return false;
  const s = ctx.np.segs;
  if (!h.segs.every((x, i) => x === s[i])) return false;
  const rel = s.slice(h.segs.length);
  return (rel.length === 3 && rel[0] === 'library' && rel[1] === 'caches') || (rel.length === 2 && rel[0] === '.cache');
}

function isDirectlyUnderHome(ctx: RuleContext): boolean {
  if (!ctx.home) return false;
  const h = ctx.home;
  if (h.drive !== ctx.np.drive) return false;
  return ctx.np.segs.length === h.segs.length + 1 && h.segs.every((s, i) => s === ctx.np.segs[i]);
}

// ---------------------------------------------------------------------------
// System locations (hard-locked)
// ---------------------------------------------------------------------------

export const WINDOWS_SYSTEM_DIRS = new Set([
  'windows', 'program files', 'program files (x86)', 'programdata', 'system volume information',
  'recovery', 'boot', '$winreagent', '$windows.~bt', '$windows.~ws', 'msocache', 'perflogs', 'intel', 'drivers',
]);
export const WINDOWS_SYSTEM_FILES = new Set(['pagefile.sys', 'hiberfil.sys', 'swapfile.sys', 'dumpstack.log.tmp', 'bootmgr']);

export const POSIX_SYSTEM_DIRS = new Set([
  'system', 'library', 'applications', 'usr', 'bin', 'sbin', 'lib', 'lib32', 'lib64', 'libx32', 'etc', 'boot',
  'dev', 'proc', 'sys', 'private', 'var', 'opt', 'snap', 'cores', 'run', 'nix', 'efi',
]);

/** True for OS/application locations (and anything inside them), e.g. C:\Windows\..., /usr/..., /Applications/... */
export function isSystemPath(np: NormalizedPath): boolean {
  const first = np.segs[0];
  if (first === undefined) return false;
  if (np.drive) return WINDOWS_SYSTEM_DIRS.has(first) || (np.segs.length === 1 && WINDOWS_SYSTEM_FILES.has(first));
  if (np.unc) return false;
  return POSIX_SYSTEM_DIRS.has(first);
}

const PERSONAL_FOLDERS = new Set([
  'documents', 'desktop', 'pictures', 'photos', 'music', 'videos', 'movies', 'onedrive', 'icloud drive',
  'dropbox', 'google drive', 'creative cloud files',
]);

const INSTALLER_EXTS = ['.dmg', '.pkg', '.exe', '.msi', '.msix', '.iso', '.appimage', '.deb', '.rpm', '.xip'];
const ARCHIVE_EXTS = ['.zip', '.rar', '.7z', '.tar', '.tar.gz', '.tgz', '.tar.bz2', '.tbz2', '.tar.xz', '.txz', '.gz', '.bz2', '.xz', '.zst'];
const VIDEO_EXTS = ['.mp4', '.mov', '.mkv', '.avi', '.wmv', '.m4v', '.webm', '.mts', '.m2ts', '.flv', '.prores'];
const DISK_IMAGE_EXTS = ['.vhdx', '.vhd', '.vmdk', '.vdi', '.qcow2', '.hdd', '.img'];

// ---------------------------------------------------------------------------
// The rules. Order matters: the first matching rule wins for a given node.
// ---------------------------------------------------------------------------

export const RULES: Rule[] = [
  // ---------------- KEEP (hard-locked) ----------------
  {
    id: 'system',
    category: 'keep',
    locked: true,
    label: (c) => `System: ${c.node.name}`,
    reason:
      'Part of the operating system or installed applications. Deleting anything here can break your computer, so Space Radar will never touch it.',
    test: (c) => isSystemPath(c.np),
  },
  {
    id: 'git',
    category: 'keep',
    locked: true,
    kinds: ['dir', 'file'],
    label: 'Git repository history',
    reason: 'Your project’s complete version history. It cannot be re-downloaded unless it was pushed somewhere, so it is locked.',
    test: (c) => c.name === '.git',
  },
  {
    id: 'secrets',
    category: 'keep',
    locked: true,
    label: 'Keys & credentials',
    reason: 'Holds SSH/GPG keys or credentials. Losing these can lock you out of servers and accounts, so it is locked.',
    test: (c) => isDir(c) && ['.ssh', '.gnupg', '.aws', '.kube', '.password-store'].includes(c.name),
  },

  // ---------------- SAFE (rebuildable caches & junk) ----------------
  {
    id: 'node-modules-stale',
    category: 'safe',
    label: (c) => `node_modules (${c.parent?.name ?? 'project'})`,
    reason: (c) =>
      `Project dependencies for a project ${daysAgoText(projectActivityMs(c.parent), c.now)}. ` +
      'They re-download automatically the next time you run npm install (or pnpm/yarn install).',
    test: (c) => isDir(c) && c.name === 'node_modules' && c.parent?.name.toLowerCase() !== 'node_modules' && isStaleProject(c.parent, c.now),
  },
  {
    id: 'node-modules-active',
    category: 'review',
    label: (c) => `node_modules (${c.parent?.name ?? 'project'})`,
    reason: (c) =>
      `Dependencies for a project you’re actively working on (${daysAgoText(projectActivityMs(c.parent), c.now)}). ` +
      'Deleting is harmless but you’ll need to run npm install again before your next build.',
    test: (c) => isDir(c) && c.name === 'node_modules' && c.parent?.name.toLowerCase() !== 'node_modules',
  },
  {
    id: 'rust-target',
    category: 'safe',
    label: (c) => `Rust build output (${c.parent?.name ?? 'project'})`,
    reason: 'Compiled build artifacts. `cargo build` regenerates everything in this folder.',
    test: (c) => isDir(c) && c.name === 'target' && !!c.parent?.markers?.includes('Cargo.toml') && isStaleProject(c.parent, c.now),
  },
  {
    id: 'python-venv',
    category: 'safe',
    label: (c) => `Python virtualenv (${c.parent?.name ?? 'project'})`,
    reason: 'A Python virtual environment for an inactive project. Recreate it any time with `python -m venv` and `pip install -r requirements.txt`.',
    test: (c) => isDir(c) && !!c.node.markers?.includes('pyvenv.cfg') && isStaleProject(c.parent, c.now),
  },
  {
    id: 'npm-cache',
    category: 'safe',
    label: 'npm cache',
    reason: 'npm’s download cache. Packages re-download automatically next time you run npm install.',
    test: (c) => isDir(c) && (endsAny(c, [['.npm'], ['appdata', 'local', 'npm-cache'], ['appdata', 'roaming', 'npm-cache']]) || c.name === 'npm-cache'),
  },
  {
    id: 'pnpm-store',
    category: 'safe',
    label: 'pnpm store',
    reason: 'pnpm’s content-addressable package store. It is refilled automatically on the next pnpm install.',
    test: (c) =>
      isDir(c) &&
      (c.name === '.pnpm-store' ||
        endsAny(c, [['appdata', 'local', 'pnpm', 'store'], ['library', 'pnpm', 'store'], ['.local', 'share', 'pnpm', 'store'], ['library', 'caches', 'pnpm']])),
  },
  {
    id: 'yarn-cache',
    category: 'safe',
    label: 'Yarn cache',
    reason: 'Yarn’s global package cache. Packages re-download automatically on the next yarn install.',
    test: (c) =>
      isDir(c) &&
      endsAny(c, [['library', 'caches', 'yarn'], ['appdata', 'local', 'yarn', 'cache'], ['.cache', 'yarn'], ['.yarn', 'berry', 'cache']]),
  },
  {
    id: 'pip-cache',
    category: 'safe',
    label: 'pip cache',
    reason: 'pip’s wheel/download cache. Python packages re-download automatically next time you pip install.',
    test: (c) => isDir(c) && endsAny(c, [['.cache', 'pip'], ['library', 'caches', 'pip'], ['appdata', 'local', 'pip', 'cache']]),
  },
  {
    id: 'cargo-cache',
    category: 'safe',
    label: (c) => `Cargo ${c.node.name} cache`,
    reason: 'Cargo’s downloaded crate sources. They re-download automatically on the next cargo build.',
    test: (c) => isDir(c) && endsAny(c, [['.cargo', 'registry'], ['.cargo', 'git']]),
  },
  {
    id: 'gradle-maven-cache',
    category: 'safe',
    label: (c) => (c.np.segs.includes('.m2') ? 'Maven repository cache' : 'Gradle cache'),
    reason: 'Downloaded Java/Kotlin build dependencies. Gradle/Maven fetch them again automatically on the next build.',
    test: (c) => isDir(c) && endsAny(c, [['.gradle', 'caches'], ['.gradle', 'wrapper', 'dists'], ['.m2', 'repository']]),
  },
  {
    id: 'go-mod-cache',
    category: 'safe',
    label: 'Go module cache',
    reason: 'Downloaded Go modules. `go build` re-downloads what it needs (or run `go clean -modcache`).',
    test: (c) => isDir(c) && endsAny(c, [['go', 'pkg', 'mod']]),
  },
  {
    id: 'nuget-cache',
    category: 'safe',
    label: 'NuGet package cache',
    reason: 'Downloaded .NET packages. They are restored automatically on the next build.',
    test: (c) => isDir(c) && endsAny(c, [['.nuget', 'packages']]),
  },
  {
    id: 'xcode-deriveddata',
    category: 'safe',
    label: 'Xcode DerivedData',
    reason: 'Xcode’s intermediate build products and indexes. Xcode rebuilds them automatically the next time you build.',
    test: (c) => isDir(c) && endsAny(c, [['library', 'developer', 'xcode', 'deriveddata']]),
  },
  {
    id: 'xcode-device-support',
    category: 'safe',
    label: 'Xcode device support files',
    reason: 'Debug symbols copied from iPhones/iPads you plugged in. Xcode re-copies them the next time you connect a device.',
    test: (c) => isDir(c) && endsAny(c, [['xcode', 'ios devicesupport'], ['xcode', 'watchos devicesupport'], ['xcode', 'tvos devicesupport']]),
  },
  {
    id: 'simulator-caches',
    category: 'safe',
    label: 'Simulator caches',
    reason: 'iOS Simulator caches. They are regenerated automatically.',
    test: (c) => isDir(c) && endsAny(c, [['library', 'developer', 'coresimulator', 'caches']]),
  },
  {
    id: 'shader-cache',
    category: 'safe',
    label: (c) => (containsSegs(c.np.segs, ['steamapps']) ? 'Steam shader cache' : 'GPU shader cache'),
    reason: 'Pre-compiled GPU shaders. Games and your graphics driver rebuild them automatically (the first launch may stutter briefly).',
    test: (c) =>
      isDir(c) &&
      (c.name === 'shadercache' ||
        c.name === 'd3dscache' ||
        endsAny(c, [['nvidia', 'dxcache'], ['nvidia', 'glcache'], ['nvidia corporation', 'nv_cache'], ['amd', 'dxcache'], ['amd', 'glcache'], ['.cache', 'mesa_shader_cache'], ['.nv', 'computecache']])),
  },
  {
    id: 'browser-cache',
    category: 'safe',
    label: (c) => `Browser cache (${browserName(c)})`,
    reason: 'Cached web pages and images. Browsers refill it as you browse. Bookmarks, passwords and history are stored elsewhere and are not affected.',
    test: (c) =>
      isDir(c) &&
      (endsAny(c, [
        ['user data', '*', 'cache'],
        ['user data', '*', 'code cache'],
        ['user data', '*', 'gpucache'],
        ['user data', '*', 'service worker', 'cachestorage'],
        ['user data', 'shadercache'],
        ['profiles', '*', 'cache2'],
        ['library', 'caches', 'google'],
        ['library', 'caches', 'com.apple.safari'],
        ['library', 'caches', 'firefox'],
        ['library', 'caches', 'microsoft edge'],
        ['library', 'caches', 'bravesoftware'],
        ['.cache', 'google-chrome'],
        ['.cache', 'chromium'],
        ['.cache', 'mozilla'],
        ['.cache', 'bravesoftware'],
        ['.cache', 'microsoft-edge'],
      ]) ||
        endsAny(c, [['*', 'cache', 'cache_data']])),
  },
  {
    id: 'homebrew-cache',
    category: 'safe',
    label: 'Homebrew download cache',
    reason: 'Downloaded Homebrew bottles. `brew` re-downloads anything it needs (or run `brew cleanup`).',
    test: (c) => isDir(c) && endsAny(c, [['library', 'caches', 'homebrew']]),
  },
  {
    id: 'cocoapods-cache',
    category: 'safe',
    label: 'CocoaPods cache',
    reason: 'Downloaded pod sources. `pod install` re-downloads them automatically.',
    test: (c) => isDir(c) && endsAny(c, [['library', 'caches', 'cocoapods']]),
  },
  {
    id: 'os-trash',
    category: 'safe',
    action: 'manual',
    label: 'Trash / Recycle Bin',
    reason: 'Files you already deleted. Empty the Trash (or Recycle Bin) from your OS to actually reclaim this space.',
    test: (c) => isDir(c) && (endsAny(c, [['.trash'], ['.local', 'share', 'trash']]) || (c.np.segs.length === 1 && c.name === '$recycle.bin') || c.name === '.trashes'),
  },
  {
    // Items *inside* Temp (the Temp folder itself must keep existing).
    id: 'temp',
    category: 'safe',
    label: (c) => `Temp: ${c.node.name}`,
    reason: 'Scratch files an app left behind in your Temp folder. Apps recreate anything they still need.',
    test: (c) => parentEndsWith(c, [['appdata', 'local', 'temp']]),
  },
  {
    id: 'crash-dumps',
    category: 'safe',
    label: 'Crash dumps',
    reason: 'Memory dumps written when apps crashed. Only useful for debugging those crashes.',
    test: (c) => isDir(c) && endsAny(c, [['appdata', 'local', 'crashdumps']]),
  },
  {
    // Each app's folder *inside* ~/Library/Caches or ~/.cache (the parent folder must keep existing).
    id: 'user-caches',
    category: 'safe',
    label: (c) => `App cache: ${c.node.name}`,
    reason: 'An app’s cache folder. The app rebuilds it automatically; at worst it starts a little slower or asks you to sign in again.',
    test: (c) => isInsideHomeCacheRoot(c),
  },
  {
    id: 'old-installer',
    category: 'safe',
    kinds: ['file'],
    label: (c) => `Old installer: ${c.node.name}`,
    reason: (c) =>
      `An installer downloaded ${Math.floor(ageDays(c.node, c.now))} days ago. Once the app is installed the installer isn’t needed; you can always re-download it.`,
    test: (c) => inDownloads(c) && hasExt(c.name, INSTALLER_EXTS) && !/\(\d+\)\.[^.]+$/.test(c.name) && ageDays(c.node, c.now) >= OLD_INSTALLER_DAYS,
  },

  // ---------------- REVIEW (large, possibly personal) ----------------
  {
    id: 'vm-disk-image',
    category: 'review',
    label: (c) => `VM / container disk: ${c.node.name}`,
    reason:
      'A virtual machine, WSL or Docker disk. It can be huge, but it may contain containers, databases or a whole Linux install you care about. Prefer pruning from inside Docker/WSL.',
    test: (c) =>
      (c.node.kind === 'file' && (hasExt(c.name, DISK_IMAGE_EXTS) || c.name === 'docker.raw')) ||
      (isDir(c) && (c.name === 'virtualbox vms' || endsAny(c, [['library', 'containers', 'com.docker.docker'], ['appdata', 'local', 'docker'], ['.android', 'avd'], ['parallels'], ['.lima'], ['.colima']]))),
  },
  {
    id: 'device-backup',
    category: 'review',
    label: 'iPhone / iPad backups',
    reason: 'Local device backups. Make sure you have a newer backup (or iCloud backup) before removing old ones.',
    test: (c) => isDir(c) && endsAny(c, [['mobilesync', 'backup'], ['apple computer', 'mobilesync', 'backup'], ['apple', 'mobilesync', 'backup']]),
  },
  {
    id: 'xcode-archives',
    category: 'review',
    label: 'Xcode archives',
    reason: 'Archived app builds. You only need them to symbolicate crash reports for old releases.',
    test: (c) => isDir(c) && endsAny(c, [['library', 'developer', 'xcode', 'archives']]),
  },
  {
    id: 'duplicate-download',
    category: 'review',
    kinds: ['file'],
    label: (c) => `Possible duplicate: ${c.node.name}`,
    reason: 'The “(1)” / “(2)” suffix usually means the same file was downloaded more than once. Check the original still exists, then remove the copy.',
    test: (c) => /\s?\(\d+\)(\.[a-z0-9]+)+$/i.test(c.node.name) && c.node.size >= MB,
  },
  {
    id: 'new-installer',
    category: 'review',
    kinds: ['file'],
    label: (c) => `Installer: ${c.node.name}`,
    reason: 'A recently downloaded installer. If you’ve finished installing it, it can go.',
    test: (c) => inDownloads(c) && hasExt(c.name, INSTALLER_EXTS),
  },
  {
    id: 'large-archive',
    category: 'review',
    kinds: ['file'],
    label: (c) => `Archive: ${c.node.name}`,
    reason: 'A large compressed archive. It may be a one-off download you already extracted, or the only copy of something important.',
    test: (c) => hasExt(c.name, ARCHIVE_EXTS) && c.node.size >= 50 * MB,
  },
  {
    id: 'large-video',
    category: 'review',
    kinds: ['file'],
    label: (c) => `Video: ${c.node.name}`,
    reason: 'A large video file. Possibly personal: check it’s backed up or no longer needed before removing it.',
    test: (c) => hasExt(c.name, VIDEO_EXTS) && c.node.size >= 200 * MB,
  },
  {
    id: 'backup',
    category: 'review',
    label: (c) => `Backup: ${c.node.name}`,
    reason: 'Looks like a backup. Make sure you have a newer one before removing it.',
    test: (c) => (/backup/i.test(c.node.name) || /\.(bak|old|backup)$/i.test(c.node.name)) && c.node.size >= 50 * MB,
  },
  {
    id: 'huge-file',
    category: 'review',
    kinds: ['file'],
    label: (c) => `Large file: ${c.node.name}`,
    reason: 'A single file over 1 GB. Check whether you still need it.',
    test: (c) => c.node.size >= GB,
  },

  // ---------------- KEEP (soft: protected from one-click cleanup) ----------------
  {
    id: 'active-project',
    category: 'keep',
    action: 'none',
    label: (c) => `Project: ${c.node.name}`,
    reason: (c) => `Source code for a project you’re working on (${daysAgoText(projectActivityMs(c.node), c.now)}). Your own work is never offered for cleanup.`,
    test: (c) => isDir(c) && isProjectDir(c.node) && !isStaleProject(c.node, c.now),
  },
  {
    id: 'project-source',
    category: 'keep',
    action: 'none',
    label: (c) => `Project: ${c.node.name}`,
    reason: (c) =>
      `Source code for an older project (${daysAgoText(projectActivityMs(c.node), c.now)}). Its rebuildable parts (like node_modules) are listed separately; the code itself is never offered for cleanup.`,
    test: (c) => isDir(c) && isProjectDir(c.node),
  },
  {
    id: 'personal-folder',
    category: 'keep',
    action: 'none',
    label: (c) => c.node.name,
    reason: 'One of your personal folders. Space Radar never offers your documents, photos or music for one-click cleanup (large archives and videos inside are flagged for review separately).',
    test: (c) => isDir(c) && isDirectlyUnderHome(c) && PERSONAL_FOLDERS.has(c.name),
  },
];

function browserName(c: RuleContext): string {
  const s = c.np.segs.join('/');
  if (s.includes('edge')) return 'Edge';
  if (s.includes('brave')) return 'Brave';
  if (s.includes('firefox') || s.includes('mozilla')) return 'Firefox';
  if (s.includes('safari')) return 'Safari';
  if (s.includes('chromium')) return 'Chromium';
  if (s.includes('chrome') || s.includes('google')) return 'Chrome';
  return c.node.name;
}

export function resolveText(v: string | ((c: RuleContext) => string), ctx: RuleContext): string {
  return typeof v === 'function' ? v(ctx) : v;
}

/** Runs the rules against a single node and returns the first match. */
export function matchRule(ctx: RuleContext): Diagnosis | undefined {
  for (const rule of RULES) {
    const kinds = rule.kinds ?? ['dir', 'file'];
    if (!kinds.includes(ctx.node.kind)) continue;
    if (!rule.test(ctx)) continue;
    const locked = rule.locked ?? false;
    return {
      category: rule.category,
      ruleId: rule.id,
      label: resolveText(rule.label, ctx),
      reason: resolveText(rule.reason, ctx),
      locked,
      action: locked ? 'none' : (rule.action ?? (rule.category === 'keep' ? 'none' : 'trash')),
    };
  }
  return undefined;
}
