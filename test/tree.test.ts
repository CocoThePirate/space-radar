import { describe, expect, it, vi } from 'vitest';
import { generateDemo } from '../src/demo/generate.js';
import { diagnoseTree } from '../src/diagnose/diagnose.js';
import { formatAge, formatBytes } from '../src/format.js';
import { renderReport } from '../src/report/cli-report.js';
import { prepareResult, Session } from '../src/session.js';
import { collectCandidates, pruneTree, TreeIndex } from '../src/tree.js';
import type { ScanNode, ScanResult } from '../src/types.js';
import { dir, file, find, GB, MB, NOW, root, small } from './helpers.js';

function sumBreakdown(n: ScanNode): number {
  const b = n.breakdown!;
  return b.safe + b.review + b.keep + b.unknown;
}

function walk(n: ScanNode, fn: (n: ScanNode) => void): void {
  fn(n);
  for (const c of n.children ?? []) walk(c, fn);
}

describe('format', () => {
  it('formats bytes', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(1536)).toBe('1.5 KB');
    expect(formatBytes(18.4 * GB)).toBe('18.4 GB');
    expect(formatBytes(157 * GB)).toBe('157 GB');
    expect(formatBytes(Number.NaN)).toBe('0 B');
  });
  it('formats ages', () => {
    expect(formatAge(0)).toBe('unknown');
    expect(formatAge(NOW, NOW)).toBe('today');
    expect(formatAge(NOW - 3 * 86400000, NOW)).toBe('3 days ago');
    expect(formatAge(NOW - 400 * 86400000, NOW)).toBe('13 months ago');
  });
});

describe('pruneTree', () => {
  const build = () =>
    root('/home/me', [
      dir('big', [small(5 * GB)]),
      dir('mid', [small(500 * MB)]),
      ...Array.from({ length: 300 }, (_, i) => dir(`tiny-${i}`, [small(100 * 1024)])),
      dir('.npm', [small(2 * MB)]),
    ]);

  it('folds small entries into one "smaller items" node and keeps totals intact', () => {
    const r = build();
    diagnoseTree(r, { now: NOW, home: '/home/me' });
    const total = r.size;
    pruneTree(r);
    expect(r.size).toBe(total);
    expect(r.children!.reduce((s, c) => s + c.size, 0)).toBe(total);
    const other = r.children!.find((c) => c.kind === 'other')!;
    expect(other.name).toMatch(/300 smaller items/);
    expect(sumBreakdown(other)).toBe(other.size);
    expect(r.children!.length).toBeLessThan(10);
  });

  it('always keeps actionable cleanup candidates, even small ones', () => {
    const r = build();
    diagnoseTree(r, { now: NOW, home: '/home/me' });
    pruneTree(r);
    expect(r.children!.some((c) => c.name === '.npm')).toBe(true);
  });

  it('assigns unique ids', () => {
    const r = build();
    diagnoseTree(r, { now: NOW });
    pruneTree(r);
    const ids = new Set<number>();
    walk(r, (n) => {
      expect(n.id).toBeGreaterThan(0);
      expect(ids.has(n.id)).toBe(false);
      ids.add(n.id);
    });
  });

  it('respects maxChildren', () => {
    const r = root('/x', Array.from({ length: 50 }, (_, i) => dir(`d${i}`, [small(10 * MB)])));
    diagnoseTree(r, { now: NOW });
    pruneTree(r, { maxChildren: 10, minFraction: 0 });
    expect(r.children!.filter((c) => c.kind === 'dir')).toHaveLength(10);
    expect(r.children!.find((c) => c.kind === 'other')!.size).toBe(40 * 10 * MB);
  });
});

describe('TreeIndex.remove', () => {
  it('subtracts size and breakdown from every ancestor', () => {
    const r = root('/Users/me', [dir('Library', [dir('Developer', [dir('Xcode', [dir('DerivedData', [small(3 * GB)]), dir('Archives', [small(1 * GB)])])])]), dir('stuff', [small(GB)])]);
    diagnoseTree(r, { now: NOW, home: '/Users/me' });
    pruneTree(r);
    const idx = new TreeIndex(r);
    const dd = find(r, 'DerivedData');
    const lib = find(r, 'Library');
    const libSafe = lib.breakdown!.safe;
    idx.remove(dd.id);
    expect(r.size).toBe(2 * GB);
    expect(lib.size).toBe(GB);
    expect(lib.breakdown!.safe).toBe(libSafe - 3 * GB);
    expect(sumBreakdown(r)).toBe(r.size);
    expect(idx.get(dd.id)).toBeUndefined();
    expect(find(r, 'Xcode').children!.map((c) => c.name)).toEqual(['Archives']);
  });

  it('refuses to remove the root', () => {
    const r = root('/x', [dir('a', [small(MB)])]);
    pruneTree(r);
    expect(() => new TreeIndex(r).remove(r.id)).toThrow();
  });
});

describe('collectCandidates', () => {
  it('returns top-level matches only, largest first', () => {
    const r = root('/home/me', [
      dir('.cache', [dir('pip', [small(2 * GB)]), dir('thumbnails', [small(512 * MB)])]),
      dir('code', [dir('old', [dir('src', [small(MB, 500)]), dir('node_modules', [dir('x', [dir('node_modules', [small(GB, 500)])])])], ['package.json'])]),
      dir('Downloads', [file('movie.mkv', 3 * GB)]),
    ]);
    diagnoseTree(r, { now: NOW, home: '/home/me' });
    const safe = collectCandidates(r, 'safe');
    expect(safe.map((n) => n.diagnosis!.ruleId)).toEqual(['pip-cache', 'node-modules-stale', 'user-caches']);
    expect(collectCandidates(r, 'review').map((n) => n.name)).toEqual(['movie.mkv']);
  });
});

describe('Session', () => {
  const make = () => {
    const trash = vi.fn(async () => {});
    const s = new Session(prepareResult(generateDemo({ platform: 'darwin', now: NOW }), { now: NOW }), { trash, realpath: async (p) => p });
    return { s, trash };
  };

  it('explains why an item cannot be cleaned', () => {
    const { s } = make();
    expect(s.cleanupBlocker(s.root)).toMatch(/scanned folder/);
    const project = find(s.root, 'old-hackathon-2023');
    expect(s.cleanupBlocker(project)).toMatch(/Keep/);
    const dd = find(s.root, 'DerivedData');
    expect(s.cleanupBlocker(dd)).toBeNull();
  });

  it('refuses items that contain locked children', async () => {
    const { s, trash } = make();
    const dd = find(s.root, 'DerivedData');
    dd.lockedInside = true;
    const r = await s.trash(dd.id);
    expect(r).toMatchObject({ ok: false, status: 403 });
    expect(trash).not.toHaveBeenCalled();
  });

  it('tracks freed bytes and history', async () => {
    const { s } = make();
    const dd = find(s.root, 'DerivedData');
    const r = await s.trash(dd.id);
    expect(r.ok).toBe(true);
    expect(s.freed).toBe(dd.size);
    expect(s.trashed).toHaveLength(1);
    expect(s.summary().trashedCount).toBe(1);
  });

  it('surfaces trash failures without changing the tree', async () => {
    const result = prepareResult(generateDemo({ platform: 'linux', now: NOW }), { now: NOW });
    const s = new Session(result, { trash: async () => { throw new Error('disk on fire'); }, realpath: async (p) => p });
    const npm = find(s.root, '.npm');
    const before = s.root.size;
    const r = await s.trash(npm.id);
    expect(r).toMatchObject({ ok: false, status: 500 });
    expect(s.root.size).toBe(before);
    expect(s.index.get(npm.id)).toBe(npm);
  });
});

describe('demo mode', () => {
  it.each(['darwin', 'win32', 'linux'] as const)('generates a consistent %s drive', (platform) => {
    const r: ScanResult = prepareResult(generateDemo({ platform, now: NOW }), { now: NOW });
    expect(r.demo).toBe(true);
    expect(r.root.size).toBeGreaterThan(100 * GB);
    walk(r.root, (n) => {
      if (n.children?.length) expect(n.children.reduce((s, c) => s + c.size, 0)).toBe(n.size);
      expect(sumBreakdown(n)).toBe(n.size);
    });
    const s = new Session(r);
    expect(s.summary().reclaimable).toBeGreaterThan(20 * GB);
    expect(s.candidates('safe').length).toBeGreaterThan(8);
    expect(s.candidates('review').length).toBeGreaterThan(3);
    // fake caches, stale node_modules, installers and personal folders are all present
    const rules = new Set<string>();
    walk(r.root, (n) => n.diagnosis && !n.diagnosis.inherited && rules.add(n.diagnosis.ruleId));
    for (const id of ['node-modules-stale', 'node-modules-active', 'old-installer', 'personal-folder', 'git', 'duplicate-download', 'large-video']) {
      expect(rules, id).toContain(id);
    }
  });

  it('is deterministic for a seed', () => {
    const a = generateDemo({ platform: 'linux', now: NOW, seed: 7 });
    const b = generateDemo({ platform: 'linux', now: NOW, seed: 7 });
    expect(a.root.size).toBe(b.root.size);
  });

  it('uses Windows paths for the Windows demo', () => {
    const r = generateDemo({ platform: 'win32', now: NOW });
    expect(r.home).toBe('C:\\Users\\demo');
    expect(find(r.root, 'npm-cache').path).toBe('C:\\Users\\demo\\AppData\\Local\\npm-cache');
  });
});

describe('CLI report', () => {
  it('renders a readable summary without ANSI codes when color is off', () => {
    const s = new Session(prepareResult(generateDemo({ platform: 'darwin', now: NOW }), { now: NOW }));
    const out = renderReport(s, { color: false, width: 100 });
    expect(out).toContain('Space Radar');
    expect(out).toContain('Reclaimable now:');
    expect(out).toContain('Xcode DerivedData');
    expect(out).toContain('Safe to Clean');
    expect(out).toContain('Review First');
    expect(out).not.toMatch(/\x1b\[/);
  });

  it('adds colours when asked', () => {
    const s = new Session(prepareResult(generateDemo({ platform: 'linux', now: NOW }), { now: NOW }));
    expect(renderReport(s, { color: true })).toMatch(/\x1b\[32m/);
  });
});
