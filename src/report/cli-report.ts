import { formatBytes } from '../format.js';
import type { Session } from '../session.js';
import type { Category, ScanNode } from '../types.js';

export interface ReportOptions {
  color?: boolean;
  /** Terminal width. Default 100. */
  width?: number;
  top?: number;
}

const ANSI = { reset: '\x1b[0m', bold: '\x1b[1m', dim: '\x1b[2m', green: '\x1b[32m', yellow: '\x1b[33m', red: '\x1b[31m', gray: '\x1b[90m', cyan: '\x1b[36m', slate: '\x1b[37m' };

const CAT_COLOR: Record<Category, keyof typeof ANSI> = { safe: 'green', review: 'yellow', keep: 'slate', unknown: 'gray' };
const CAT_NAME: Record<Category, string> = { safe: 'Safe to Clean', review: 'Review First', keep: 'Keep / Protected', unknown: 'Unclassified' };

function truncate(s: string, n: number): string {
  if (s.length <= n) return s;
  return `${s.slice(0, Math.max(1, n - 1))}…`;
}

function padEnd(s: string, n: number): string {
  return s.length >= n ? s : s + ' '.repeat(n - s.length);
}

function padStart(s: string, n: number): string {
  return s.length >= n ? s : ' '.repeat(n - s.length) + s;
}

/** Renders the terminal summary (pure function so it can be tested). */
export function renderReport(session: Session, opts: ReportOptions = {}): string {
  const color = opts.color ?? false;
  const width = Math.max(60, Math.min(opts.width ?? 100, 140));
  const top = opts.top ?? 12;
  const c = (k: keyof typeof ANSI, s: string) => (color ? `${ANSI[k]}${s}${ANSI.reset}` : s);
  const s = session.summary();
  const root = session.root;
  const lines: string[] = [];

  lines.push('');
  lines.push(`${c('bold', 'Space Radar')}${session.result.demo ? c('cyan', '  [demo data, nothing on your disk]') : ''}`);
  lines.push(c('dim', `${root.path}  ·  ${s.files.toLocaleString('en-US')} files in ${s.dirs.toLocaleString('en-US')} folders  ·  ${(s.durationMs / 1000).toFixed(1)}s`));
  if (s.errors > 0) lines.push(c('dim', `${s.errors.toLocaleString('en-US')} item(s) skipped (no permission). Their size isn't counted.`));
  lines.push('');

  // Breakdown bar
  const barW = width - 2;
  let bar = '';
  let used = 0;
  const cats: Category[] = ['safe', 'review', 'keep', 'unknown'];
  cats.forEach((cat, i) => {
    const w = i === cats.length - 1 ? barW - used : Math.round((s.breakdown[cat] / Math.max(1, s.total)) * barW);
    used += w;
    bar += c(CAT_COLOR[cat], (cat === 'unknown' ? '░' : '█').repeat(Math.max(0, w)));
  });
  lines.push(` ${bar}`);
  lines.push(
    ' ' +
      cats
        .map((cat) => `${c(CAT_COLOR[cat], '■')} ${CAT_NAME[cat]} ${c('bold', formatBytes(s.breakdown[cat]))}`)
        .join('   '),
  );
  lines.push('');
  lines.push(`${c('bold', 'Total scanned:')} ${formatBytes(s.total)}     ${c('green', c('bold', `Reclaimable now: ${formatBytes(s.reclaimable)}`))}`);
  lines.push('');

  // Largest top-level items
  const sizeW = 10;
  const nameW = Math.min(44, width - sizeW - 30);
  const barMax = Math.max(10, width - nameW - sizeW - 22);
  lines.push(c('bold', `Largest items in ${truncate(root.name, 40)}`));
  const kids = (root.children ?? []).slice(0, top);
  const maxSize = kids[0]?.size ?? 1;
  for (const k of kids) {
    const cat: Category = k.diagnosis?.category ?? dominant(k);
    const len = Math.max(1, Math.round((k.size / maxSize) * barMax));
    lines.push(
      `  ${padEnd(truncate(k.name, nameW), nameW)} ${padStart(formatBytes(k.size), sizeW)}  ${c(CAT_COLOR[cat], '▇'.repeat(len))}${k.diagnosis?.locked ? c('red', ' 🔒') : ''}`,
    );
  }
  lines.push('');

  const section = (title: string, cat: 'safe' | 'review', limit: number) => {
    const items = session.candidates(cat, limit);
    if (!items.length) return;
    lines.push(c('bold', c(CAT_COLOR[cat], title)));
    for (const n of items) {
      const label = n.diagnosis?.label ?? n.name;
      const manual = n.diagnosis?.action === 'manual' ? c('dim', ' (empty it from your OS)') : '';
      lines.push(`  ${padStart(formatBytes(n.size), sizeW)}  ${truncate(label, width - sizeW - 8)}${manual}`);
      lines.push(c('dim', `  ${' '.repeat(sizeW)}  ${truncate(n.path, width - sizeW - 6)}`));
    }
    lines.push('');
  };
  section('Safe to Clean (rebuildable caches & junk)', 'safe', top);
  section('Review First (large, possibly personal)', 'review', Math.ceil(top / 2));

  lines.push(c('dim', 'Run without --cli to open the interactive dashboard and move items to the Trash safely.'));
  lines.push('');
  return lines.join('\n');
}

function dominant(n: ScanNode): Category {
  const b = n.breakdown;
  if (!b) return 'unknown';
  return (Object.keys(b) as Category[]).reduce((a, k) => (b[k] > b[a] ? k : a), 'unknown');
}
