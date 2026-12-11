import { describe, expect, it, vi } from 'vitest';
import { checkDeletable, type GuardContext } from '../src/safety/guard.js';
import { GuardError, moveToTrash } from '../src/safety/trash.js';

const mac: GuardContext = { platform: 'darwin', home: '/Users/me', scanRoot: '/Users/me' };
const linux: GuardContext = { platform: 'linux', home: '/home/me', scanRoot: '/home/me' };
const win: GuardContext = { platform: 'win32', home: 'C:\\Users\\me', scanRoot: 'C:\\Users\\me' };
const macRoot: GuardContext = { ...mac, scanRoot: '/' };
const linuxRoot: GuardContext = { ...linux, scanRoot: '/' };
const winDrive: GuardContext = { ...win, scanRoot: 'C:\\' };

const denied = (p: string, ctx: GuardContext) => {
  const r = checkDeletable(p, ctx);
  expect(r.ok, `${p} should be denied`).toBe(false);
  return r.ok ? '' : r.reason;
};
const allowed = (p: string, ctx: GuardContext) => {
  const r = checkDeletable(p, ctx);
  expect(r, `${p} should be allowed`).toEqual({ ok: true });
};

describe('safe-delete guard: protected system paths can never be deleted', () => {
  it.each([
    '/', '/System', '/System/Library/CoreServices', '/Library', '/Library/Caches', '/Applications', '/Applications/Safari.app',
    '/usr', '/usr/local/bin/node', '/bin', '/sbin', '/private/var/folders', '/etc', '/var', '/opt/homebrew', '/cores',
  ])('macOS %s', (p) => {
    denied(p, macRoot);
  });

  it.each(['/', '/usr', '/usr/lib/x86_64-linux-gnu', '/bin', '/lib', '/lib64', '/etc/passwd', '/boot', '/var/lib/docker', '/proc/1', '/sys', '/dev/sda', '/snap', '/opt', '/run'])(
    'Linux %s',
    (p) => {
      denied(p, linuxRoot);
    },
  );

  it.each([
    'C:\\', 'C:/', 'C:\\Windows', 'C:\\Windows\\System32', 'c:\\windows\\temp\\x', 'C:\\Program Files', 'C:\\Program Files\\Git',
    'C:\\Program Files (x86)', 'C:\\ProgramData', 'C:\\ProgramData\\Microsoft', 'C:\\pagefile.sys', 'C:\\hiberfil.sys',
    'C:\\System Volume Information', 'C:\\Recovery', 'D:\\Program Files\\App',
  ])('Windows %s', (p) => {
    denied(p, winDrive);
  });
});

describe('safe-delete guard: home and user structure', () => {
  it('refuses the home folder and its parents', () => {
    denied('/Users/me', mac);
    denied('/Users', macRoot);
    denied('/home/me', linux);
    denied('/home', linuxRoot);
    denied('C:\\Users\\me', win);
    denied('C:\\Users', winDrive);
    denied('c:\\users\\ME', win); // case-insensitive on Windows
  });

  it('refuses other users’ profile folders', () => {
    denied('/Users/someone', macRoot);
    denied('/home/other', linuxRoot);
    denied('C:\\Users\\Public', winDrive);
  });

  it('refuses personal and structural folders themselves', () => {
    for (const p of ['/Users/me/Documents', '/Users/me/Desktop', '/Users/me/Downloads', '/Users/me/Pictures', '/Users/me/Library', '/Users/me/Library/Caches', '/Users/me/Library/Application Support', '/Users/me/Library/Developer', '/Users/me/.Trash']) {
      denied(p, mac);
    }
    for (const p of ['C:\\Users\\me\\AppData', 'C:\\Users\\me\\AppData\\Local', 'C:\\Users\\me\\AppData\\Roaming', 'C:\\Users\\me\\AppData\\Local\\Temp', 'C:\\Users\\me\\OneDrive', 'C:\\Users\\me\\Documents']) {
      denied(p, win);
    }
    for (const p of ['/home/me/.cache', '/home/me/.config', '/home/me/.local', '/home/me/.local/share', '/home/me/.local/share/Trash']) {
      denied(p, linux);
    }
  });

  it('refuses anything inside .git, .ssh, keychains, iCloud and credential stores', () => {
    denied('/Users/me/code/app/.git', mac);
    denied('/Users/me/code/app/.git/objects/pack', mac);
    denied('C:\\Users\\me\\src\\x\\.GIT\\objects', win);
    denied('/home/me/.ssh/id_ed25519', linux);
    denied('/home/me/.gnupg', linux);
    denied('/home/me/.aws/credentials', linux);
    denied('/Users/me/Library/Keychains/login.keychain-db', mac);
    denied('/Users/me/Library/Mobile Documents/com~apple~CloudDocs/big.zip', mac);
    denied('C:\\Users\\me\\AppData\\Roaming\\Microsoft\\Credentials\\x', win);
  });

  it('refuses paths outside the scanned folder', () => {
    const ctx: GuardContext = { ...mac, scanRoot: '/Users/me/code' };
    expect(denied('/Users/me/.npm', ctx)).toMatch(/outside the scanned folder/);
    expect(denied('/Users/me/code', ctx)).toMatch(/outside the scanned folder/); // the root itself
    expect(denied('/Users/me/codex/node_modules', ctx)).toMatch(/outside/); // prefix trick
    allowed('/Users/me/code/app/node_modules', ctx);
  });

  it('is case-sensitive about scope on Linux', () => {
    const ctx: GuardContext = { ...linux, scanRoot: '/home/me/proj' };
    denied('/home/me/Proj/node_modules', ctx);
    allowed('/home/me/proj/node_modules', ctx);
  });
});

describe('safe-delete guard: malformed input', () => {
  it.each([
    ['', mac],
    ['   ', mac],
    ['relative/path', mac],
    ['node_modules', win],
    ['/Users/me/code/../../../etc', mac],
    ['/Users/me/./.npm', mac],
    ['C:\\Users\\me\\..\\..\\Windows', win],
    ['\\\\?\\C:\\Windows', win],
    ['\\\\.\\PhysicalDrive0', win],
    ['\\\\server\\share\\x', win],
    ['C:\\Users\\me\\*', win],
    ['/Users/me/.npm\0/x', mac],
    ['/home/me/.npm', win], // POSIX path while on Windows is not absolute
  ] as const)('%j', (p, ctx) => {
    denied(p, ctx);
  });
});

describe('safe-delete guard: legitimate cleanup targets are allowed', () => {
  it.each([
    ['/Users/me/.npm', mac],
    ['/Users/me/Library/Developer/Xcode/DerivedData', mac],
    ['/Users/me/Library/Caches/com.spotify.client', mac],
    ['/Users/me/code/old/node_modules', mac],
    ['/Users/me/Downloads/Docker.dmg', mac],
    ['/home/me/.cache/pip', linux],
    ['/home/me/.cargo/registry', linux],
    ['C:\\Users\\me\\AppData\\Local\\npm-cache', win],
    ['C:\\Users\\me\\AppData\\Local\\Temp\\chocolatey', win],
    ['C:\\Users\\me\\AppData\\Local\\Google\\Chrome\\User Data\\Default\\Cache', win],
    ['D:\\SteamLibrary\\steamapps\\shadercache', { ...win, scanRoot: 'D:\\' }],
  ] as const)('%s', (p, ctx) => {
    allowed(p, ctx);
  });
});

describe('moveToTrash', () => {
  it('trashes an allowed path', async () => {
    const trash = vi.fn(async () => {});
    await moveToTrash('/Users/me/.npm', mac, { trash, realpath: async (p) => p });
    expect(trash).toHaveBeenCalledWith(['/Users/me/.npm']);
  });

  it('never calls trash for a protected path', async () => {
    const trash = vi.fn(async () => {});
    await expect(moveToTrash('/System', macRoot, { trash, realpath: async (p) => p })).rejects.toBeInstanceOf(GuardError);
    await expect(moveToTrash('C:\\Windows', winDrive, { trash, realpath: async (p) => p })).rejects.toBeInstanceOf(GuardError);
    expect(trash).not.toHaveBeenCalled();
  });

  it('refuses when the path resolves through a symlink/junction', async () => {
    const trash = vi.fn(async () => {});
    await expect(
      moveToTrash('/Users/me/.npm', mac, { trash, realpath: async () => '/Users/me/code/app' }),
    ).rejects.toThrow(/symlink|junction/);
    expect(trash).not.toHaveBeenCalled();
  });

  it('tolerates case differences from realpath on Windows', async () => {
    const trash = vi.fn(async () => {});
    await moveToTrash('C:\\Users\\me\\AppData\\Local\\npm-cache', win, { trash, realpath: async () => 'C:\\Users\\Me\\AppData\\Local\\npm-cache' });
    expect(trash).toHaveBeenCalledOnce();
  });

  it('reports a vanished path clearly', async () => {
    const trash = vi.fn(async () => {});
    const realpath = async () => {
      throw Object.assign(new Error('nope'), { code: 'ENOENT' });
    };
    await expect(moveToTrash('/Users/me/.npm', mac, { trash, realpath })).rejects.toThrow(/no longer exists/);
    expect(trash).not.toHaveBeenCalled();
  });
});
