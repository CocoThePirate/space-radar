import { DAY_MS } from '../src/format.js';
import type { ScanNode } from '../src/types.js';

export const NOW = Date.UTC(2026, 11, 11, 12, 0, 0);
export const MB = 1024 * 1024;
export const GB = 1024 * MB;

function join(parent: string, name: string): string {
  const sep = parent.includes('\\') || /^[a-zA-Z]:$/.test(parent) ? '\\' : '/';
  return parent.endsWith(sep) ? parent + name : `${parent}${sep}${name}`;
}

export function file(name: string, size: number, ageDays = 1): (parent: string) => ScanNode {
  return (parent) => ({ id: 0, name, path: join(parent, name), kind: 'file', size, mtimeMs: NOW - ageDays * DAY_MS, fileCount: 1 });
}

export function small(size: number, ageDays = 1, count = 10): (parent: string) => ScanNode {
  return (parent) => ({ id: 0, name: `${count} small files`, path: parent, kind: 'other', size, mtimeMs: NOW - ageDays * DAY_MS, fileCount: count });
}

export function dir(name: string, children: Array<(parent: string) => ScanNode>, markers?: string[]): (parent: string) => ScanNode {
  return (parent) => {
    const p = join(parent, name);
    const kids = children.map((c) => c(p));
    const n: ScanNode = {
      id: 0,
      name,
      path: p,
      kind: 'dir',
      size: kids.reduce((s, k) => s + k.size, 0),
      mtimeMs: kids.reduce((m, k) => Math.max(m, k.mtimeMs), 0),
      fileCount: kids.reduce((s, k) => s + k.fileCount, 0),
      children: kids,
    };
    if (markers) n.markers = markers;
    return n;
  };
}

/** Builds a root node at an absolute path. */
export function root(absPath: string, children: Array<(parent: string) => ScanNode>, markers?: string[]): ScanNode {
  const kids = children.map((c) => c(absPath));
  const name = absPath.split(/[\\/]/).filter(Boolean).pop() ?? absPath;
  const n: ScanNode = {
    id: 0,
    name,
    path: absPath,
    kind: 'dir',
    size: kids.reduce((s, k) => s + k.size, 0),
    mtimeMs: kids.reduce((m, k) => Math.max(m, k.mtimeMs), 0),
    fileCount: kids.reduce((s, k) => s + k.fileCount, 0),
    children: kids,
  };
  if (markers) n.markers = markers;
  return n;
}

export function find(node: ScanNode, name: string): ScanNode {
  const stack = [node];
  while (stack.length) {
    const n = stack.pop()!;
    if (n.name === name) return n;
    stack.push(...(n.children ?? []));
  }
  throw new Error(`node ${name} not found`);
}
