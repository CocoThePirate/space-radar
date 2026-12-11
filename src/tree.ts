import { emptyBreakdown, type Category, type ScanNode } from './types.js';

export interface PruneOptions {
  /** Children smaller than this fraction of their parent are folded into "N smaller items". Default 0.002. */
  minFraction?: number;
  /** Absolute floor, as a fraction of the whole scan. Default 0.00002 (min 256 KiB). */
  minRootFraction?: number;
  /** Max regular children kept per folder. Default 120. */
  maxChildren?: number;
  /** Diagnosed cleanup candidates at least this big are always kept so they stay actionable. Default 1 MiB. */
  keepActionableMinBytes?: number;
}

function isActionable(n: ScanNode): boolean {
  return !!n.diagnosis && !n.diagnosis.inherited && (n.diagnosis.category === 'safe' || n.diagnosis.category === 'review');
}

/**
 * Shrinks a full scan tree to something a browser can render comfortably, folding small
 * entries into one "N smaller items" node per folder (sizes and breakdowns are preserved,
 * so totals never change). Assigns stable ids. Mutates and returns `root`.
 */
export function pruneTree(root: ScanNode, options: PruneOptions = {}): ScanNode {
  const minFraction = options.minFraction ?? 0.002;
  const absMin = Math.max(256 * 1024, root.size * (options.minRootFraction ?? 0.00002));
  const maxChildren = options.maxChildren ?? 120;
  const actionableMin = options.keepActionableMinBytes ?? 1024 * 1024;
  let nextId = 1;

  function visit(node: ScanNode): void {
    node.id = nextId++;
    if (!node.children || node.children.length === 0) {
      if (node.children) delete node.children;
      return;
    }
    const threshold = Math.max(absMin, node.size * minFraction);
    const kept: ScanNode[] = [];
    const dropped: ScanNode[] = [];
    let regular = 0;
    let extra = 0;
    const sorted = [...node.children].sort((a, b) => b.size - a.size || a.name.localeCompare(b.name));
    for (const c of sorted) {
      if (c.size >= threshold && regular < maxChildren && c.kind !== 'other') {
        kept.push(c);
        regular++;
      } else if (isActionable(c) && c.size >= actionableMin && extra < maxChildren) {
        kept.push(c);
        extra++;
      } else if (c.kind === 'other' && c.size >= threshold) {
        kept.push(c);
      } else {
        dropped.push(c);
      }
    }
    if (dropped.length === 1 && dropped[0]!.kind === 'other') {
      kept.push(dropped[0]!);
    } else if (dropped.length > 0) {
      const merged: ScanNode = {
        id: 0,
        name: `${dropped.length.toLocaleString('en-US')} smaller items`,
        path: node.path,
        kind: 'other',
        size: 0,
        mtimeMs: 0,
        fileCount: 0,
        breakdown: emptyBreakdown(),
        lockedInside: false,
      };
      for (const d of dropped) {
        merged.size += d.size;
        merged.fileCount += d.fileCount;
        if (d.mtimeMs > merged.mtimeMs) merged.mtimeMs = d.mtimeMs;
        if (d.lockedInside) merged.lockedInside = true;
        const b = d.breakdown;
        if (b) for (const k of Object.keys(b) as Category[]) merged.breakdown![k] += b[k];
        else merged.breakdown!.unknown += d.size;
      }
      if (node.diagnosis) merged.diagnosis = { ...node.diagnosis, inherited: true };
      kept.push(merged);
    }
    kept.sort((a, b) => b.size - a.size);
    node.children = kept;
    for (const c of kept) {
      if (c.kind === 'other') {
        c.id = nextId++;
        delete c.children;
      } else visit(c);
    }
  }

  visit(root);
  return root;
}

export class TreeIndex {
  private readonly byId = new Map<number, ScanNode>();
  private readonly parentOf = new Map<number, ScanNode>();

  constructor(readonly root: ScanNode) {
    const stack: ScanNode[] = [root];
    this.byId.set(root.id, root);
    while (stack.length) {
      const n = stack.pop()!;
      for (const c of n.children ?? []) {
        this.byId.set(c.id, c);
        this.parentOf.set(c.id, n);
        stack.push(c);
      }
    }
  }

  get size(): number {
    return this.byId.size;
  }

  get(id: number): ScanNode | undefined {
    return this.byId.get(id);
  }

  parent(id: number): ScanNode | undefined {
    return this.parentOf.get(id);
  }

  ancestors(id: number): ScanNode[] {
    const out: ScanNode[] = [];
    let p = this.parentOf.get(id);
    while (p) {
      out.push(p);
      p = this.parentOf.get(p.id);
    }
    return out;
  }

  /** Detaches a node and subtracts its size/breakdown from every ancestor. */
  remove(id: number): ScanNode {
    const node = this.byId.get(id);
    if (!node) throw new Error(`Unknown node ${id}`);
    const parent = this.parentOf.get(id);
    if (!parent) throw new Error('Cannot remove the scan root');
    parent.children = (parent.children ?? []).filter((c) => c.id !== id);
    for (const a of this.ancestors(id)) {
      a.size -= node.size;
      a.fileCount -= node.fileCount;
      if (a.breakdown && node.breakdown) {
        for (const k of Object.keys(a.breakdown) as Category[]) a.breakdown[k] = Math.max(0, a.breakdown[k] - node.breakdown[k]);
      }
    }
    const stack = [node];
    while (stack.length) {
      const n = stack.pop()!;
      this.byId.delete(n.id);
      this.parentOf.delete(n.id);
      stack.push(...(n.children ?? []));
    }
    return node;
  }
}

/** Directly-diagnosed (non-inherited) items in a bucket, largest first. */
export function collectCandidates(root: ScanNode, category: 'safe' | 'review', limit = 50): ScanNode[] {
  const out: ScanNode[] = [];
  const stack: ScanNode[] = [root];
  while (stack.length) {
    const n = stack.pop()!;
    const d = n.diagnosis;
    if (d && !d.inherited && d.category === category && n.kind !== 'other') {
      out.push(n);
      continue; // nested matches are covered by this one
    }
    for (const c of n.children ?? []) stack.push(c);
  }
  return out.sort((a, b) => b.size - a.size).slice(0, limit);
}
