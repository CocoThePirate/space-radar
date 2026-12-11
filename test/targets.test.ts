import { describe, expect, it } from 'vitest';
import { checkDeletable } from '../src/safety/guard.js';
import { defaultSkipPaths } from '../src/scanner/scan.js';
import { defaultScanTarget, resolveScanTarget } from '../src/scanner/targets.js';

describe('default scan target (whole drive)', () => {
  it('uses the drive your home folder is on (Windows)', () => {
    expect(defaultScanTarget('win32', 'C:\\Users\\me')).toBe('C:\\');
    expect(defaultScanTarget('win32', 'd:\\Users\\me')).toBe('D:\\');
  });

  it('falls back to %SystemDrive% for odd home paths on Windows', () => {
    expect(defaultScanTarget('win32', '\\\\server\\home\\me', { SystemDrive: 'E:' })).toBe('E:\\');
    expect(defaultScanTarget('win32', '\\\\server\\home\\me', {})).toBe('C:\\');
  });

  it('uses / on macOS and Linux', () => {
    expect(defaultScanTarget('darwin', '/Users/me')).toBe('/');
    expect(defaultScanTarget('linux', '/home/me')).toBe('/');
  });
});

describe('resolveScanTarget', () => {
  const win = { home: false, platform: 'win32' as const, homeDir: 'C:\\Users\\me', cwd: 'C:\\work' };
  const mac = { home: false, platform: 'darwin' as const, homeDir: '/Users/me', cwd: '/tmp' };

  it('scans the whole drive when no path is given', () => {
    expect(resolveScanTarget(undefined, win)).toEqual({ target: 'C:\\', wholeDrive: true });
    expect(resolveScanTarget(undefined, mac)).toEqual({ target: '/', wholeDrive: true });
  });

  it('--home scans only the home folder', () => {
    expect(resolveScanTarget(undefined, { ...win, home: true })).toEqual({ target: 'C:\\Users\\me', wholeDrive: false });
    expect(resolveScanTarget(undefined, { ...mac, home: true })).toEqual({ target: '/Users/me', wholeDrive: false });
  });

  it('rejects a path together with --home', () => {
    expect(() => resolveScanTarget('/x', { ...mac, home: true })).toThrow(/either/);
  });

  it('resolves explicit paths, ~ and bare drive letters', () => {
    expect(resolveScanTarget('~', mac).target).toBe('/Users/me');
    expect(resolveScanTarget('~/code', mac).target).toBe('/Users/me/code');
    expect(resolveScanTarget('code', mac).target).toBe('/tmp/code');
    expect(resolveScanTarget('~\\code', win).target).toBe('C:\\Users\\me\\code');
    expect(resolveScanTarget('D:', win).target).toBe('D:\\');
    expect(resolveScanTarget('d:\\', win)).toEqual({ target: 'd:\\', wholeDrive: false });
  });
});

describe('whole-drive scans stay safe', () => {
  it('skips virtual filesystems and other mounts on Linux (e.g. WSL /mnt/c)', () => {
    const skip = defaultSkipPaths('linux');
    for (const p of ['/proc', '/sys', '/dev', '/run', '/mnt', '/media']) expect(skip).toContain(p);
  });

  it('skips other volumes and firmlinks on macOS', () => {
    const skip = defaultSkipPaths('darwin');
    expect(skip).toContain('/Volumes');
    expect(skip).toContain('/System/Volumes');
  });

  it('still allows cleanup inside the home folder when the scan root is a drive', () => {
    expect(checkDeletable('C:\\Users\\me\\AppData\\Local\\npm-cache', { platform: 'win32', home: 'C:\\Users\\me', scanRoot: 'C:\\' })).toEqual({ ok: true });
    expect(checkDeletable('/Users/me/.npm', { platform: 'darwin', home: '/Users/me', scanRoot: '/' })).toEqual({ ok: true });
  });

  it('still refuses system folders when the scan root is a drive', () => {
    expect(checkDeletable('C:\\Windows\\Temp', { platform: 'win32', home: 'C:\\Users\\me', scanRoot: 'C:\\' }).ok).toBe(false);
    expect(checkDeletable('C:\\Program Files\\App', { platform: 'win32', home: 'C:\\Users\\me', scanRoot: 'C:\\' }).ok).toBe(false);
    expect(checkDeletable('/usr/local/lib', { platform: 'linux', home: '/home/me', scanRoot: '/' }).ok).toBe(false);
  });
});
