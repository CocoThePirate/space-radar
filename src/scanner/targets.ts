import path from 'node:path';

/**
 * What to scan when no path is given: the whole drive your home folder lives on.
 *  - Windows: that drive's root, e.g. C:\  (falls back to %SystemDrive%)
 *  - macOS / Linux: /   (virtual filesystems, other volumes and mounts are skipped,
 *    see defaultSkipPaths, so "/" means the boot drive only)
 */
export function defaultScanTarget(platform: NodeJS.Platform, home: string, env: NodeJS.ProcessEnv = {}): string {
  if (platform === 'win32') {
    const root = path.win32.parse(home).root;
    if (/^[a-zA-Z]:\\$/.test(root)) return root.toUpperCase();
    const sys = env.SystemDrive;
    return sys && /^[a-zA-Z]:$/.test(sys) ? `${sys.toUpperCase()}\\` : 'C:\\';
  }
  return '/';
}

export interface TargetChoice {
  target: string;
  /** True when no path was given and the whole drive is being scanned. */
  wholeDrive: boolean;
}

/** Resolves the CLI's scan target from the positional path and the --home flag. */
export function resolveScanTarget(
  arg: string | undefined,
  opts: { home: boolean; platform: NodeJS.Platform; homeDir: string; env?: NodeJS.ProcessEnv; cwd?: string },
): TargetChoice {
  const p = opts.platform === 'win32' ? path.win32 : path.posix;
  if (arg !== undefined && opts.home) throw new Error('Pass either a path or --home, not both');
  if (opts.home) return { target: opts.homeDir, wholeDrive: false };
  if (arg === undefined) return { target: defaultScanTarget(opts.platform, opts.homeDir, opts.env), wholeDrive: true };
  let expanded = arg;
  if (arg === '~') expanded = opts.homeDir;
  else if (arg.startsWith('~/') || arg.startsWith('~\\')) expanded = p.join(opts.homeDir, arg.slice(2));
  // "C:" alone means "current directory on C:" to Windows; users always mean the drive root.
  if (opts.platform === 'win32' && /^[a-zA-Z]:$/.test(expanded)) expanded += '\\';
  return { target: p.resolve(opts.cwd ?? process.cwd(), expanded), wholeDrive: false };
}
