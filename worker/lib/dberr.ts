/** The names the database triggers raise (migrations/0001_init.sql). The service turns them into plain answers. */
export type DbRule =
  | 'insufficient_balance'
  | 'drive_closed'
  | 'approver_is_author'
  | 'approver_not_on_committee'
  | 'approval_required'
  | 'ledger_source_invalid'
  | 'disposition_must_equal_balance'
  | 'unique';

const RULES: [string, DbRule][] = [
  ['insufficient_balance', 'insufficient_balance'],
  ['drive_closed', 'drive_closed'],
  ['approver_is_author', 'approver_is_author'],
  ['approver_not_on_committee', 'approver_not_on_committee'],
  ['approval_required', 'approval_required'],
  ['ledger_source_invalid', 'ledger_source_invalid'],
  ['disposition_must_equal_balance', 'disposition_must_equal_balance'],
  ['UNIQUE constraint failed', 'unique'],
];

export function dbRule(e: unknown): DbRule | null {
  const msg = e instanceof Error ? e.message : String(e);
  for (const [needle, rule] of RULES) if (msg.includes(needle)) return rule;
  return null;
}
