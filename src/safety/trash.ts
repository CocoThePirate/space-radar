import { promises as fsp } from 'node:fs';
import { normalizePath } from '../diagnose/paths.js';
import { checkDeletable, type GuardContext } from './guard.js';

export type TrashFn = (paths: string[]) => Promise<void>;

export interface TrashDeps {
  /** Moves paths to the OS Trash / Recycle Bin. Defaults to the `trash` package. */
  trash?: TrashFn;
  realpath?: (p: string) => Promise<string>;
}

export class GuardError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GuardError';
  }
}

async function defaultTrash(paths: string[]): Promise<void> {
  const mod = await import('trash');
  await mod.default(paths, { glob: false });
}

/**
 * Moves one path to the OS Trash after re-checking the guard against both the requested
 * path and its real (symlink-resolved) location. Never deletes permanently.
 */
export async function moveToTrash(target: string, ctx: GuardContext, deps: TrashDeps = {}): Promise<void> {
  const first = checkDeletable(target, ctx);
  if (!first.ok) throw new GuardError(first.reason);

  const realpath = deps.realpath ?? ((p: string) => fsp.realpath(p));
  let real: string;
  try {
    real = await realpath(target);
  } catch (err) {
    const code = (err as { code?: string }).code;
    throw new GuardError(code === 'ENOENT' ? 'It no longer exists (already deleted?)' : `Cannot access it (${code ?? 'error'})`);
  }
  // If any part of the path is a symlink/junction pointing elsewhere, refuse: the guard
  // checked the link location, not the thing that would actually be trashed.
  const caseInsensitive = ctx.platform === 'win32' || ctx.platform === 'darwin';
  const same = caseInsensitive
    ? normalizePath(real).norm === normalizePath(target).norm
    : real.replace(/\/+$/, '') === target.replace(/\/+$/, '');
  if (!same) {
    throw new GuardError('Path resolves through a symlink or junction; refusing to follow it');
  }
  const second = checkDeletable(real, ctx);
  if (!second.ok) throw new GuardError(second.reason);

  await (deps.trash ?? defaultTrash)([target]);
}
