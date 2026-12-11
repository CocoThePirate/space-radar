import { diagnoseTree } from './diagnose/diagnose.js';
import { checkDeletable } from './safety/guard.js';
import { GuardError, moveToTrash, type TrashDeps } from './safety/trash.js';
import { collectCandidates, pruneTree, TreeIndex, type PruneOptions } from './tree.js';
import type { Breakdown, ScanNode, ScanResult } from './types.js';

/** Diagnose + prune a raw scan so it is ready for the CLI report or the dashboard. */
export function prepareResult(result: ScanResult, opts: { now?: number; prune?: PruneOptions } = {}): ScanResult {
  diagnoseTree(result.root, { now: opts.now, home: result.home });
  pruneTree(result.root, opts.prune);
  return result;
}

export interface Summary {
  total: number;
  breakdown: Breakdown;
  reclaimable: number;
  freed: number;
  trashedCount: number;
  files: number;
  dirs: number;
  errors: number;
  durationMs: number;
}

export type TrashOutcome =
  | { ok: true; freed: number; id: number; name: string; summary: Summary }
  | { ok: false; status: number; error: string };

export interface TrashedItem {
  id: number;
  name: string;
  path: string;
  size: number;
  at: number;
}

export class Session {
  readonly index: TreeIndex;
  freed = 0;
  readonly trashed: TrashedItem[] = [];
  private readonly inFlight = new Set<number>();

  constructor(
    readonly result: ScanResult,
    private readonly deps: TrashDeps = {},
  ) {
    this.index = new TreeIndex(result.root);
  }

  get root(): ScanNode {
    return this.result.root;
  }

  summary(): Summary {
    const b = this.root.breakdown ?? { safe: 0, review: 0, keep: 0, unknown: 0 };
    const s = this.result.stats;
    return {
      total: this.root.size,
      breakdown: { ...b },
      reclaimable: b.safe,
      freed: this.freed,
      trashedCount: this.trashed.length,
      files: s.files,
      dirs: s.dirs,
      errors: s.errors,
      durationMs: s.durationMs,
    };
  }

  candidates(category: 'safe' | 'review', limit = 60): ScanNode[] {
    return collectCandidates(this.root, category, limit);
  }

  /** Why a node can't be offered for cleanup, or null if it can. */
  cleanupBlocker(node: ScanNode): string | null {
    if (node === this.root) return 'The scanned folder itself cannot be removed';
    if (node.kind === 'other') return 'Grouped small items cannot be removed as one';
    const d = node.diagnosis;
    if (!d) return 'Not classified as safe to clean';
    if (d.locked) return 'This location is protected';
    if (d.category === 'keep') return 'This is marked Keep';
    if (d.action === 'manual') return 'Clean this from your operating system (e.g. Empty Trash)';
    if (d.action !== 'trash') return 'Not available for cleanup';
    if (node.lockedInside) return 'Contains protected items (e.g. a .git folder)';
    const guard = checkDeletable(node.path, { platform: this.result.platform, home: this.result.home, scanRoot: this.root.path });
    if (!guard.ok) return guard.reason;
    return null;
  }

  async trash(id: number): Promise<TrashOutcome> {
    const node = this.index.get(id);
    if (!node) return { ok: false, status: 404, error: 'Item not found (it may already be gone)' };
    const blocker = this.cleanupBlocker(node);
    if (blocker) return { ok: false, status: 403, error: blocker };
    if (this.inFlight.has(id)) return { ok: false, status: 409, error: 'Already being moved to Trash' };

    this.inFlight.add(id);
    try {
      await moveToTrash(node.path, { platform: this.result.platform, home: this.result.home, scanRoot: this.root.path }, this.deps);
    } catch (err) {
      if (err instanceof GuardError) return { ok: false, status: 403, error: err.message };
      return { ok: false, status: 500, error: `Could not move to Trash: ${(err as Error).message}` };
    } finally {
      this.inFlight.delete(id);
    }

    this.index.remove(id);
    this.freed += node.size;
    this.trashed.push({ id, name: node.name, path: node.path, size: node.size, at: Date.now() });
    return { ok: true, freed: node.size, id, name: node.name, summary: this.summary() };
  }
}
