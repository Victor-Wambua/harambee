import { env } from 'cloudflare:workers';
import { buildApp } from '../worker/app';
import type { Env } from '../worker/env';
import { hashPin } from '../worker/lib/pin';
import type { Role } from '../worker/domain/approval';
import { createStubGateway, type StubOptions } from '../stub/gateway';
import { httpGateway } from '../worker/gateway/http';
import type { GatewayClient, GatewayResponse } from '../worker/gateway/types';

/** 2026-11-28 12:00 in Nairobi (09:00 UTC). */
export const NOON = Date.parse('2026-11-28T09:00:00Z');
export const TODAY = '2026-11-28';

let seq = 0;
let ipSeq = 0;
/** A fresh documentation-range address, so one test's rate-limit counters never affect another's. */
export function nextIp(): string {
  ipSeq++;
  return `100.64.${Math.floor(ipSeq / 250)}.${(ipSeq % 250) + 1}`;
}

/** What the real HTTP gateway client sees when the gateway cannot be reached or answers badly. */
export type Fault =
  | 'none'
  | 'network' // fetch throws
  | 'timeout' // no answer until the client's own timeout aborts the request
  | 'html404' // a Cloudflare error page (for example error 1042) with HTTP 404
  | 'html502' // an HTML error page with HTTP 502
  | 'http503' // a JSON 5xx
  | 'lost_after_create'; // the create reaches the gateway and a payment is made, but the answer is an HTML 502

const CLOUDFLARE_1042 =
  '<!DOCTYPE html><html><head><title>Error 1042</title></head><body><h1>Error 1042</h1><p>Worker tried to fetch from another Worker on the same zone.</p></body></html>';

/**
 * The real `httpGateway` client over a fake `fetch` that reaches the in-memory stub, except while a fault is set.
 * It records the Idempotency-Key of every create so a test can check that every re-send used the same one.
 */
export function faultyGateway(stub: ReturnType<typeof createStubGateway>, timeoutMs = 20) {
  const state = { fault: 'none' as Fault, calls: 0, createCalls: 0, createKeys: [] as string[] };
  const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
    new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });
  const toResponse = (r: GatewayResponse): Response => {
    if (r.kind === 'payment') return json(r.httpStatus, { data: r.payment });
    if (r.kind === 'rejected') return json(r.httpStatus, { error: { code: r.code, message: r.message } });
    if (r.kind === 'rate_limited')
      return json(
        429,
        { error: { code: 'rate_limited', message: r.message } },
        { 'Retry-After': String(r.retryAfterSeconds) },
      );
    return json(503, { error: { code: 'unavailable', message: 'stub unavailable' } });
  };
  const fetchFn = async (url: string, init: RequestInit = {}): Promise<Response> => {
    state.calls++;
    const { pathname } = new URL(url);
    const isCreate = init.method === 'POST' && pathname === '/v1/payments';
    if (isCreate) {
      state.createCalls++;
      state.createKeys.push((init.headers as Record<string, string>)['Idempotency-Key'] ?? '');
    }
    switch (state.fault) {
      case 'network':
        throw new TypeError('fetch failed');
      case 'timeout':
        return new Promise<Response>((_, reject) => {
          const signal = init.signal as AbortSignal;
          if (signal.aborted) reject(signal.reason);
          signal.addEventListener('abort', () => reject(signal.reason));
        });
      case 'html404':
        return new Response(CLOUDFLARE_1042, { status: 404, headers: { 'Content-Type': 'text/html' } });
      case 'html502':
        return new Response('<html><body>Bad gateway</body></html>', { status: 502 });
      case 'http503':
        return json(503, { error: { code: 'unavailable', message: 'try later' } });
      default:
    }
    let res: GatewayResponse;
    const one = /^\/v1\/payments\/([^/]+)(\/refresh)?$/.exec(pathname);
    if (isCreate) {
      res = await stub.client.createPayment(
        JSON.parse(init.body as string),
        (init.headers as Record<string, string>)['Idempotency-Key']!,
      );
      if (state.fault === 'lost_after_create') return new Response('<html>502</html>', { status: 502 });
    } else if (one && init.method === 'POST') {
      res = await stub.client.refreshPayment(decodeURIComponent(one[1]!));
    } else if (one) {
      res = await stub.client.getPayment(decodeURIComponent(one[1]!));
    } else {
      return json(404, { error: { code: 'not_found', message: 'No such route.' } });
    }
    return toResponse(res);
  };
  return {
    state,
    client: httpGateway('http://gateway.test', 'sk_test_fake', fetchFn, timeoutMs),
    set fault(f: Fault) {
      state.fault = f;
    },
  };
}

export interface Harness {
  net: ReturnType<typeof faultyGateway>;
  clock: { now: number };
  advance(ms: number): void;
  stub: ReturnType<typeof createStubGateway>;
  app: ReturnType<typeof buildApp>;
  env: Env;
  deps: { gateway: () => GatewayClient; now: () => number };
  client(ip?: string): Client;
}

export function harness(
  opts: {
    env?: Partial<Env>;
    stub?: StubOptions;
    gateway?: GatewayClient;
    /** Route the stub through the real HTTP client so `h.net.fault = ...` can break the connection. */
    faults?: boolean;
    start?: number;
  } = {},
): Harness {
  const clock = { now: opts.start ?? NOON };
  const stub = createStubGateway({ now: () => clock.now, ...opts.stub });
  const net = faultyGateway(stub);
  const gw = opts.gateway ?? (opts.faults ? net.client : stub.client);
  const deps = { gateway: () => gw, now: () => clock.now };
  const app = buildApp(deps);
  const e = { ...env, ...opts.env } as Env;
  const h: Harness = {
    net,
    clock,
    advance: (ms) => {
      clock.now += ms;
    },
    stub,
    app,
    env: e,
    deps,
    client: (ip = nextIp()) => new Client(h, ip),
  };
  return h;
}

export class Client {
  cookies = new Map<string, string>();
  csrf = '';
  constructor(
    private h: Harness,
    private ip: string,
  ) {}

  async raw(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<Response> {
    const hdrs: Record<string, string> = { 'CF-Connecting-IP': this.ip, ...headers };
    if (this.cookies.size) hdrs.Cookie = [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
    if (body !== undefined) hdrs['Content-Type'] = 'application/json';
    if (method !== 'GET' && this.csrf && !('X-CSRF-Token' in headers)) hdrs['X-CSRF-Token'] = this.csrf;
    const res = await this.h.app.request(
      `https://harambee.test${path}`,
      {
        method,
        headers: hdrs,
        body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
      },
      this.h.env,
    );
    for (const sc of res.headers.getSetCookie()) {
      const [pair] = sc.split(';');
      const i = pair!.indexOf('=');
      const k = pair!.slice(0, i);
      const v = pair!.slice(i + 1);
      if (v === '' || /Max-Age=0/i.test(sc)) this.cookies.delete(k);
      else this.cookies.set(k, v);
    }
    return res;
  }

  async json<T = any>(
    method: string,
    path: string,
    body?: unknown,
    headers?: Record<string, string>,
  ): Promise<{ status: number; body: T; res: Response }> {
    const res = await this.raw(method, path, body, headers);
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null, res };
  }

  get = (path: string, headers?: Record<string, string>) => this.json('GET', path, undefined, headers);
  post = (path: string, body: unknown = {}, headers?: Record<string, string>) => this.json('POST', path, body, headers);

  async login(userId: string, pin: string) {
    const r = await this.post('/api/auth/login', { user_id: userId, pin });
    if (r.status === 200) this.csrf = r.body.data.csrf;
    return r;
  }
}

export interface TestUser {
  id: string;
  pin: string;
  name: string;
}

let userSeq = 0;
/** Fresh people, so tests never share a drive, a payment or a lockout counter. */
export async function createUsers(n: number): Promise<TestUser[]> {
  const db = env.DB;
  const out: TestUser[] = [];
  const stmts: D1PreparedStatement[] = [];
  for (let i = 0; i < n; i++) {
    userSeq++;
    const tag = `${Date.now().toString(36)}${userSeq}${Math.random().toString(36).slice(2, 6)}`;
    const u = { id: `usr_t${tag}`, pin: '482913', name: `Tester ${tag}`.slice(0, 40) };
    const h = await hashPin(env.PIN_PEPPER!, u.pin, 1000); // fewer iterations keep the suite fast; verify reads the stored count
    stmts.push(
      db
        .prepare(
          'INSERT INTO users (id, name, pin_hash, pin_salt, pin_iterations, created_at) VALUES (?, ?, ?, ?, ?, ?)',
        )
        .bind(u.id, u.name, h.hash, h.salt, h.iterations, NOON),
    );
    out.push(u);
  }
  await db.batch(stmts);
  return out;
}

/** A signed-in client for a user. */
export async function signedIn(h: Harness, who: { id: string; pin: string }, ip?: string): Promise<Client> {
  const c = h.client(ip);
  const r = await c.login(who.id, who.pin);
  if (r.status !== 200) throw new Error(`login failed: ${r.status} ${JSON.stringify(r.body)}`);
  return c;
}

export function key(n: number | string = Math.random().toString(36).slice(2)): string {
  return `key-${String(n).padStart(4, '0')}-${crypto.randomUUID()}`;
}

export interface TestDrive {
  id: string;
  users: Record<Role, TestUser>;
  /** Members' ids, by role. */
  members: Record<Role, string>;
  /** A client signed in as each role (created on first use). */
  as(role: Role): Promise<Client>;
}

export const DRIVE_BODY = {
  title: 'Bursary fund',
  purpose: 'Fees for three Form One students. Invented for the tests.',
  occasion: 'school_fees',
  target: 150000,
  deadline: '2026-12-20',
  payoutKind: 'till',
  payoutLabel: 'Till 123456 (test)',
};

/** Makes a drive with four fresh committee members, through the real API (so every rule on the way applies). */
export async function makeDrive(h: Harness, over: Record<string, unknown> = {}): Promise<TestDrive> {
  const [chair, treasurer, secretary, signatory] = await createUsers(4);
  const users = { chair: chair!, treasurer: treasurer!, secretary: secretary!, signatory: signatory! };
  const clients = new Map<Role, Client>();
  const as = async (role: Role) => {
    let c = clients.get(role);
    if (!c) {
      c = await signedIn(h, users[role]);
      clients.set(role, c);
    }
    return c;
  };
  const r = await (
    await as('chair')
  ).post('/api/drives', {
    client_key: key(),
    ...DRIVE_BODY,
    committee: { chair: chair!.id, treasurer: treasurer!.id, secretary: secretary!.id, signatory: signatory!.id },
    ...over,
  });
  if (r.status !== 201) throw new Error(`makeDrive: ${r.status} ${JSON.stringify(r.body)}`);
  const id = r.body.data.id as string;
  const rows = await env.DB.prepare('SELECT id, role FROM committee_members WHERE drive_id = ?')
    .bind(id)
    .all<{ id: string; role: Role }>();
  const members = Object.fromEntries(rows.results.map((m) => [m.role, m.id])) as Record<Role, string>;
  return { id, users, members, as };
}

let phoneSeq = 100000;
/** A synthetic number that no test has used before (07 + 8 digits). */
export function newPhone(): string {
  phoneSeq++;
  return `07${String(phoneSeq).padStart(8, '0')}`;
}

/** A contributor starts a payment. Returns the raw response so tests can look at refusals too. */
export function pay(buyer: Client, driveId: string, over: Record<string, unknown> = {}) {
  return buyer.post(`/api/pub/drives/${driveId}/pay`, {
    checkout_key: key(),
    phone: newPhone(),
    amount: 500,
    scenario: 'success',
    ...over,
  });
}

/** A contributor pledges. */
export function pledge(buyer: Client, driveId: string, over: Record<string, unknown> = {}) {
  return buyer.post(`/api/pub/drives/${driveId}/pledges`, {
    client_key: key(),
    amount: 2000,
    promise_date: '2026-12-10',
    phone: newPhone(),
    show_name: false,
    ...over,
  });
}

/** Gateway timings in the stub: callback 3 s, verified 2 s later. */
export const SETTLE_MS = 6000;

export async function poll(buyer: Client, contributionId: string) {
  const r = await buyer.get(`/api/pub/contributions/${contributionId}`);
  return r.body.data as { stage: string; receipt_id: string | null; [k: string]: any };
}

/** Pays and waits (on the fake clock) until the gateway has verified the success. Returns the contribution id. */
export async function paid(h: Harness, driveId: string, over: Record<string, unknown> = {}): Promise<string> {
  const buyer = h.client();
  const r = await pay(buyer, driveId, over);
  if (r.status !== 201) throw new Error(`pay: ${r.status} ${JSON.stringify(r.body)}`);
  h.advance(SETTLE_MS);
  const v = await poll(buyer, r.body.data.id);
  if (v.stage !== 'paid') throw new Error(`not paid: ${v.stage}`);
  return r.body.data.id as string;
}

export async function recordCash(treasurer: Client, d: TestDrive, over: Record<string, unknown> = {}) {
  return treasurer.post(`/api/d/${d.id}/cash`, {
    client_key: key(),
    amount: 1000,
    given_by: 'Church collection',
    counted_by: d.members.secretary,
    ...over,
  });
}

export async function decideCash(
  who: Client,
  d: TestDrive,
  cashId: string,
  decision: 'approve' | 'reject' = 'approve',
) {
  return who.post(`/api/d/${d.id}/cash/${cashId}/decision`, { decision });
}

export async function proposeSpend(treasurer: Client, d: TestDrive, over: Record<string, unknown> = {}) {
  return treasurer.post(`/api/d/${d.id}/spend`, {
    client_key: key(),
    amount: 500,
    payee: 'School bursar',
    purpose: 'First term fees',
    evidence_ref: 'Receipt 4471',
    ...over,
  });
}

export async function decideSpend(who: Client, d: TestDrive, id: string, decision: 'approve' | 'reject' = 'approve') {
  return who.post(`/api/d/${d.id}/spend/${id}/decision`, { decision });
}

/** Puts `amount` in the pot through cash that a different member approved. */
export async function fund(d: TestDrive, amount: number): Promise<void> {
  const r = await recordCash(await d.as('treasurer'), d, { amount });
  if (r.status !== 201) throw new Error(`fund: ${r.status} ${JSON.stringify(r.body)}`);
  const a = await decideCash(await d.as('signatory'), d, r.body.data.id);
  if (a.status !== 200) throw new Error(`fund approve: ${a.status} ${JSON.stringify(a.body)}`);
}

export async function ledgerOf(h: Harness, driveId: string) {
  const r = await h.client().get(`/api/pub/drives/${driveId}/ledger`);
  return r.body.data as {
    drive: { status: string; title: string };
    entries: any[];
    totals: {
      raised: number;
      mpesa: number;
      cash: number;
      spent: number;
      disposed: number;
      balance: number;
      pledged: number;
      pledges_outstanding: number;
    };
    reconciles: boolean;
    report: any;
  };
}

/** Closes a drive the way the app does: the chair proposes, a different member approves. Returns the closing's id. */
export async function closeDrive(
  d: TestDrive,
  disposition: 'returned' | 'carried' = 'returned',
  carriedTo?: string,
): Promise<string> {
  const prop = await (await d.as('chair')).post(`/api/d/${d.id}/closure`, { disposition, carried_to: carriedTo });
  if (prop.status !== 201) throw new Error(`closure: ${prop.status} ${JSON.stringify(prop.body)}`);
  const ok = await (
    await d.as('signatory')
  ).post(`/api/d/${d.id}/closure/${prop.body.data.id}/decision`, { decision: 'approve' });
  if (ok.status !== 200) throw new Error(`close: ${ok.status} ${JSON.stringify(ok.body)}`);
  return prop.body.data.id as string;
}
