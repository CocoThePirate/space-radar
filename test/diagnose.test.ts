import { describe, expect, it } from 'vitest';
import { diagnoseTree } from '../src/diagnose/diagnose.js';
import { containsSegs, endsWithSegs, normalizePath } from '../src/diagnose/paths.js';
import { isStaleProject, matchRule, projectActivityMs, STALE_DAYS } from '../src/diagnose/rules.js';
import { DAY_MS } from '../src/format.js';
import type { ScanNode } from '../src/types.js';
import { dir, file, find, GB, MB, NOW, root, small } from './helpers.js';

/** Classify a single synthetic node at an absolute path. */
function classify(absPath: string, opts: { kind?: 'file' | 'dir'; size?: number; ageDays?: number; home?: string; parent?: ScanNode; markers?: string[] } = {}) {
  const name = absPath.split(/[\\/]/).filter(Boolean).pop()!;
  const node: ScanNode = {
    id: 0,
    name,
    path: absPath,
    kind: opts.kind ?? 'dir',
    size: opts.size ?? 100 * MB,
    mtimeMs: NOW - (opts.ageDays ?? 1) * DAY_MS,
    fileCount: 1,
    markers: opts.markers,
  };
  return matchRule({ node, parent: opts.parent, np: normalizePath(absPath), name: name.toLowerCase(), now: NOW, home: opts.home ? normalizePath(opts.home) : null });
}

describe('path helpers', () => {
  it('normalizes Windows and POSIX paths the same way', () => {
    expect(normalizePath('C:\\Users\\Me\\AppData\\')).toMatchObject({ norm: 'c:/users/me/appdata', drive: 'c:', segs: ['users', 'me', 'appdata'] });
    expect(normalizePath('/Users/Me//Library/')).toMatchObject({ norm: '/users/me/library', drive: null, segs: ['users', 'me', 'library'] });
    expect(normalizePath('\\\\server\\share').unc).toBe(true);
  });

  it('matches segment patterns with wildcards', () => {
    const segs = ['users', 'me', 'appdata', 'local', 'google', 'chrome', 'user data', 'profile 1', 'cache'];
    expect(endsWithSegs(segs, ['user data', '*', 'cache'])).toBe(true);
    expect(endsWithSegs(segs, ['user data', 'cache'])).toBe(false);
    expect(containsSegs(segs, ['google', 'chrome'])).toBe(true);
    expect(containsSegs(segs, ['chrome', 'google'])).toBe(false);
  });
});

describe('system locations are Keep + locked', () => {
  const cases = [
    'C:\\Windows',
    'C:\\Windows\\System32',
    'C:\\Program Files',
    'D:\\Program Files (x86)\\Steam',
    'C:\\ProgramData',
    'C:\\pagefile.sys',
    '/System',
    '/System/Library/Frameworks',
    '/Library',
    '/Applications',
    '/Applications/Xcode.app',
    '/usr',
    '/usr/local/lib',
    '/bin',
    '/etc',
    '/var/lib',
    '/boot',
  ];
  it.each(cases)('%s', (p) => {
    const d = classify(p, { kind: p.endsWith('.sys') ? 'file' : 'dir' });
    expect(d).toMatchObject({ category: 'keep', ruleId: 'system', locked: true, action: 'none' });
  });

  it('does not treat a user’s own ~/Library or ~/Applications as system', () => {
    expect(classify('/Users/me/Library')?.ruleId).not.toBe('system');
    expect(classify('/home/me/bin')?.ruleId).not.toBe('system');
    expect(classify('C:\\Users\\me\\AppData')?.ruleId).not.toBe('system');
  });

  it('.git, .ssh and .gnupg are locked anywhere', () => {
    expect(classify('/Users/me/code/app/.git')).toMatchObject({ category: 'keep', ruleId: 'git', locked: true });
    expect(classify('C:\\Users\\me\\src\\tool\\.git')).toMatchObject({ category: 'keep', locked: true });
    expect(classify('/home/me/.ssh')).toMatchObject({ category: 'keep', ruleId: 'secrets', locked: true });
    expect(classify('/home/me/.gnupg')).toMatchObject({ locked: true });
  });
});

describe('safe-to-clean caches (macOS / Windows / Linux)', () => {
  const home = { mac: '/Users/me', win: 'C:\\Users\\me', linux: '/home/me' };
  const cases: Array<[string, string, string?]> = [
    ['/Users/me/.npm', 'npm-cache'],
    ['C:\\Users\\me\\AppData\\Local\\npm-cache', 'npm-cache'],
    ['/home/me/.local/share/pnpm/store', 'pnpm-store'],
    ['C:\\Users\\me\\AppData\\Local\\pnpm\\store', 'pnpm-store'],
    ['/Users/me/Library/Caches/Yarn', 'yarn-cache'],
    ['C:\\Users\\me\\AppData\\Local\\Yarn\\Cache', 'yarn-cache'],
    ['/home/me/.cache/yarn', 'yarn-cache'],
    ['/home/me/.cache/pip', 'pip-cache'],
    ['/Users/me/Library/Caches/pip', 'pip-cache'],
    ['C:\\Users\\me\\AppData\\Local\\pip\\cache', 'pip-cache'],
    ['/home/me/.cargo/registry', 'cargo-cache'],
    ['C:\\Users\\me\\.cargo\\git', 'cargo-cache'],
    ['/home/me/.gradle/caches', 'gradle-maven-cache'],
    ['/Users/me/.m2/repository', 'gradle-maven-cache'],
    ['/home/me/go/pkg/mod', 'go-mod-cache'],
    ['/Users/me/Library/Developer/Xcode/DerivedData', 'xcode-deriveddata'],
    ['/Users/me/Library/Developer/Xcode/iOS DeviceSupport', 'xcode-device-support'],
    ['C:\\Program Files (x86)\\Steam\\steamapps\\shadercache', 'system'], // system wins: locked
    ['D:\\SteamLibrary\\steamapps\\shadercache', 'shader-cache'],
    ['/home/me/.local/share/Steam/steamapps/shadercache', 'shader-cache'],
    ['C:\\Users\\me\\AppData\\Local\\NVIDIA\\DXCache', 'shader-cache'],
    ['C:\\Users\\me\\AppData\\Local\\D3DSCache', 'shader-cache'],
    ['C:\\Users\\me\\AppData\\Local\\Google\\Chrome\\User Data\\Default\\Cache', 'browser-cache'],
    ['C:\\Users\\me\\AppData\\Local\\Microsoft\\Edge\\User Data\\Profile 2\\Code Cache', 'browser-cache'],
    ['/Users/me/Library/Caches/Google', 'browser-cache'],
    ['/Users/me/Library/Caches/com.apple.Safari', 'browser-cache'],
    ['/home/me/.cache/mozilla', 'browser-cache'],
    ['/home/me/.mozilla/firefox/Profiles/abc.default/cache2', 'browser-cache'],
    ['/Users/me/Library/Caches/Homebrew', 'homebrew-cache'],
    ['/Users/me/Library/Caches/com.spotify.client', 'user-caches'],
    ['/home/me/.cache/thumbnails', 'user-caches'],
    ['C:\\Users\\me\\AppData\\Local\\Temp\\chocolatey', 'temp'],
    ['C:\\Users\\me\\AppData\\Local\\CrashDumps', 'crash-dumps'],
  ];
  it.each(cases)('%s → %s', (p, ruleId) => {
    const h = p.startsWith('/Users') ? home.mac : p.startsWith('/home') ? home.linux : home.win;
    const d = classify(p, { home: h });
    expect(d?.ruleId).toBe(ruleId);
    if (ruleId !== 'system') {
      expect(d?.category).toBe('safe');
      expect(d?.action).toBe('trash');
      expect(d?.reason.length).toBeGreaterThan(20);
    }
  });

  it('labels browsers', () => {
    expect(classify('C:\\Users\\me\\AppData\\Local\\Microsoft\\Edge\\User Data\\Default\\Cache')?.label).toContain('Edge');
    expect(classify('/home/me/.cache/mozilla')?.label).toContain('Firefox');
  });

  it('OS Trash is safe but must be emptied from the OS (manual)', () => {
    expect(classify('/Users/me/.Trash')).toMatchObject({ category: 'safe', ruleId: 'os-trash', action: 'manual' });
    expect(classify('/home/me/.local/share/Trash')).toMatchObject({ category: 'safe', action: 'manual' });
    expect(classify('D:\\$Recycle.Bin')).toMatchObject({ category: 'safe', action: 'manual' });
  });

  it('does not mark the cache *containers* themselves (only their contents)', () => {
    expect(classify('/Users/me/Library/Caches', { home: home.mac })).toBeUndefined();
    expect(classify('/home/me/.cache', { home: home.linux })).toBeUndefined();
    expect(classify('C:\\Users\\me\\AppData\\Local\\Temp', { home: home.win })).toBeUndefined();
  });

  it('npm reason explains why it is safe', () => {
    expect(classify('/Users/me/.npm')?.reason).toMatch(/npm install/);
  });
});

describe('installers in Downloads', () => {
  it('old installers are safe', () => {
    for (const p of ['/Users/me/Downloads/Docker.dmg', 'C:\\Users\\me\\Downloads\\setup.exe', 'C:\\Users\\me\\Downloads\\node.msi', '/home/me/Downloads/ubuntu.iso', '/home/me/Downloads/app.AppImage']) {
      expect(classify(p, { kind: 'file', ageDays: 90 })).toMatchObject({ category: 'safe', ruleId: 'old-installer' });
    }
  });

  it('recent installers need review', () => {
    expect(classify('/Users/me/Downloads/Figma.dmg', { kind: 'file', ageDays: 3 })).toMatchObject({ category: 'review', ruleId: 'new-installer' });
  });

  it('installers outside Downloads are not flagged as installers', () => {
    expect(classify('/Users/me/Documents/tool.dmg', { kind: 'file', ageDays: 300, size: 10 * MB })).toBeUndefined();
  });
});

describe('review-first items', () => {
  it('large archives and videos', () => {
    expect(classify('/Users/me/Documents/photos.zip', { kind: 'file', size: 2 * GB })).toMatchObject({ category: 'review', ruleId: 'large-archive' });
    expect(classify('/home/me/data.tar.gz', { kind: 'file', size: 300 * MB })).toMatchObject({ category: 'review', ruleId: 'large-archive' });
    expect(classify('C:\\Users\\me\\Videos\\trip.mp4', { kind: 'file', size: 4 * GB })).toMatchObject({ category: 'review', ruleId: 'large-video' });
  });

  it('small archives/videos are not flagged', () => {
    expect(classify('/home/me/x.zip', { kind: 'file', size: 2 * MB })).toBeUndefined();
    expect(classify('/home/me/clip.mp4', { kind: 'file', size: 20 * MB })).toBeUndefined();
  });

  it('duplicate-looking downloads', () => {
    expect(classify('/Users/me/Downloads/report (1).pdf', { kind: 'file', size: 5 * MB })).toMatchObject({ category: 'review', ruleId: 'duplicate-download' });
    expect(classify('C:\\Users\\me\\Downloads\\ZoomInstaller (2).exe', { kind: 'file', size: 80 * MB, ageDays: 200 })).toMatchObject({ category: 'review', ruleId: 'duplicate-download' });
  });

  it('backups', () => {
    expect(classify('/Users/me/Library/Application Support/MobileSync/Backup')).toMatchObject({ category: 'review', ruleId: 'device-backup' });
    expect(classify('/home/me/db-backup-2024', { size: 3 * GB })).toMatchObject({ category: 'review', ruleId: 'backup' });
    expect(classify('/home/me/site.bak', { kind: 'file', size: 300 * MB })).toMatchObject({ category: 'review' });
  });

  it('Docker / WSL / VM disks are review, never green', () => {
    expect(classify('/Users/me/Library/Containers/com.docker.docker')).toMatchObject({ category: 'review', ruleId: 'vm-disk-image' });
    expect(classify('C:\\Users\\me\\AppData\\Local\\Docker\\wsl\\disk\\docker_data.vhdx', { kind: 'file', size: 30 * GB })).toMatchObject({ category: 'review' });
    expect(classify('C:\\Users\\me\\AppData\\Local\\Packages\\Ubuntu\\LocalState\\ext4.vhdx', { kind: 'file', size: 10 * GB })).toMatchObject({ category: 'review' });
    expect(classify('/home/me/VirtualBox VMs')).toMatchObject({ category: 'review' });
    expect(classify('/home/me/.android/avd')).toMatchObject({ category: 'review' });
  });

  it('any file over 1 GB is at least review', () => {
    expect(classify('/home/me/weird.dat', { kind: 'file', size: 2 * GB })).toMatchObject({ category: 'review', ruleId: 'huge-file' });
  });
});

describe('stale node_modules detection', () => {
  const project = (ageDays: number, nmAge = 1) =>
    root('/Users/me/code/app', [dir('src', [small(1 * MB, ageDays)]), file('package.json', 2000, ageDays), dir('node_modules', [small(500 * MB, nmAge)])], ['package.json']);

  it(`is safe when the project hasn't been touched in ${STALE_DAYS}+ days`, () => {
    const p = project(STALE_DAYS + 5);
    diagnoseTree(p, { now: NOW });
    expect(find(p, 'node_modules').diagnosis).toMatchObject({ category: 'safe', ruleId: 'node-modules-stale', action: 'trash' });
    expect(find(p, 'node_modules').diagnosis!.reason).toMatch(/npm install/);
  });

  it('is review (not safe) in an active project', () => {
    const p = project(3);
    diagnoseTree(p, { now: NOW });
    expect(find(p, 'node_modules').diagnosis).toMatchObject({ category: 'review', ruleId: 'node-modules-active' });
  });

  it('ignores node_modules / .git timestamps when judging activity', () => {
    // node_modules itself was just reinstalled, but the source is old => still stale
    const p = root(
      '/home/me/code/app',
      [dir('src', [small(MB, 400)]), dir('node_modules', [small(500 * MB, 0)]), dir('.git', [small(5 * MB, 0)])],
      ['package.json', '.git'],
    );
    expect(projectActivityMs(p)).toBe(NOW - 400 * DAY_MS);
    expect(isStaleProject(p, NOW)).toBe(true);
    diagnoseTree(p, { now: NOW });
    expect(find(p, 'node_modules').diagnosis?.ruleId).toBe('node-modules-stale');
  });

  it('treats the boundary (exactly 60 days) as stale and 59 as active', () => {
    expect(isStaleProject(project(STALE_DAYS), NOW)).toBe(true);
    expect(isStaleProject(project(STALE_DAYS - 1), NOW)).toBe(false);
  });

  it('nested node_modules inherit the outer verdict', () => {
    const p = root('/home/me/code/app', [dir('src', [small(MB, 200)]), dir('node_modules', [dir('pkg', [dir('node_modules', [small(10 * MB, 1)])])])], ['package.json']);
    diagnoseTree(p, { now: NOW });
    const inner = find(find(p, 'pkg'), 'node_modules');
    expect(inner.diagnosis).toMatchObject({ ruleId: 'node-modules-stale', inherited: true });
  });

  it('packages inside node_modules are not mistaken for projects', () => {
    const p = root(
      '/home/me/code/app',
      [dir('src', [small(MB, 2)]), dir('node_modules', [dir('typescript', [small(50 * MB, 300)], ['package.json']), dir('react', [small(5 * MB, 300)], ['package.json'])])],
      ['package.json'],
    );
    diagnoseTree(p, { now: NOW });
    const nm = find(p, 'node_modules');
    expect(find(nm, 'typescript').diagnosis).toMatchObject({ ruleId: 'node-modules-active', inherited: true });
    expect(nm.breakdown).toMatchObject({ review: 55 * MB, keep: 0 });
  });

  it('Rust target and Python venvs follow the same staleness rule', () => {
    const rust = root('/home/me/code/rt', [dir('src', [small(MB, 120)]), dir('target', [small(2 * GB, 120)])], ['Cargo.toml']);
    diagnoseTree(rust, { now: NOW });
    expect(find(rust, 'target').diagnosis?.ruleId).toBe('rust-target');

    const py = root('/home/me/code/ml', [dir('notebooks', [small(MB, 100)]), dir('.venv', [small(GB, 100)], ['pyvenv.cfg'])], ['requirements.txt']);
    diagnoseTree(py, { now: NOW });
    expect(find(py, '.venv').diagnosis?.ruleId).toBe('python-venv');

    const activePy = root('/home/me/code/ml', [dir('notebooks', [small(MB, 1)]), dir('.venv', [small(GB, 1)], ['pyvenv.cfg'])], ['requirements.txt']);
    diagnoseTree(activePy, { now: NOW });
    expect(find(activePy, '.venv').diagnosis?.category).not.toBe('safe');
  });
});

describe('diagnoseTree', () => {
  const home = '/Users/me';
  const build = () =>
    root(home, [
      dir('code', [
        dir('live', [dir('src', [small(5 * MB, 2)]), dir('node_modules', [small(300 * MB, 2)]), dir('.git', [small(20 * MB, 2)])], ['package.json', '.git']),
        dir('old', [dir('src', [small(5 * MB, 300)]), dir('node_modules', [small(700 * MB, 300)]), dir('.git', [small(20 * MB, 300)])], ['package.json', '.git']),
      ]),
      dir('Documents', [file('taxes.pdf', 3 * MB, 10), file('backup.zip', 2 * GB, 500)]),
      dir('Library', [dir('Caches', [dir('com.spotify.client', [small(400 * MB)]), dir('Google', [small(900 * MB)])])]),
      dir('.npm', [small(2 * GB)]),
      dir('stuff', [small(50 * MB)]),
    ]);

  it('classifies a realistic home folder', () => {
    const r = build();
    diagnoseTree(r, { now: NOW, home });
    expect(find(find(r, 'live'), 'src').diagnosis).toMatchObject({ category: 'keep', ruleId: 'active-project', inherited: true });
    expect(find(r, 'live').diagnosis).toMatchObject({ category: 'keep', ruleId: 'active-project', locked: false });
    expect(find(r, 'old').diagnosis).toMatchObject({ category: 'keep', ruleId: 'project-source' });
    expect(find(find(r, 'old'), 'node_modules').diagnosis?.category).toBe('safe');
    expect(find(find(r, 'old'), '.git').diagnosis).toMatchObject({ locked: true });
    expect(find(r, 'Documents').diagnosis).toMatchObject({ category: 'keep', ruleId: 'personal-folder' });
    expect(find(r, 'backup.zip').diagnosis?.category).toBe('review'); // own rule beats the inherited keep
    expect(find(r, 'taxes.pdf').diagnosis).toMatchObject({ category: 'keep', inherited: true });
    expect(find(r, 'com.spotify.client').diagnosis?.ruleId).toBe('user-caches');
    expect(find(r, 'Google').diagnosis?.ruleId).toBe('browser-cache');
    expect(find(r, 'stuff').diagnosis).toBeUndefined();
  });

  it('computes per-bucket breakdowns that add up to the total size', () => {
    const r = build();
    const { breakdown } = diagnoseTree(r, { now: NOW, home });
    const sum = breakdown.safe + breakdown.review + breakdown.keep + breakdown.unknown;
    expect(sum).toBe(r.size);
    expect(breakdown.safe).toBe(700 * MB + 400 * MB + 900 * MB + 2 * GB);
    expect(breakdown.review).toBe(300 * MB + 2 * GB); // active node_modules + backup.zip
    expect(breakdown.unknown).toBe(50 * MB);
    for (const n of [find(r, 'code'), find(r, 'Library')]) {
      const b = n.breakdown!;
      expect(b.safe + b.review + b.keep + b.unknown).toBe(n.size);
    }
  });

  it('propagates lockedInside', () => {
    const r = build();
    diagnoseTree(r, { now: NOW, home });
    expect(find(r, 'old').lockedInside).toBe(true);
    expect(find(r, 'code').lockedInside).toBe(true);
    expect(find(r, '.npm').lockedInside).toBe(false);
  });

  it('everything under a locked folder stays locked even if a safe rule would match', () => {
    const sys = root('/usr', [dir('local', [dir('lib', [dir('node_modules', [small(100 * MB, 500)])])])]);
    diagnoseTree(sys, { now: NOW });
    expect(find(sys, 'node_modules').diagnosis).toMatchObject({ category: 'keep', locked: true });
  });

  it('a .git inside a safe cache marks the cache lockedInside', () => {
    const r = root('/Users/me', [dir('.npm', [dir('weird', [dir('.git', [small(MB)])])])]);
    diagnoseTree(r, { now: NOW, home: '/Users/me' });
    expect(find(r, '.npm').diagnosis?.category).toBe('safe');
    expect(find(r, '.npm').lockedInside).toBe(true);
  });
});
