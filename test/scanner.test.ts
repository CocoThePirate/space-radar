import { promises as fsp } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createLimiter } from '../src/scanner/limiter.js';
import { nodeFs, scan, type FsAdapter } from '../src/scanner/scan.js';
import type { ScanNode } from '../src/types.js';

const KB = 1024;
const MB = 1024 * KB;

let tmp: string;

async function write(rel: string, bytes: number): Promise<void> {
  const p = path.join(tmp, rel);
  await fsp.mkdir(path.dirname(p), { recursive: true });
  await fsp.writeFile(p, Buffer.alloc(bytes, 1));
}

function child(n: ScanNode, name: string): ScanNode {
  const c = n.children?.find((x) => x.name === name);
  if (!c) throw new Error(`no child ${name} in ${n.name}`);
  return c;
}

beforeAll(async () => {
  tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'space-radar-test-'));
  await write('project/package.json', 200);
  await write('project/src/index.ts', 3 * KB);
  await write('project/src/big-asset.bin', 2 * MB);
  await write('project/node_modules/lib/a.js', 10 * KB);
  await write('project/node_modules/lib/b.js', 20 * KB);
  await write('downloads/movie.mp4', 1536 * KB);
  await write('downloads/notes.txt', 500);
  await write('locked/secret.txt', 4 * KB);
  await fsp.mkdir(path.join(tmp, 'empty'));
});

afterAll(async () => {
  await fsp.rm(tmp, { recursive: true, force: true });
});

describe('createLimiter', () => {
  it('never runs more than N tasks at once', async () => {
    const limit = createLimiter(3);
    let active = 0;
    let peak = 0;
    const task = () =>
      limit(async () => {
        active++;
        peak = Math.max(peak, active);
        await new Promise((r) => setTimeout(r, 2 + Math.random() * 5));
        active--;
      });
    await Promise.all(Array.from({ length: 40 }, task));
    expect(peak).toBe(3);
    expect(active).toBe(0);
  });

  it('keeps going after a task rejects', async () => {
    const limit = createLimiter(1);
    await expect(limit(() => Promise.reject(new Error('boom')))).rejects.toThrow('boom');
    await expect(limit(async () => 42)).resolves.toBe(42);
  });

  it('rejects invalid concurrency', () => {
    expect(() => createLimiter(0)).toThrow(RangeError);
  });
});

describe('scan: size aggregation', () => {
  it('sums file sizes up the tree', async () => {
    const r = await scan(tmp, { skipPaths: [] });
    const expected = 200 + 3 * KB + 2 * MB + 10 * KB + 20 * KB + 1536 * KB + 500 + 4 * KB;
    expect(r.root.size).toBe(expected);
    expect(r.stats.bytes).toBe(expected);
    expect(r.root.fileCount).toBe(8);
    expect(r.stats.files).toBe(8);

    const project = child(r.root, 'project');
    expect(project.size).toBe(200 + 3 * KB + 2 * MB + 30 * KB);
    expect(child(project, 'node_modules').size).toBe(30 * KB);
    expect(child(project, 'src').size).toBe(3 * KB + 2 * MB);
  });

  it('keeps big files as nodes and folds small ones into one "small files" node', async () => {
    const r = await scan(tmp, { skipPaths: [] });
    const src = child(child(r.root, 'project'), 'src');
    const big = child(src, 'big-asset.bin');
    expect(big.kind).toBe('file');
    expect(big.size).toBe(2 * MB);
    const other = src.children!.find((c) => c.kind === 'other')!;
    expect(other.size).toBe(3 * KB);
    expect(other.fileCount).toBe(1);
  });

  it('sorts children largest first', async () => {
    const r = await scan(tmp, { skipPaths: [] });
    const sizes = r.root.children!.map((c) => c.size);
    expect(sizes).toEqual([...sizes].sort((a, b) => b - a));
  });

  it('records project markers', async () => {
    const r = await scan(tmp, { skipPaths: [] });
    expect(child(r.root, 'project').markers).toContain('package.json');
  });

  it('handles empty folders and newest mtime', async () => {
    const r = await scan(tmp, { skipPaths: [] });
    const empty = child(r.root, 'empty');
    expect(empty.size).toBe(0);
    expect(r.root.mtimeMs).toBeGreaterThan(Date.now() - 60_000);
  });

  it('can scan a single file', async () => {
    const r = await scan(path.join(tmp, 'downloads', 'movie.mp4'));
    expect(r.root.kind).toBe('file');
    expect(r.root.size).toBe(1536 * KB);
  });

  it('throws a clear error for a missing root', async () => {
    await expect(scan(path.join(tmp, 'does-not-exist'))).rejects.toThrow(/Cannot read/);
  });

  it('respects skipPaths', async () => {
    const r = await scan(tmp, { skipPaths: [path.join(tmp, 'downloads')] });
    expect(r.root.children!.some((c) => c.name === 'downloads')).toBe(false);
    expect(r.stats.skipped).toBeGreaterThanOrEqual(1);
  });

  it('reports progress', async () => {
    const seen: number[] = [];
    await scan(tmp, { skipPaths: [], onProgress: (p) => seen.push(p.files) });
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.at(-1)).toBe(8);
  });
});

describe('scan: permission errors', () => {
  const failing = (codes: { readdir?: Record<string, string>; lstat?: Record<string, string> }): FsAdapter => ({
    async readdir(dir) {
      for (const [frag, code] of Object.entries(codes.readdir ?? {})) {
        if (dir.endsWith(frag)) throw Object.assign(new Error(`${code}: denied`), { code });
      }
      return nodeFs.readdir(dir);
    },
    async lstat(p) {
      for (const [frag, code] of Object.entries(codes.lstat ?? {})) {
        if (p.endsWith(frag)) throw Object.assign(new Error(`${code}: denied`), { code });
      }
      return nodeFs.lstat(p);
    },
  });

  it('skips unreadable folders (EACCES) without crashing and records them', async () => {
    const r = await scan(tmp, { skipPaths: [], fs: failing({ readdir: { locked: 'EACCES' } }) });
    const locked = child(r.root, 'locked');
    expect(locked.error).toBe('EACCES');
    expect(locked.size).toBe(0);
    expect(r.stats.errors).toBe(1);
    expect(r.errors[0]).toEqual({ path: path.join(tmp, 'locked'), code: 'EACCES' });
    // everything else is still counted
    expect(child(r.root, 'project').size).toBeGreaterThan(2 * MB);
  });

  it('skips files whose stat fails (EPERM) and keeps scanning', async () => {
    const r = await scan(tmp, { skipPaths: [], fs: failing({ lstat: { 'movie.mp4': 'EPERM' } }) });
    expect(child(r.root, 'downloads').size).toBe(500);
    expect(r.stats.errors).toBe(1);
    expect(r.errors[0]!.code).toBe('EPERM');
  });

  it('survives unexpected error codes too', async () => {
    const r = await scan(tmp, { skipPaths: [], fs: failing({ readdir: { downloads: 'EWEIRD' } }) });
    expect(child(r.root, 'downloads').error).toBe('OTHER:EWEIRD');
  });

  it('caps the number of stored error samples', async () => {
    const r = await scan(tmp, {
      skipPaths: [],
      maxErrorSamples: 1,
      fs: failing({ readdir: { locked: 'EACCES', downloads: 'EPERM' } }),
    });
    expect(r.stats.errors).toBe(2);
    expect(r.errors).toHaveLength(1);
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('handles a real chmod 000 folder', async () => {
    const dir = path.join(tmp, 'noperm');
    await fsp.mkdir(dir);
    await fsp.writeFile(path.join(dir, 'x'), 'x');
    await fsp.chmod(dir, 0o000);
    try {
      const r = await scan(tmp, { skipPaths: [] });
      expect(child(r.root, 'noperm').error).toMatch(/EACCES|EPERM/);
    } finally {
      await fsp.chmod(dir, 0o755);
      await fsp.rm(dir, { recursive: true, force: true });
    }
  });
});

describe('scan: symlinks', () => {
  it('does not follow symlinks / junctions', async () => {
    const link = path.join(tmp, 'link-to-project');
    try {
      await fsp.symlink(path.join(tmp, 'project'), link, 'junction');
    } catch {
      return; // symlinks not permitted in this environment
    }
    try {
      const r = await scan(tmp, { skipPaths: [] });
      expect(r.root.children!.some((c) => c.name === 'link-to-project')).toBe(false);
      expect(r.stats.skipped).toBeGreaterThanOrEqual(1);
    } finally {
      await fsp.rm(link, { force: true, recursive: false }).catch(() => fsp.unlink(link));
    }
  });
});
