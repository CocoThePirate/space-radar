import http from 'node:http';
import { afterAll, beforeAll, describe, expect, it, vi, type Mock } from 'vitest';
import { generateDemo } from '../src/demo/generate.js';
import { prepareResult, Session } from '../src/session.js';
import { startServer, type RunningServer } from '../src/web/server.js';
import type { ScanNode } from '../src/types.js';
import { NOW } from './helpers.js';

interface Res {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: string;
  json: () => any;
}

function request(port: number, method: string, path: string, headers: Record<string, string> = {}, body?: string): Promise<Res> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path, headers: { host: `127.0.0.1:${port}`, ...headers } }, (res) => {
      let data = '';
      res.setEncoding('utf8');
      res.on('data', (c) => (data += c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: data, json: () => JSON.parse(data) }));
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

function findBy(node: ScanNode, pred: (n: ScanNode) => boolean): ScanNode {
  const stack = [node];
  while (stack.length) {
    const n = stack.pop()!;
    if (pred(n)) return n;
    stack.push(...(n.children ?? []));
  }
  throw new Error('not found');
}

let session: Session;
let server: RunningServer;
let trashSpy: Mock<(paths: string[]) => Promise<void>>;
const TOKEN = 'test-token-123456';

beforeAll(async () => {
  trashSpy = vi.fn(async (_paths: string[]) => {});
  session = new Session(prepareResult(generateDemo({ platform: 'linux', now: NOW }), { now: NOW }), { trash: trashSpy, realpath: async (p) => p });
  server = await startServer({ session, port: 0, token: TOKEN });
});

afterAll(async () => {
  await server.close();
});

const post = (body: unknown, headers: Record<string, string> = {}) =>
  request(
    server.port,
    'POST',
    '/api/trash',
    {
      origin: `http://127.0.0.1:${server.port}`,
      'content-type': 'application/json',
      'x-space-radar-token': TOKEN,
      ...headers,
    },
    JSON.stringify(body),
  );

describe('server basics', () => {
  it('binds to 127.0.0.1 only', () => {
    const addr = server.server.address();
    expect(typeof addr === 'object' && addr?.address).toBe('127.0.0.1');
    expect(server.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/$/);
  });

  it('serves the dashboard with the session token and strict security headers', async () => {
    const r = await request(server.port, 'GET', '/');
    expect(r.status).toBe(200);
    expect(r.body).toContain(`content="${TOKEN}"`);
    expect(r.body).not.toContain('__SPACE_RADAR_TOKEN__');
    expect(r.headers['content-security-policy']).toContain("default-src 'none'");
    expect(r.headers['x-frame-options']).toBe('DENY');
    expect(r.headers['x-content-type-options']).toBe('nosniff');
  });

  it('serves static assets and 404s everything else (no path traversal)', async () => {
    expect((await request(server.port, 'GET', '/app.js')).status).toBe(200);
    expect((await request(server.port, 'GET', '/radial.js')).headers['content-type']).toMatch(/javascript/);
    expect((await request(server.port, 'GET', '/../package.json')).status).toBe(404);
    expect((await request(server.port, 'GET', '/%2e%2e/package.json')).status).toBe(404);
    expect((await request(server.port, 'GET', '/src/cli.ts')).status).toBe(404);
  });

  it('returns the tree with summary and server-computed canTrash flags', async () => {
    const r = await request(server.port, 'GET', '/api/tree');
    expect(r.status).toBe(200);
    const data = r.json();
    expect(data.meta.demo).toBe(true);
    expect(data.summary.reclaimable).toBeGreaterThan(0);
    expect(data.root.id).toBe(session.root.id);
    const flat: any[] = [];
    const walk = (n: any) => {
      flat.push(n);
      (n.children ?? []).forEach(walk);
    };
    walk(data.root);
    const npm = flat.find((n) => n.diagnosis?.ruleId === 'npm-cache');
    expect(npm.canTrash).toBe(true);
    const git = flat.find((n) => n.name === '.git');
    expect(git.canTrash).toBe(false);
    const trash = flat.find((n) => n.diagnosis?.ruleId === 'os-trash');
    expect(trash.canTrash).toBe(false);
    expect(trash.blocker).toMatch(/operating system/);
  });
});

describe('DNS-rebinding / CSRF protection', () => {
  it('rejects foreign Host headers', async () => {
    const r = await request(server.port, 'GET', '/api/tree', { host: 'evil.example.com' });
    expect(r.status).toBe(421);
  });

  it('accepts localhost as a host name', async () => {
    const r = await request(server.port, 'GET', '/api/summary', { host: `localhost:${server.port}` });
    expect(r.status).toBe(200);
  });

  it('rejects POST without an Origin', async () => {
    const r = await post({ id: 2 }, { origin: '' });
    expect(r.status).toBe(403);
  });

  it('rejects POST from another origin', async () => {
    const r = await post({ id: 2 }, { origin: 'http://evil.example.com' });
    expect(r.status).toBe(403);
    const r2 = await post({ id: 2 }, { origin: `http://127.0.0.1:${server.port + 1}` });
    expect(r2.status).toBe(403);
  });

  it('rejects cross-site fetch metadata', async () => {
    const r = await post({ id: 2 }, { 'sec-fetch-site': 'cross-site' });
    expect(r.status).toBe(403);
  });

  it('rejects a missing or wrong token', async () => {
    expect((await post({ id: 2 }, { 'x-space-radar-token': '' })).status).toBe(403);
    expect((await post({ id: 2 }, { 'x-space-radar-token': 'wrong-token-123456' })).status).toBe(403);
  });

  it('rejects non-JSON bodies (form posts)', async () => {
    const r = await post({ id: 2 }, { 'content-type': 'application/x-www-form-urlencoded' });
    expect(r.status).toBe(415);
  });

  it('rejects oversized and invalid bodies', async () => {
    const big = await request(server.port, 'POST', '/api/trash', { origin: `http://127.0.0.1:${server.port}`, 'content-type': 'application/json', 'x-space-radar-token': TOKEN }, `{"id":1,"pad":"${'x'.repeat(10_000)}"}`);
    expect(big.status).toBe(413);
    expect((await request(server.port, 'POST', '/api/trash', { origin: `http://127.0.0.1:${server.port}`, 'content-type': 'application/json', 'x-space-radar-token': TOKEN }, '{nope')).status).toBe(400);
  });

  it('only accepts integer ids, never paths', async () => {
    expect((await post({ id: '/home/demo/.npm' })).status).toBe(400);
    expect((await post({ path: '/home/demo/.npm' })).status).toBe(400);
    expect((await post({ id: 1.5 })).status).toBe(400);
    expect((await post({ id: -3 })).status).toBe(400);
    expect(trashSpy).not.toHaveBeenCalled();
  });

  it('rejects unsupported methods', async () => {
    expect((await request(server.port, 'DELETE', '/api/trash')).status).toBe(405);
  });
});

describe('trash endpoint', () => {
  it('refuses protected, keep and manual items', async () => {
    const git = findBy(session.root, (n) => n.name === '.git' && n.kind === 'dir');
    const r1 = await post({ id: git.id });
    expect(r1.status).toBe(403);

    const personal = findBy(session.root, (n) => n.diagnosis?.ruleId === 'personal-folder');
    expect((await post({ id: personal.id })).status).toBe(403);

    const osTrash = findBy(session.root, (n) => n.diagnosis?.ruleId === 'os-trash');
    expect((await post({ id: osTrash.id })).status).toBe(403);

    expect((await post({ id: session.root.id })).status).toBe(403);
    expect((await post({ id: 999999 })).status).toBe(404);
    expect(trashSpy).not.toHaveBeenCalled();
  });

  it('moves a safe item to the Trash and updates totals', async () => {
    const before = session.summary();
    const npm = findBy(session.root, (n) => n.diagnosis?.ruleId === 'npm-cache' && !n.diagnosis.inherited);
    const r = await post({ id: npm.id });
    expect(r.status).toBe(200);
    const body = r.json();
    expect(body.freed).toBe(npm.size);
    expect(body.summary.freed).toBe(npm.size);
    expect(body.summary.total).toBe(before.total - npm.size);
    expect(body.summary.reclaimable).toBe(before.reclaimable - npm.size);
    expect(trashSpy).toHaveBeenCalledWith([npm.path]);
    // gone from the tree
    expect(session.index.get(npm.id)).toBeUndefined();
    expect((await post({ id: npm.id })).status).toBe(404);
  });
});
