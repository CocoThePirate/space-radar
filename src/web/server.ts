import { randomBytes, timingSafeEqual } from 'node:crypto';
import { promises as fsp } from 'node:fs';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Session } from '../session.js';
import type { ScanNode } from '../types.js';

export const DEFAULT_PORT = 3456;
const HOST = '127.0.0.1';
const MAX_BODY = 4096;

export interface ServerOptions {
  session: Session;
  port?: number;
  /** Try this many following ports if the requested one is busy. Default 20 (0 when port is 0). */
  portAttempts?: number;
  /** Directory with index.html/app.js/styles.css. Defaults to the package's web/ folder. */
  webRoot?: string;
  token?: string;
}

export interface RunningServer {
  url: string;
  port: number;
  token: string;
  server: http.Server;
  close(): Promise<void>;
}

const STATIC: Record<string, string> = {
  '/': 'index.html',
  '/index.html': 'index.html',
  '/app.js': 'app.js',
  '/radial.js': 'radial.js',
  '/styles.css': 'styles.css',
  '/favicon.svg': 'favicon.svg',
};

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
};

export function defaultWebRoot(): string {
  // dist/web/server.js -> ../../web  (also works from src/web/server.ts under vitest)
  const here = path.dirname(fileURLToPath(import.meta.url));
  return path.resolve(here, '..', '..', 'web');
}

const SECURITY_HEADERS: Record<string, string> = {
  'Content-Security-Policy':
    "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; font-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Resource-Policy': 'same-origin',
};

function send(res: ServerResponse, status: number, body: string | Buffer, type: string, extra: Record<string, string> = {}): void {
  res.writeHead(status, { ...SECURITY_HEADERS, 'Content-Type': type, 'Cache-Control': 'no-store', ...extra });
  res.end(body);
}

function sendJson(res: ServerResponse, status: number, data: unknown): void {
  send(res, status, JSON.stringify(data), 'application/json; charset=utf-8');
}

function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

/** Node shape sent to the browser (adds `canTrash` / `blocker`, computed server-side). */
export interface WireNode extends Omit<ScanNode, 'children'> {
  canTrash: boolean;
  blocker?: string;
  children?: WireNode[];
}

export function toWire(session: Session, node: ScanNode): WireNode {
  const { children, ...rest } = node;
  const actionable = !!node.diagnosis && !node.diagnosis.inherited && node.kind !== 'other' && node.diagnosis.category !== 'keep';
  const blocker = actionable ? session.cleanupBlocker(node) : null;
  const out: WireNode = { ...rest, canTrash: actionable && blocker === null };
  if (actionable && blocker) out.blocker = blocker;
  if (children) out.children = children.map((c) => toWire(session, c));
  return out;
}

async function readBody(req: IncomingMessage): Promise<string> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY) throw Object.assign(new Error('Body too large'), { status: 413 });
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks).toString('utf8');
}

export function createHandler(opts: { session: Session; token: string; webRoot: string; getPort: () => number }) {
  const { session, token, webRoot } = opts;

  const allowedHosts = () => {
    const p = opts.getPort();
    return new Set([`127.0.0.1:${p}`, `localhost:${p}`]);
  };
  const allowedOrigins = () => {
    const p = opts.getPort();
    return new Set([`http://127.0.0.1:${p}`, `http://localhost:${p}`]);
  };

  return async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    try {
      // DNS-rebinding protection: only answer to our own host names.
      const host = (req.headers.host ?? '').toLowerCase();
      if (!allowedHosts().has(host)) return sendJson(res, 421, { error: 'Unexpected Host header' });

      const url = new URL(req.url ?? '/', `http://${host}`);
      const method = req.method ?? 'GET';

      if (method === 'GET' || method === 'HEAD') {
        if (url.pathname === '/api/tree') {
          return sendJson(res, 200, {
            meta: {
              demo: session.result.demo,
              scanRoot: session.root.path,
              platform: session.result.platform,
              scannedAt: session.result.scannedAt,
              errorSamples: session.result.errors.slice(0, 20),
            },
            summary: session.summary(),
            trashed: session.trashed,
            root: toWire(session, session.root),
          });
        }
        if (url.pathname === '/api/summary') return sendJson(res, 200, session.summary());
        const file = STATIC[url.pathname];
        if (!file) return sendJson(res, 404, { error: 'Not found' });
        let body: string | Buffer = await fsp.readFile(path.join(webRoot, file));
        if (file === 'index.html') body = body.toString('utf8').replace('__SPACE_RADAR_TOKEN__', token);
        return send(res, 200, method === 'HEAD' ? '' : body, MIME[path.extname(file)] ?? 'application/octet-stream');
      }

      if (method === 'POST') {
        // CSRF protection: exact same-origin Origin header + per-session secret token + JSON body.
        const origin = req.headers.origin;
        if (!origin || !allowedOrigins().has(origin.toLowerCase())) return sendJson(res, 403, { error: 'Cross-origin request blocked' });
        const fetchSite = req.headers['sec-fetch-site'];
        if (fetchSite && fetchSite !== 'same-origin') return sendJson(res, 403, { error: 'Cross-site request blocked' });
        const sent = req.headers['x-space-radar-token'];
        if (typeof sent !== 'string' || !safeEqual(sent, token)) return sendJson(res, 403, { error: 'Missing or invalid session token' });
        if (!(req.headers['content-type'] ?? '').toLowerCase().startsWith('application/json')) {
          return sendJson(res, 415, { error: 'Expected application/json' });
        }

        if (url.pathname === '/api/trash') {
          let id: unknown;
          try {
            id = (JSON.parse(await readBody(req)) as { id?: unknown }).id;
          } catch (err) {
            const status = (err as { status?: number }).status ?? 400;
            return sendJson(res, status, { error: status === 413 ? 'Request too large' : 'Invalid JSON' });
          }
          // The browser can only refer to items by id. Paths always come from the server's own scan.
          if (typeof id !== 'number' || !Number.isInteger(id) || id <= 0) return sendJson(res, 400, { error: 'Invalid id' });
          const outcome = await session.trash(id);
          if (!outcome.ok) return sendJson(res, outcome.status, { error: outcome.error });
          return sendJson(res, 200, outcome);
        }
        return sendJson(res, 404, { error: 'Not found' });
      }

      return sendJson(res, 405, { error: 'Method not allowed' });
    } catch (err) {
      if (!res.headersSent) sendJson(res, 500, { error: 'Internal error' });
      console.error('[space-radar] request failed:', (err as Error).message);
    }
  };
}

function listen(server: http.Server, port: number): Promise<number> {
  return new Promise((resolve, reject) => {
    const onError = (err: Error) => {
      server.off('listening', onListening);
      reject(err);
    };
    const onListening = () => {
      server.off('error', onError);
      resolve((server.address() as AddressInfo).port);
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(port, HOST);
  });
}

export async function startServer(options: ServerOptions): Promise<RunningServer> {
  const token = options.token ?? randomBytes(24).toString('base64url');
  const webRoot = options.webRoot ?? defaultWebRoot();
  let boundPort = 0;
  const handler = createHandler({ session: options.session, token, webRoot, getPort: () => boundPort });
  const server = http.createServer((req, res) => void handler(req, res));
  server.headersTimeout = 10_000;
  server.requestTimeout = 60_000;

  const requested = options.port ?? DEFAULT_PORT;
  const attempts = requested === 0 ? 1 : (options.portAttempts ?? 20) + 1;
  let lastErr: unknown;
  for (let i = 0; i < attempts; i++) {
    try {
      boundPort = await listen(server, requested === 0 ? 0 : requested + i);
      lastErr = undefined;
      break;
    } catch (err) {
      lastErr = err;
      if ((err as { code?: string }).code !== 'EADDRINUSE') break;
    }
  }
  if (lastErr) throw lastErr;

  return {
    url: `http://127.0.0.1:${boundPort}/`,
    port: boundPort,
    token,
    server,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections?.();
        server.close(() => resolve());
      }),
  };
}
