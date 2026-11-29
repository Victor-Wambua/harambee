import type { Config, Env } from './env';
import type { GatewayClient } from './gateway/types';
import type { Role } from './domain/approval';

export interface Deps {
  gateway(cfg: Config): GatewayClient;
  now(): number;
}

export interface UserRow {
  id: string;
  name: string;
  pin_hash: string | null;
  pin_salt: string | null;
  pin_iterations: number | null;
  active: number;
  failed_count: number;
  locked_until: number;
  created_at: number;
}

export interface Auth {
  sessionId: string;
  user: UserRow;
}

export interface DriveRow {
  id: string;
  title: string;
  purpose: string;
  occasion: string;
  target: number;
  deadline: string;
  payout_kind: 'till' | 'number';
  payout_label: string;
  status: 'open' | 'closed';
  held: number;
  listed: number;
  created_by: string;
  client_key: string;
  created_at: number;
  closed_at: number | null;
}

export interface MemberRow {
  id: string;
  drive_id: string;
  user_id: string;
  role: Role;
  created_at: number;
}

/** The signed-in user's seat on one drive. */
export interface Seat {
  member: MemberRow;
  drive: DriveRow;
}

export type AppEnv = {
  Bindings: Env;
  Variables: { cfg: Config; deps: Deps; auth: Auth; ipHash: string; seat: Seat };
};
