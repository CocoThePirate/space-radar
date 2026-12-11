import path from 'node:path';
import { DAY_MS } from '../format.js';
import type { ScanNode, ScanResult } from '../types.js';

/**
 * Builds a realistic, entirely virtual home folder so people can explore the dashboard
 * (and "delete" things) without touching their real disk. Deterministic for a given seed.
 */

const MB = 1024 * 1024;
const GB = 1024 * MB;

interface Entry {
  /** Home-relative path with forward slashes. */
  p: string;
  size: number;
  age: number;
  kind?: 'file' | 'dir';
  /** Named sub-folders to split a directory into (so drill-down has something to show). */
  sub?: string[];
}

export type DemoPlatform = 'darwin' | 'win32' | 'linux';

const NPM_PKGS = ['typescript', '@babel', 'esbuild', 'react-dom', 'next', 'webpack', 'lodash', '@swc', 'prettier', 'eslint', '@types', 'rollup', 'sass', 'caniuse-lite', 'core-js'];

const COMMON: Entry[] = [
  // Projects
  { p: 'code/portfolio-site/src', size: 31 * MB, age: 2 },
  { p: 'code/portfolio-site/node_modules', size: 0.48 * GB, age: 2, sub: NPM_PKGS },
  { p: 'code/portfolio-site/.git', size: 62 * MB, age: 2 },
  { p: 'code/old-hackathon-2023/src', size: 18 * MB, age: 410 },
  { p: 'code/old-hackathon-2023/node_modules', size: 1.24 * GB, age: 410, sub: NPM_PKGS },
  { p: 'code/old-hackathon-2023/.git', size: 85 * MB, age: 410 },
  { p: 'code/react-dashboard/src', size: 41 * MB, age: 130 },
  { p: 'code/react-dashboard/node_modules', size: 0.89 * GB, age: 130, sub: NPM_PKGS },
  { p: 'code/react-dashboard/.git', size: 40 * MB, age: 130 },
  { p: 'code/rust-raytracer/src', size: 2 * MB, age: 200 },
  { p: 'code/rust-raytracer/target', size: 2.1 * GB, age: 200, sub: ['debug', 'release', 'doc'] },
  { p: 'code/rust-raytracer/.git', size: 12 * MB, age: 200 },
  { p: 'code/ml-experiments/notebooks', size: 350 * MB, age: 95 },
  { p: 'code/ml-experiments/.venv', size: 2.3 * GB, age: 95, sub: ['lib', 'bin', 'include', 'share'] },
  { p: 'code/space-radar/src', size: 4 * MB, age: 0 },
  { p: 'code/space-radar/node_modules', size: 0.21 * GB, age: 0, sub: NPM_PKGS },
  { p: 'code/space-radar/.git', size: 9 * MB, age: 0 },
  // Downloads
  { p: 'Downloads/ubuntu-24.04.1-desktop-amd64.iso', size: 5.8 * GB, age: 210, kind: 'file' },
  { p: 'Downloads/project-assets.zip', size: 340 * MB, age: 95, kind: 'file' },
  { p: 'Downloads/project-assets (1).zip', size: 340 * MB, age: 94, kind: 'file' },
  { p: 'Downloads/wedding-ceremony-4k.mov', size: 8.4 * GB, age: 150, kind: 'file' },
  { p: 'Downloads/tax-return-2025.pdf', size: 4 * MB, age: 200, kind: 'file' },
  { p: 'Downloads/misc', size: 0.6 * GB, age: 20 },
  // Personal
  { p: 'Documents/Thesis', size: 1.4 * GB, age: 40, sub: ['figures', 'drafts', 'data'] },
  { p: 'Documents/Photos-backup-2022.zip', size: 12.2 * GB, age: 700, kind: 'file' },
  { p: 'Documents/Finances', size: 0.3 * GB, age: 30 },
  { p: 'Documents/Work', size: 2.6 * GB, age: 5, sub: ['Clients', 'Invoices', 'Presentations'] },
  { p: 'Pictures/Photo Library', size: 46 * GB, age: 3, sub: ['2021', '2022', '2023', '2024', '2025', '2026'] },
  { p: 'Music/Library', size: 18 * GB, age: 300 },
  { p: '.cargo/registry', size: 2.4 * GB, age: 30, sub: ['cache', 'src', 'index'] },
  { p: '.gradle/caches', size: 3.1 * GB, age: 60, sub: ['modules-2', 'transforms-4', 'jars-9'] },
  { p: '.vscode/extensions', size: 1.1 * GB, age: 10 },
];

const MAC: Entry[] = [
  { p: 'Movies/family-trip-2024.mp4', size: 3.2 * GB, age: 400, kind: 'file' },
  { p: 'Movies/Screen Recordings', size: 4.1 * GB, age: 60 },
  { p: '.npm/_cacache', size: 3.8 * GB, age: 3, sub: ['content-v2', 'index-v5', 'tmp'] },
  { p: 'Downloads/Docker.dmg', size: 620 * MB, age: 200, kind: 'file' },
  { p: 'Downloads/zoomusInstallerFull (2).pkg', size: 90 * MB, age: 8, kind: 'file' },
  { p: 'Downloads/Figma.dmg', size: 250 * MB, age: 12, kind: 'file' },
  { p: 'Library/Developer/Xcode/DerivedData', size: 18.4 * GB, age: 6, sub: ['MyApp-bxqzhkcdwelkfa', 'WeatherKitDemo-gqaxvldpzrtnbe', 'Playground-ahfktyxmqzwrpj', 'SwiftUIDemo-dkalqowpemfnzy', 'ModuleCache.noindex'] },
  { p: 'Library/Developer/Xcode/iOS DeviceSupport', size: 9.2 * GB, age: 90, sub: ['iPhone15,2 17.5.1 (21F90)', 'iPhone16,1 18.2 (22C152)', 'iPad13,4 17.4 (21E219)'] },
  { p: 'Library/Developer/Xcode/Archives', size: 4.1 * GB, age: 120, sub: ['2025-03-14', '2025-08-02', '2026-01-20'] },
  { p: 'Library/Developer/CoreSimulator/Devices', size: 11 * GB, age: 15 },
  { p: 'Library/Caches/Google', size: 2.2 * GB, age: 1 },
  { p: 'Library/Caches/com.apple.Safari', size: 0.6 * GB, age: 1 },
  { p: 'Library/Caches/Homebrew', size: 2.8 * GB, age: 25, sub: ['downloads', 'Cask', 'api'] },
  { p: 'Library/Caches/Yarn', size: 1.9 * GB, age: 70 },
  { p: 'Library/Caches/pip', size: 1.6 * GB, age: 95 },
  { p: 'Library/Caches/com.spotify.client', size: 1.3 * GB, age: 1 },
  { p: 'Library/Containers/com.docker.docker/Data/vms/0/data/Docker.raw', size: 32 * GB, age: 4, kind: 'file' },
  { p: 'Library/Application Support/MobileSync/Backup', size: 22 * GB, age: 180, sub: ['00008110-001A2B3C4D5E6F70', '00008030-000F1E2D3C4B5A69'] },
  { p: 'Library/Application Support/Steam/steamapps/shadercache', size: 1.4 * GB, age: 14 },
  { p: 'Library/Application Support/Steam/steamapps/common', size: 38 * GB, age: 14, sub: ['Hades II', 'Stardew Valley', 'Baldurs Gate 3'] },
  { p: 'Library/Application Support/Slack', size: 0.9 * GB, age: 1 },
  { p: 'Library/Mobile Documents', size: 5.2 * GB, age: 2 },
  { p: '.Trash', size: 3.4 * GB, age: 9 },
];

const WIN: Entry[] = [
  { p: 'Videos/family-trip-2024.mp4', size: 3.2 * GB, age: 400, kind: 'file' },
  { p: 'Videos/Captures', size: 4.1 * GB, age: 60 },
  { p: 'AppData/Local/npm-cache', size: 3.8 * GB, age: 3, sub: ['_cacache', '_logs'] },
  { p: 'Downloads/DockerDesktopInstaller.exe', size: 600 * MB, age: 200, kind: 'file' },
  { p: 'Downloads/ZoomInstallerFull (2).exe', size: 90 * MB, age: 8, kind: 'file' },
  { p: 'Downloads/node-v22.12.0-x64.msi', size: 30 * MB, age: 160, kind: 'file' },
  { p: 'Downloads/FigmaSetup.exe', size: 250 * MB, age: 12, kind: 'file' },
  { p: 'AppData/Local/Temp', size: 6.3 * GB, age: 1, sub: ['chocolatey', 'msedge_url_fetcher', 'vscode-inno-updater', 'WinGet', 'NVIDIA Corporation', '7zS4A1B'] },
  { p: 'AppData/Local/Google/Chrome/User Data/Default/Cache', size: 2.2 * GB, age: 1 },
  { p: 'AppData/Local/Google/Chrome/User Data/Default/Code Cache', size: 0.4 * GB, age: 1 },
  { p: 'AppData/Local/Microsoft/Edge/User Data/Default/Cache', size: 0.7 * GB, age: 3 },
  { p: 'AppData/Local/NVIDIA/DXCache', size: 1.1 * GB, age: 2 },
  { p: 'AppData/Local/D3DSCache', size: 0.3 * GB, age: 2 },
  { p: 'AppData/Local/Docker/wsl/disk/docker_data.vhdx', size: 28 * GB, age: 1, kind: 'file' },
  { p: 'AppData/Local/Packages/CanonicalGroupLimited.Ubuntu24.04LTS_79rhkp1fndgsc/LocalState/ext4.vhdx', size: 14 * GB, age: 3, kind: 'file' },
  { p: 'AppData/Local/Yarn/Cache', size: 1.9 * GB, age: 70 },
  { p: 'AppData/Local/pip/cache', size: 1.6 * GB, age: 95 },
  { p: 'AppData/Local/CrashDumps', size: 0.8 * GB, age: 40 },
  { p: 'AppData/Local/Microsoft/Teams', size: 1.6 * GB, age: 1 },
  { p: 'AppData/Roaming/Code', size: 1.2 * GB, age: 1 },
  { p: 'OneDrive/Documents', size: 24 * GB, age: 2, sub: ['School', 'Taxes', 'Shared'] },
  { p: 'Saved Games', size: 2.3 * GB, age: 30 },
];

const LINUX: Entry[] = [
  { p: 'Videos/family-trip-2024.mp4', size: 3.2 * GB, age: 400, kind: 'file' },
  { p: 'Videos/Screencasts', size: 4.1 * GB, age: 60 },
  { p: '.npm/_cacache', size: 3.8 * GB, age: 3, sub: ['content-v2', 'index-v5', 'tmp'] },
  { p: 'Downloads/code_1.96.2_amd64.deb', size: 100 * MB, age: 120, kind: 'file' },
  { p: 'Downloads/Obsidian-1.7.7.AppImage', size: 120 * MB, age: 10, kind: 'file' },
  { p: 'Downloads/zoom_amd64 (2).deb', size: 90 * MB, age: 8, kind: 'file' },
  { p: '.cache/google-chrome', size: 2.2 * GB, age: 1 },
  { p: '.cache/mozilla', size: 0.9 * GB, age: 1 },
  { p: '.cache/yarn', size: 1.9 * GB, age: 70 },
  { p: '.cache/pip', size: 1.6 * GB, age: 95 },
  { p: '.cache/thumbnails', size: 0.5 * GB, age: 1 },
  { p: '.cache/JetBrains', size: 2.7 * GB, age: 4 },
  { p: '.local/share/Trash', size: 3.4 * GB, age: 9 },
  { p: '.local/share/Steam/steamapps/shadercache', size: 1.4 * GB, age: 14 },
  { p: '.local/share/Steam/steamapps/common', size: 38 * GB, age: 14, sub: ['Hades II', 'Stardew Valley', 'Baldurs Gate 3'] },
  { p: '.android/avd', size: 8.2 * GB, age: 45, sub: ['Pixel_8_API_35.avd', 'Pixel_Tablet_API_34.avd'] },
  { p: 'VirtualBox VMs/win11-dev/win11-dev.vdi', size: 40 * GB, age: 33, kind: 'file' },
  { p: '.local/share/containers', size: 6 * GB, age: 7 },
];

const MARKERS: Record<string, string[]> = {
  'code/portfolio-site': ['.git', 'package.json'],
  'code/old-hackathon-2023': ['.git', 'package.json'],
  'code/react-dashboard': ['.git', 'package.json'],
  'code/rust-raytracer': ['.git', 'Cargo.toml'],
  'code/ml-experiments': ['requirements.txt'],
  'code/ml-experiments/.venv': ['pyvenv.cfg'],
  'code/space-radar': ['.git', 'package.json'],
};

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface DemoOptions {
  platform?: NodeJS.Platform;
  now?: number;
  seed?: number;
}

export function demoHome(platform: NodeJS.Platform): string {
  if (platform === 'win32') return 'C:\\Users\\demo';
  if (platform === 'darwin') return '/Users/demo';
  return '/home/demo';
}

export function generateDemo(options: DemoOptions = {}): ScanResult {
  const platform: DemoPlatform = options.platform === 'win32' ? 'win32' : options.platform === 'darwin' ? 'darwin' : 'linux';
  const now = options.now ?? Date.now();
  const rand = mulberry32(options.seed ?? 42);
  const P = platform === 'win32' ? path.win32 : path.posix;
  const home = demoHome(platform);
  const entries = [...COMMON, ...(platform === 'darwin' ? MAC : platform === 'win32' ? WIN : LINUX)];

  const root: ScanNode = { id: 0, name: P.basename(home), path: home, kind: 'dir', size: 0, mtimeMs: 0, fileCount: 0, children: [] };
  const dirs = new Map<string, ScanNode>([['', root]]);

  const small = (dirPath: string, size: number, mtimeMs: number): ScanNode => {
    const count = Math.max(2, Math.round(size / (120 * 1024)));
    return { id: 0, name: `${count.toLocaleString('en-US')} small files`, path: dirPath, kind: 'other', size, mtimeMs, fileCount: count };
  };

  const ensureDir = (rel: string): ScanNode => {
    const existing = dirs.get(rel);
    if (existing) return existing;
    const parentRel = rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '';
    const parent = ensureDir(parentRel);
    const name = rel.slice(rel.lastIndexOf('/') + 1);
    const node: ScanNode = { id: 0, name, path: P.join(home, ...rel.split('/')), kind: 'dir', size: 0, mtimeMs: 0, fileCount: 0, children: [] };
    if (MARKERS[rel]) node.markers = [...MARKERS[rel]!];
    parent.children!.push(node);
    dirs.set(rel, node);
    return node;
  };

  for (const e of entries) {
    const jitter = rand() * 0.8;
    const mtimeMs = now - (e.age + jitter) * DAY_MS;
    const size = Math.round(e.size * (0.93 + rand() * 0.14));
    const parentRel = e.p.includes('/') ? e.p.slice(0, e.p.lastIndexOf('/')) : '';
    const name = e.p.slice(e.p.lastIndexOf('/') + 1);
    if (e.kind === 'file') {
      ensureDir(parentRel).children!.push({ id: 0, name, path: P.join(home, ...e.p.split('/')), kind: 'file', size, mtimeMs, fileCount: 1 });
      continue;
    }
    const dir = ensureDir(e.p);
    if (e.sub?.length) {
      const weights = e.sub.map(() => 0.25 + rand() ** 1.6);
      const total = weights.reduce((a, b) => a + b, 0);
      const loose = Math.round(size * 0.06);
      e.sub.forEach((s, i) => {
        const part = Math.round(((size - loose) * weights[i]!) / total);
        const subPath = P.join(dir.path, s);
        const m = mtimeMs - rand() * 5 * DAY_MS;
        dir.children!.push({ id: 0, name: s, path: subPath, kind: 'dir', size: 0, mtimeMs: 0, fileCount: 0, children: [small(subPath, part, m)] });
      });
      dir.children!.push(small(dir.path, loose, mtimeMs));
    } else {
      dir.children!.push(small(dir.path, size, mtimeMs));
    }
  }

  // Roll sizes/mtimes up the tree.
  let files = 0;
  let dirCount = 0;
  const finalize = (n: ScanNode): void => {
    if (n.kind !== 'dir') {
      files += n.fileCount;
      return;
    }
    dirCount++;
    n.size = 0;
    n.fileCount = 0;
    n.mtimeMs = 0;
    for (const c of n.children ?? []) {
      finalize(c);
      n.size += c.size;
      n.fileCount += c.fileCount;
      n.mtimeMs = Math.max(n.mtimeMs, c.mtimeMs);
    }
    n.children?.sort((a, b) => b.size - a.size);
  };
  finalize(root);

  const errPaths =
    platform === 'win32'
      ? ['AppData\\Local\\Microsoft\\WindowsApps\\MicrosoftEdge.exe', 'AppData\\Local\\Application Data', 'NTUSER.DAT']
      : platform === 'darwin'
        ? ['Library/Application Support/com.apple.TCC', 'Library/Mail', 'Library/Safari']
        : ['.local/share/containers/storage/overlay/l', '.cache/doc', 'snap/firefox/common/.cache'];

  return {
    root,
    stats: { files, dirs: dirCount, bytes: root.size, skipped: 7, errors: errPaths.length, durationMs: 1840 },
    errors: errPaths.map((p) => ({ path: P.join(home, p), code: platform === 'win32' ? 'EPERM' : 'EACCES' })),
    scannedAt: now,
    platform,
    home,
    demo: true,
  };
}
