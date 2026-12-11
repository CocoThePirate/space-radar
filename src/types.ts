/** Diagnostic buckets. `unknown` means no rule matched (shown neutral, never one-click deletable). */
export type Category = 'safe' | 'review' | 'keep' | 'unknown';

export type NodeKind = 'dir' | 'file' | 'other';

/** What the dashboard is allowed to offer for a diagnosed item. */
export type CleanupAction =
  /** Can be moved to the OS Trash with one click (after confirmation). */
  | 'trash'
  /** Safe to clean, but must be done through the OS (e.g. emptying the Trash itself). */
  | 'manual'
  /** Never offered for cleanup. */
  | 'none';

export interface Diagnosis {
  category: Exclude<Category, 'unknown'>;
  ruleId: string;
  /** Short human label, e.g. "Xcode DerivedData". */
  label: string;
  /** Plain-English explanation of why it is in this bucket. */
  reason: string;
  /** Hard lock: this item and everything inside it can never be deleted by Space Radar. */
  locked: boolean;
  action: CleanupAction;
  /** True when the diagnosis was inherited from an ancestor rather than matched directly. */
  inherited?: boolean;
}

export type Breakdown = Record<Category, number>;

export interface ScanNode {
  /** Assigned after pruning; stable for the lifetime of a session. 0 before that. */
  id: number;
  name: string;
  /** Absolute path, using the separators of the platform it was scanned on. */
  path: string;
  kind: NodeKind;
  /** Total bytes (apparent size) of this node and everything below it. */
  size: number;
  /** Newest modification time found in this subtree (ms since epoch); 0 if unknown/empty. */
  mtimeMs: number;
  /** Number of regular files in this subtree. */
  fileCount: number;
  children?: ScanNode[];
  /** Names of project-marker files present directly in this directory (package.json, .git, ...). */
  markers?: string[];
  /** Error code when this directory could not be read (EACCES, EPERM, ...). */
  error?: string;
  diagnosis?: Diagnosis;
  /** Bytes in this subtree per diagnostic bucket. */
  breakdown?: Breakdown;
  /** True if anything in this subtree (including itself) is hard-locked. */
  lockedInside?: boolean;
}

export interface ScanError {
  path: string;
  code: string;
}

export interface ScanStats {
  files: number;
  dirs: number;
  bytes: number;
  /** Symlinks, junctions and explicitly skipped virtual filesystems. */
  skipped: number;
  errors: number;
  durationMs: number;
}

export interface ScanResult {
  root: ScanNode;
  stats: ScanStats;
  /** A sample of the errors encountered (capped). */
  errors: ScanError[];
  scannedAt: number;
  platform: NodeJS.Platform;
  home: string;
  demo: boolean;
}

export function emptyBreakdown(): Breakdown {
  return { safe: 0, review: 0, keep: 0, unknown: 0 };
}
