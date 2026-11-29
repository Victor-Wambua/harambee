/** The app's only network module. Same-origin calls to the Harambee Worker; the browser never calls the gateway. */

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public field?: string,
    public retryAfter?: number,
  ) {
    super(message);
  }
}

type Handler = () => void;
const handlers: { unauthenticated: Handler; locked: Handler } = { unauthenticated: () => {}, locked: () => {} };

export function onAuthProblem(h: { unauthenticated: Handler; locked: Handler }): void {
  handlers.unauthenticated = h.unauthenticated;
  handlers.locked = h.locked;
}

function csrf(): string {
  const m = /(?:^|;\s*)hb_csrf=([^;]+)/.exec(document.cookie);
  return m ? decodeURIComponent(m[1]!) : '';
}

export async function api<T>(
  method: 'GET' | 'POST',
  path: string,
  body?: unknown,
  opts: { background?: boolean; quietAuth?: boolean; headers?: Record<string, string> } = {},
): Promise<T> {
  const headers: Record<string, string> = { ...opts.headers };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (method !== 'GET') headers['X-CSRF-Token'] = csrf();
  if (opts.background) headers['X-Background'] = '1';
  let res: Response;
  try {
    res = await fetch(path, {
      method,
      headers,
      credentials: 'same-origin',
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError(0, 'offline', 'No connection.');
  }
  let json: { data?: T; error?: { code: string; message: string; field?: string } } = {};
  try {
    json = await res.json();
  } catch {
    if (!res.ok) throw new ApiError(res.status, 'bad_response', 'Unexpected answer from the server.');
  }
  if (!res.ok) {
    const e = json.error ?? { code: 'error', message: 'Something went wrong.' };
    const ra = Number(res.headers.get('Retry-After'));
    if (!opts.quietAuth) {
      if (res.status === 401 && e.code === 'unauthenticated') handlers.unauthenticated();
      if (res.status === 423) handlers.locked();
    }
    throw new ApiError(res.status, e.code, e.message, e.field, Number.isFinite(ra) && ra > 0 ? ra : undefined);
  }
  return json.data as T;
}

export const newKey = (): string => crypto.randomUUID();

// Shapes the Worker returns (worker/services/*.ts).
export type Role = 'chair' | 'treasurer' | 'secretary' | 'signatory';

export interface AppInfo {
  demo: boolean;
  gateway_kind: 'mock' | 'sandbox' | 'unknown';
  scenarios: string[];
  max_payment_kes: number;
  sandbox_charge_kes: number | null;
  configured: boolean;
}

export interface DriveSeat {
  id: string;
  title: string;
  status: 'open' | 'closed';
  held: boolean;
  role: Role;
  member_id: string;
}

export interface Boot {
  app: AppInfo;
  login_users: { id: string; name: string; demo_pin?: string }[];
  session: { locked: boolean; user: { id: string; name: string }; drives: DriveSeat[] } | null;
}

export interface Accepts {
  pledges: boolean;
  payments: boolean;
  reason: 'closed' | 'held' | 'deadline_passed' | null;
}

export interface ListedDrive {
  id: string;
  title: string;
  status: 'open' | 'closed';
  held: boolean;
  target: number;
  raised: number;
  percent: number;
  days_left: number;
}

export interface PublicDrive {
  id: string;
  title: string;
  purpose: string;
  occasion: string;
  target: number;
  deadline: string;
  days_left: number;
  status: 'open' | 'closed';
  held: boolean;
  payout: { kind: 'till' | 'number'; label: string };
  committee: { name: string; role: Role }[];
  raised: number;
  pledged: number;
  outstanding: number;
  pledge_count: number;
  spent: number;
  balance: number;
  percent: number;
  recent: { amount: number; who: string; at: string; via: 'mpesa' | 'cash' }[];
  accepts: Accepts;
  after_close_payments: number;
}

export interface PledgeInfo {
  id: string;
  amount: number;
  promise_date: string;
  status: 'active' | 'withdrawn';
  name: string | null;
  show_name: boolean;
  paid: number;
  fulfilled: number;
  gift: number;
  remaining: number;
  state: 'unpaid' | 'partly' | 'fulfilled' | 'withdrawn';
  timing: 'none' | 'upcoming' | 'due_today' | 'overdue';
  payments: { amount: number; at: string }[];
  drive: { id: string; title: string; status: 'open' | 'closed'; accepts_payments: boolean };
}

export type Stage =
  | 'requesting'
  | 'no_answer'
  | 'pending'
  | 'confirming'
  | 'paid'
  | 'failed'
  | 'cancelled'
  | 'timed_out'
  | 'needs_review'
  | 'after_close'
  | 'recorded';

export interface PaymentInfo {
  id: string;
  stage: Stage;
  amount: number;
  list_amount: number;
  test_charge: boolean;
  result_desc: string | null;
  reason: string | null;
  can_retry: boolean;
  expires_at: string | null;
  created_at: string;
  server_now: string;
  receipt_id: string | null;
  pledge_id: string | null;
  drive: { id: string; title: string; status: 'open' | 'closed' };
}

export interface ReceiptInfo {
  id: string;
  code: string;
  drive_id: string;
  drive_title: string;
  amount: number;
  mpesa_receipt: string;
  paid_at: string;
  phone_masked: string | null;
  name_shown: string | null;
}

export interface VerifyInfo {
  genuine: boolean;
  code: string;
  drive_title: string;
  amount: number;
  mpesa_receipt: string;
  paid_at: string;
}

export interface LedgerEntry {
  n: number;
  at: string;
  amount: number;
  balance_after: number;
  type: string;
  from: string;
  to: string;
  note: string;
}

export interface LedgerInfo {
  drive: { id: string; title: string; status: 'open' | 'closed'; target: number; closed_at: string | null };
  committee: { name: string; role: Role }[];
  entries: LedgerEntry[];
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
  report: null | {
    raised: number;
    spent: number;
    balance_disposed: number;
    disposition: 'returned' | 'carried';
    carried_to: string | null;
    pledged: number;
    pledges_unfulfilled: number;
    pledges_unfulfilled_amount: number;
    gifts_beyond_pledges: number;
    target: number;
    received_after_close: { count: number; amount: number };
  };
}

export type EntryStatus = 'proposed' | 'approved' | 'rejected';

export interface DeskPledge {
  id: string;
  who: string;
  masked: string | null;
  shown_publicly: boolean;
  promise_date: string;
  amount: number;
  paid: number;
  fulfilled: number;
  remaining: number;
  state: 'unpaid' | 'partly' | 'fulfilled' | 'withdrawn';
  timing: 'none' | 'upcoming' | 'due_today' | 'overdue';
}

export interface Desk {
  me: { member_id: string; role: Role; name: string };
  drive: {
    id: string;
    title: string;
    status: 'open' | 'closed';
    held: boolean;
    target: number;
    deadline: string;
    days_left: number;
    payout: { kind: 'till' | 'number'; label: string };
  };
  committee: { member_id: string; name: string; role: Role }[];
  money: {
    raised: number;
    mpesa: number;
    cash: number;
    spent: number;
    balance: number;
    pledged: number;
    outstanding: number;
    gifts: number;
  };
  pledges: DeskPledge[];
  cash: {
    id: string;
    amount: number;
    given_by: string;
    show_name: boolean;
    note: string | null;
    status: EntryStatus;
    recorded_by: string;
    counted_by: string;
    pledge_id: string | null;
    from_review: boolean;
    at: string;
    can_decide: boolean;
  }[];
  spends: {
    id: string;
    amount: number;
    payee: string;
    purpose: string;
    evidence_ref: string;
    status: EntryStatus;
    proposed_by: string;
    at: string;
    can_decide: boolean;
  }[];
  closure: null | {
    id: string;
    disposition: 'returned' | 'carried';
    carried_to: string | null;
    status: EntryStatus;
    proposed_by: string;
    can_decide: boolean;
  };
  attention: {
    id: string;
    amount: number;
    masked: string | null;
    reasons: string[];
    mpesa_receipt: string | null;
    at: string;
    can_resolve: boolean;
    kind: 'review' | 'after_close';
  }[];
  waiting_for_me: number;
  accepts: Accepts;
  today: string;
}
