import { emptyBreakdown, type Breakdown, type Diagnosis, type ScanNode } from '../types.js';
import { normalizePath } from './paths.js';
import { matchRule, type RuleContext } from './rules.js';

export interface DiagnoseOptions {
  now?: number;
  home?: string | null;
}

export interface DiagnosisSummary {
  breakdown: Breakdown;
  /** Diagnosed (non-inherited) items per rule id. */
  ruleHits: Record<string, number>;
}

/**
 * Classifies every node in the tree (mutates it in place):
 *  - a node inside a hard-locked node is always locked too;
 *  - otherwise its own matching rule wins;
 *  - otherwise it inherits its nearest diagnosed ancestor's bucket;
 *  - otherwise it stays `unknown`.
 * Also fills `breakdown` (bytes per bucket) and `lockedInside` for every node.
 */
export function diagnoseTree(root: ScanNode, options: DiagnoseOptions = {}): DiagnosisSummary {
  const now = options.now ?? Date.now();
  const home = options.home ? normalizePath(options.home) : null;
  const ruleHits: Record<string, number> = {};

  const inherit = (d: Diagnosis): Diagnosis => (d.inherited ? d : { ...d, inherited: true });

  function walk(node: ScanNode, parent: ScanNode | undefined, parentDiag: Diagnosis | undefined): void {
    let diag: Diagnosis | undefined;
    if (parentDiag?.locked) {
      diag = inherit(parentDiag);
    } else if (node.kind === 'other') {
      diag = parentDiag ? inherit(parentDiag) : undefined;
    } else {
      const ctx: RuleContext = { node, parent, np: normalizePath(node.path), name: node.name.toLowerCase(), now, home };
      let own = matchRule(ctx);
      // Inside an already-flagged cleanup item, a same-bucket match adds nothing but noise
      // (e.g. node_modules nested in node_modules): keep the outer verdict.
      if (own && parentDiag && parentDiag.category !== 'keep' && own.category === parentDiag.category) own = undefined;
      // Inside a cleanup item, only hard locks (.git, keys, system) may override it. A soft
      // "keep" (e.g. every package in node_modules has a package.json and looks like a project)
      // must not.
      if (own && parentDiag && parentDiag.category !== 'keep' && own.category === 'keep' && !own.locked) own = undefined;
      if (own) ruleHits[own.ruleId] = (ruleHits[own.ruleId] ?? 0) + 1;
      diag = own ?? (parentDiag ? inherit(parentDiag) : undefined);
    }
    if (diag) node.diagnosis = diag;
    else delete node.diagnosis;

    const bd = emptyBreakdown();
    let lockedInside = !!diag?.locked;
    if (node.kind === 'dir' && node.children && node.children.length > 0) {
      for (const child of node.children) {
        walk(child, node, diag);
        const cb = child.breakdown!;
        bd.safe += cb.safe;
        bd.review += cb.review;
        bd.keep += cb.keep;
        bd.unknown += cb.unknown;
        if (child.lockedInside) lockedInside = true;
      }
    } else {
      bd[diag?.category ?? 'unknown'] += node.size;
    }
    node.breakdown = bd;
    node.lockedInside = lockedInside;
  }

  walk(root, undefined, undefined);
  return { breakdown: { ...root.breakdown! }, ruleHits };
}
