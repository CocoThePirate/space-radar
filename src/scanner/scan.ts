import { promises as fsp, type Dirent } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ScanError, ScanNode, ScanResult, ScanStats } from '../types.js';
import { createLimiter } from './limiter.js';

/** Minimal stat shape we need; lets tests inject a fake filesystem. */
export interface StatLike {
  size: number;
  mtimeMs: number;
  isFile(): boolean;
  isDirectory(): boolean;
  isSymbolicLink(): boolean;
}

export interface FsAdapter {
  readdir(dir: string): Promise<Dirent[]>;
  lstat(file: string): Promise<StatLike>;
}

export const nodeFs: FsAdapter = {
  readdir: (dir) => fsp.readdir(dir, { withFileTypes: true }),
  lstat: (file) => fsp.lstat(file),
};

export interface ScanProgress {
  files: number;
  dirs: number;
  bytes: number;
  errors: number;
  currentDir: string;
}

export interface ScanOptions {
  /** Max simultaneous readdir/lstat calls. Default 64. */
  concurrency?: number;
  /** Files at least this big are kept as their own nodes; smaller ones are summed. Default 1 MiB. */
  keepFileMinBytes?: number;
  /** Absolute paths that are never descended into (virtual filesystems etc.). */
  skipPaths?: string[];
  /** How many error samples to keep. Default 200. */
  maxErrorSamples?: number;
  fs?: FsAdapter;
  onProgress?: (p: ScanProgress) => void;
  signal?: AbortSignal;
  platform?: NodeJS.Platform;
  home?: string;
}

/** Directory/file names whose presence marks a directory as a project root. */
export const PROJECT_MARKERS = new Set([
  'package.json',
  '.git',
  'Cargo.toml',
  'go.mod',
  'pyproject.toml',
  'setup.py',
  'requirements.txt',
  'Pipfile',
  'pom.xml',
  'build.gradle',
  'build.gradle.kts',
  'Gemfile',
  'composer.json',
  'pubspec.yaml',
  'Package.swift',
  'deno.json',
  'pyvenv.cfg',
  'CMakeLists.txt',
  'Makefile',
]);

/** Errors that mean "can't read this, skip it" rather than "the scan is broken". */
const SKIPPABLE = new Set(['EACCES', 'EPERM', 'ENOENT', 'ELOOP', 'EBUSY', 'ENOTDIR', 'EIO', 'EINVAL', 'UNKNOWN', 'ENAMETOOLONG']);

/**
 * Never descended into (only when reached from a parent; scanning one of these directly
 * still works). Keeps "/" limited to the boot drive: no virtual filesystems, no other
 * mounted drives (e.g. WSL's /mnt/c, which is the whole Windows drive), no double counting
 * of macOS's /System/Volumes/Data firmlinks.
 */
export function defaultSkipPaths(platform: NodeJS.Platform = process.platform): string[] {
  if (platform === 'linux') return ['/proc', '/sys', '/dev', '/run', '/snap', '/mnt', '/media', '/lost+found'];
  if (platform === 'darwin') return ['/dev', '/System/Volumes', '/Volumes', '/private/var/vm', '/cores'];
  return [];
}

function errCode(err: unknown): string {
  if (err && typeof err === 'object' && 'code' in err && typeof (err as { code: unknown }).code === 'string') {
    return (err as { code: string }).code;
  }
  return 'UNKNOWN';
}

/**
 * Recursively measures `rootPath`. Never follows symlinks/junctions, never throws on
 * unreadable directories (they're recorded as errors and counted as 0 bytes).
 */
export async function scan(rootPath: string, options: ScanOptions = {}): Promise<ScanResult> {
  const fs = options.fs ?? nodeFs;
  const limit = createLimiter(options.concurrency ?? 64);
  const keepFileMin = options.keepFileMinBytes ?? 1024 * 1024;
  const maxErrors = options.maxErrorSamples ?? 200;
  const platform = options.platform ?? process.platform;
  const caseInsensitive = platform === 'win32' || platform === 'darwin';
  const norm = (p: string) => (caseInsensitive ? p.toLowerCase() : p);
  const skip = new Set((options.skipPaths ?? defaultSkipPaths(platform)).map((p) => norm(path.resolve(p))));

  const started = Date.now();
  const root = path.resolve(rootPath);
  const stats: ScanStats = { files: 0, dirs: 0, bytes: 0, skipped: 0, errors: 0, durationMs: 0 };
  const errors: ScanError[] = [];
  let lastDir = root;

  const recordError = (p: string, err: unknown) => {
    // Even codes outside SKIPPABLE are recorded rather than thrown: one odd entry must
    // never abort a whole-disk scan. The code stays visible in the error samples.
    const code = SKIPPABLE.has(errCode(err)) ? errCode(err) : `OTHER:${errCode(err)}`;
    stats.errors++;
    if (errors.length < maxErrors) errors.push({ path: p, code });
    return code;
  };

  const report = () => {
    options.onProgress?.({ files: stats.files, dirs: stats.dirs, bytes: stats.bytes, errors: stats.errors, currentDir: lastDir });
  };

  async function scanDir(dirPath: string, name: string): Promise<ScanNode> {
    if (options.signal?.aborted) throw options.signal.reason ?? new Error('Scan aborted');
    const node: ScanNode = { id: 0, name, path: dirPath, kind: 'dir', size: 0, mtimeMs: 0, fileCount: 0, children: [] };

    let entries: Dirent[];
    try {
      entries = await limit(() => fs.readdir(dirPath));
    } catch (err) {
      node.error = recordError(dirPath, err);
      return node;
    }
    stats.dirs++;
    lastDir = dirPath;
    if (stats.dirs % 250 === 0) report();

    const children: ScanNode[] = [];
    const markers: string[] = [];
    let smallSize = 0;
    let smallCount = 0;
    let smallMtime = 0;

    await Promise.all(
      entries.map(async (ent) => {
        const full = path.join(dirPath, ent.name);
        if (PROJECT_MARKERS.has(ent.name)) markers.push(ent.name);
        if (ent.isSymbolicLink()) {
          stats.skipped++;
          return;
        }

        let isDir = ent.isDirectory();
        let st: StatLike | undefined;
        if (!isDir && !ent.isFile()) {
          // DT_UNKNOWN (some network/FUSE filesystems) or special files: ask lstat.
          try {
            st = await limit(() => fs.lstat(full));
          } catch (err) {
            recordError(full, err);
            return;
          }
          if (st.isSymbolicLink()) {
            stats.skipped++;
            return;
          }
          isDir = st.isDirectory();
          if (!isDir && !st.isFile()) return; // sockets, FIFOs, devices
        }

        if (isDir) {
          if (skip.has(norm(full))) {
            stats.skipped++;
            return;
          }
          children.push(await scanDir(full, ent.name));
          return;
        }

        if (!st) {
          try {
            st = await limit(() => fs.lstat(full));
          } catch (err) {
            recordError(full, err);
            return;
          }
        }
        stats.files++;
        stats.bytes += st.size;
        if (st.size >= keepFileMin) {
          children.push({ id: 0, name: ent.name, path: full, kind: 'file', size: st.size, mtimeMs: st.mtimeMs, fileCount: 1 });
        } else {
          smallSize += st.size;
          smallCount++;
          if (st.mtimeMs > smallMtime) smallMtime = st.mtimeMs;
        }
      }),
    );

    if (smallCount > 0) {
      children.push({
        id: 0,
        name: smallCount === 1 ? '1 small file' : `${smallCount.toLocaleString('en-US')} small files`,
        path: dirPath,
        kind: 'other',
        size: smallSize,
        mtimeMs: smallMtime,
        fileCount: smallCount,
      });
    }

    for (const c of children) {
      node.size += c.size;
      node.fileCount += c.fileCount;
      if (c.mtimeMs > node.mtimeMs) node.mtimeMs = c.mtimeMs;
    }
    children.sort((a, b) => b.size - a.size || a.name.localeCompare(b.name));
    node.children = children;
    if (markers.length) node.markers = markers.sort();
    return node;
  }

  let rootNode: ScanNode;
  let rootStat: StatLike;
  try {
    rootStat = await fs.lstat(root);
  } catch (err) {
    throw new Error(`Cannot read ${root}: ${errCode(err)}`);
  }
  if (rootStat.isDirectory()) {
    rootNode = await scanDir(root, path.basename(root) || root);
  } else if (rootStat.isFile()) {
    stats.files = 1;
    stats.bytes = rootStat.size;
    rootNode = { id: 0, name: path.basename(root), path: root, kind: 'file', size: rootStat.size, mtimeMs: rootStat.mtimeMs, fileCount: 1 };
  } else {
    throw new Error(`${root} is not a directory or file`);
  }

  stats.durationMs = Date.now() - started;
  report();
  return {
    root: rootNode,
    stats,
    errors,
    scannedAt: Date.now(),
    platform,
    home: options.home ?? os.homedir(),
    demo: false,
  };
}
