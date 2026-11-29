/**
 * Who may do what on a drive. The two-person rule: whoever recorded or counted cash, proposed spending, or proposed the
 * closing can never be the one who decides it. The database enforces the same rule with triggers
 * (`approvals_not_the_author`); these functions give the friendly refusal first and are what the tests read as the spec.
 */
export type Role = 'chair' | 'treasurer' | 'secretary' | 'signatory';
export const ROLES: readonly Role[] = ['chair', 'treasurer', 'secretary', 'signatory'];
export type SubjectType = 'cash' | 'disbursement' | 'closure';

export interface Member {
  id: string;
  role: Role;
}

export interface Subject {
  type: SubjectType;
  /** Cash: who recorded it. Spending and closing: who proposed it. */
  authorId: string;
  /** Cash only: the member who counted it. */
  counterId?: string;
  status: 'proposed' | 'approved' | 'rejected';
}

export type Refusal = 'not_on_committee' | 'is_author' | 'is_counter' | 'already_decided';

export function mayDecide(
  subject: Subject,
  approver: Member | undefined,
): { ok: true } | { ok: false; reason: Refusal } {
  if (!approver) return { ok: false, reason: 'not_on_committee' };
  if (subject.status !== 'proposed') return { ok: false, reason: 'already_decided' };
  if (approver.id === subject.authorId) return { ok: false, reason: 'is_author' };
  if (subject.type === 'cash' && subject.counterId !== undefined && approver.id === subject.counterId)
    return { ok: false, reason: 'is_counter' };
  return { ok: true };
}

/** Who may start each kind of thing. */
export function mayPropose(type: SubjectType, role: Role): boolean {
  if (type === 'closure') return role === 'chair';
  return role === 'treasurer';
}

export interface CommitteeInput {
  chair: string;
  treasurer: string;
  secretary: string;
  signatory: string;
}

/** The committee needs four different people, one for each role. Returns the first problem, or null. */
export function committeeProblem(c: Partial<CommitteeInput>): { field: Role; message: string } | null {
  for (const r of ROLES) if (!c[r]) return { field: r, message: 'Choose a person for each role.' };
  const seen = new Set<string>();
  for (const r of ROLES) {
    const id = c[r]!;
    if (seen.has(id)) return { field: r, message: 'Each role needs a different person.' };
    seen.add(id);
  }
  return null;
}

export const REFUSAL_TEXT: Readonly<Record<Refusal, string>> = {
  not_on_committee: 'Only a member of this committee can do this.',
  is_author: 'You recorded or proposed this, so another committee member has to decide it.',
  is_counter: 'You counted this cash, so another committee member has to decide it.',
  already_decided: 'This has already been decided.',
};
