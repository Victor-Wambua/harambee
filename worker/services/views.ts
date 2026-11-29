/** What the app is told about a payment and about the deployment. Nothing here carries a phone number. */
import { buyerStage, type BuyerStage } from '../domain/payment-state';
import type { Config } from '../env';
import { MOCK_SCENARIOS } from '../gateway/types';
import { GATEWAY_MAX_KES, SANDBOX_CHARGE_KES } from '../../shared/money';
import type { ContributionRow } from './contributions';

export function appInfo(cfg: Config) {
  return {
    demo: cfg.demoMode,
    gateway_kind: cfg.gatewayKind,
    // Stub-only scenarios are offered on a local gateway only; the deployed mock gateway knows the shared eight.
    scenarios: cfg.demoMode && cfg.gatewayKind === 'mock' ? MOCK_SCENARIOS : [],
    max_payment_kes: GATEWAY_MAX_KES,
    sandbox_charge_kes: cfg.gatewayKind === 'sandbox' ? SANDBOX_CHARGE_KES : null,
    configured: cfg.problems.length === 0,
  };
}

export interface ContributionView {
  id: string;
  stage: BuyerStage;
  amount: number;
  list_amount: number;
  test_charge: boolean;
  result_desc: string | null;
  /** A short code for a failure produced here (the gateway refused or could not be reached). */
  reason: string | null;
  can_retry: boolean;
  expires_at: string | null;
  created_at: string;
  /** The server's clock, so the countdown follows the gateway and not a phone with the wrong time. */
  server_now: string;
  receipt_id: string | null;
  pledge_id: string | null;
  drive: { id: string; title: string; status: string };
}

export function contributionView(
  c: ContributionRow,
  extra: { cfg: Config; drive: { id: string; title: string; status: string }; receiptId: string | null; now: number },
): ContributionView {
  const stage = buyerStage({
    status: c.status,
    confirming: c.confirming === 1,
    counted: c.counted === 1,
    send_failures: c.send_failures,
    resolution: c.resolution,
  });
  return {
    id: c.id,
    stage,
    amount: c.amount,
    list_amount: c.list_amount,
    test_charge: extra.cfg.gatewayKind === 'sandbox' && c.list_amount !== c.amount,
    result_desc: c.status === 'failed' || c.status === 'cancelled' || c.status === 'timed_out' ? c.result_desc : null,
    reason: c.reason,
    can_retry: (stage === 'failed' || stage === 'cancelled' || stage === 'timed_out') && extra.drive.status === 'open',
    expires_at: c.expires_at ? new Date(c.expires_at).toISOString() : null,
    created_at: new Date(c.created_at).toISOString(),
    server_now: new Date(extra.now).toISOString(),
    receipt_id: extra.receiptId,
    pledge_id: c.pledge_id,
    drive: extra.drive,
  };
}
