#!/usr/bin/env node
import { readFileSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { generateDemo } from './demo/generate.js';
import { formatBytes } from './format.js';
import { renderReport } from './report/cli-report.js';
import { scan } from './scanner/scan.js';
import { resolveScanTarget } from './scanner/targets.js';
import { prepareResult, Session } from './session.js';
import { openBrowser } from './web/open-browser.js';
import { DEFAULT_PORT, startServer } from './web/server.js';

const HELP = `
space-radar: see what's eating your disk, and clean up safely.

Usage
  npx space-radar [path] [options]

Arguments
  path              Folder or drive to scan (default: the whole drive your home folder is on,
                    e.g. C:\\ on Windows or / on macOS/Linux)

Options
  --demo            Explore a realistic fake drive. Nothing on your disk is read or touched.
  --home            Scan just your home folder (much faster than the whole drive)
  --cli             Print a summary in the terminal instead of opening the dashboard
  --port <n>        Dashboard port (default ${DEFAULT_PORT}; the next free port is used if busy)
  --no-open         Don't open the browser automatically
  --platform <os>   Demo only: mac | windows | linux (default: your OS)
  --concurrency <n> Parallel filesystem operations (default 64)
  -v, --version     Print version
  -h, --help        Show this help

Examples
  npx space-radar                 scan your whole drive and open the dashboard
  npx space-radar --home          scan only your home folder
  npx space-radar ~/code --cli    quick terminal summary of ~/code
  npx space-radar D:\\            scan a whole drive (Windows)
  npx space-radar --demo          try it with fake data
`;

function version(): string {
  try {
    const here = path.dirname(fileURLToPath(import.meta.url));
    return (JSON.parse(readFileSync(path.join(here, '..', 'package.json'), 'utf8')) as { version: string }).version;
  } catch {
    return 'unknown';
  }
}

function parsePlatform(v: string | undefined): NodeJS.Platform {
  if (!v) return process.platform;
  const s = v.toLowerCase();
  if (['mac', 'macos', 'darwin', 'osx'].includes(s)) return 'darwin';
  if (['win', 'windows', 'win32'].includes(s)) return 'win32';
  if (s === 'linux') return 'linux';
  throw new Error(`Unknown --platform "${v}" (use mac, windows or linux)`);
}

async function main(argv: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      demo: { type: 'boolean', default: false },
      cli: { type: 'boolean', default: false },
      home: { type: 'boolean', default: false },
      port: { type: 'string' },
      open: { type: 'boolean', default: true },
      'no-open': { type: 'boolean', default: false },
      platform: { type: 'string' },
      concurrency: { type: 'string' },
      version: { type: 'boolean', short: 'v', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });

  if (values.help) {
    process.stdout.write(HELP);
    return 0;
  }
  if (values.version) {
    process.stdout.write(`${version()}\n`);
    return 0;
  }
  if (positionals.length > 1) throw new Error('Please pass a single folder to scan');

  const port = values.port === undefined ? DEFAULT_PORT : Number(values.port);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error(`Invalid --port "${values.port}"`);
  const concurrency = values.concurrency === undefined ? 64 : Number(values.concurrency);
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 1024) throw new Error(`Invalid --concurrency "${values.concurrency}"`);

  const tty = process.stderr.isTTY && !process.env.CI;
  const color = !!process.stdout.isTTY && !process.env.NO_COLOR;

  let session: Session;
  if (values.demo) {
    const result = prepareResult(generateDemo({ platform: parsePlatform(values.platform) }));
    // Demo cleanups are virtual: the guard still runs, but nothing touches the real filesystem.
    session = new Session(result, { trash: async () => {}, realpath: async (p) => p });
  } else {
    if (values.platform) throw new Error('--platform only works together with --demo');
    const { target, wholeDrive } = resolveScanTarget(positionals[0], { home: values.home, platform: process.platform, homeDir: os.homedir(), env: process.env });
    try {
      statSync(target);
    } catch {
      throw new Error(`Can't find "${target}"`);
    }
    process.stderr.write(`Scanning ${target}${wholeDrive ? ' (whole drive)' : ''} …\n`);
    if (wholeDrive) {
      process.stderr.write(
        `  Tip: this can take several minutes. Use --home or pass a folder for a quicker scan${process.platform === 'win32' ? ', or run as Administrator to read more system folders' : ''}.\n`,
      );
    }
    let last = 0;
    const raw = await scan(target, {
      concurrency,
      onProgress: (p) => {
        if (!tty) return;
        const now = Date.now();
        if (now - last < 120) return;
        last = now;
        const msg = `  ${p.files.toLocaleString('en-US')} files · ${formatBytes(p.bytes)} · ${p.currentDir}`;
        process.stderr.write(`\r\x1b[2K${msg.slice(0, (process.stderr.columns || 100) - 1)}`);
      },
    });
    if (tty) process.stderr.write('\r\x1b[2K');
    session = new Session(prepareResult(raw));
  }

  if (values.cli) {
    process.stdout.write(renderReport(session, { color, width: process.stdout.columns || 100 }));
    return 0;
  }

  const running = await startServer({ session, port });
  const s = session.summary();
  process.stdout.write(
    [
      '',
      `  Space Radar${session.result.demo ? ' (demo mode: your disk is never touched)' : ''}`,
      `  Scanned ${formatBytes(s.total)} · ${formatBytes(s.reclaimable)} safe to clean`,
      '',
      `  Dashboard: ${running.url}`,
      '  Press Ctrl+C to stop.',
      '',
    ].join('\n'),
  );
  if (values.open && !values['no-open']) {
    const opened = await openBrowser(running.url);
    if (!opened) process.stdout.write('  (Could not open a browser automatically; open the link above.)\n');
  }

  await new Promise<void>((resolve) => {
    const stop = () => {
      process.stdout.write('\n  Shutting down.\n');
      void running.close().then(resolve);
    };
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
  });
  return 0;
}

main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code;
  },
  (err: unknown) => {
    process.stderr.write(`space-radar: ${(err as Error).message}\n`);
    process.exitCode = 1;
  },
);
