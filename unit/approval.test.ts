import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  REFUSAL_TEXT,
  ROLES,
  committeeProblem,
  mayDecide,
  mayPropose,
  type Member,
  type Role,
  type Subject,
} from '../worker/domain/approval';

const member = (id: string, role: Role): Member => ({ id, role });

describe('the two-person rule (properties)', () => {
  const subjectArb = fc.record({
    type: fc.constantFrom<Subject['type']>('cash', 'disbursement', 'closure'),
    authorId: fc.constantFrom('m1', 'm2', 'm3', 'm4'),
    counterId: fc.option(fc.constantFrom('m1', 'm2', 'm3', 'm4'), { nil: undefined }),
    status: fc.constant<Subject['status']>('proposed'),
  });
  const approverArb = fc
    .constantFrom('m1', 'm2', 'm3', 'm4')
    .chain((id) => fc.constantFrom<Role>(...ROLES).map((role) => member(id, role)));

  it('nobody can ever decide what they authored or, for cash, what they counted', () => {
    fc.assert(
      fc.property(subjectArb, approverArb, (s, a) => {
        const r = mayDecide(s, a);
        if (r.ok) {
          expect(a.id).not.toBe(s.authorId);
          if (s.type === 'cash' && s.counterId) expect(a.id).not.toBe(s.counterId);
        }
        if (a.id === s.authorId) expect(r.ok).toBe(false);
      }),
    );
  });

  it('a different member on the committee may decide, once', () => {
    const s: Subject = { type: 'disbursement', authorId: 'm1', status: 'proposed' };
    expect(mayDecide(s, member('m2', 'signatory'))).toEqual({ ok: true });
    expect(mayDecide({ ...s, status: 'approved' }, member('m2', 'signatory'))).toEqual({
      ok: false,
      reason: 'already_decided',
    });
  });

  it('refuses a stranger, the author and the counter, each with its own plain reason', () => {
    const cash: Subject = { type: 'cash', authorId: 'm1', counterId: 'm2', status: 'proposed' };
    expect(mayDecide(cash, undefined)).toEqual({ ok: false, reason: 'not_on_committee' });
    expect(mayDecide(cash, member('m1', 'treasurer'))).toEqual({ ok: false, reason: 'is_author' });
    expect(mayDecide(cash, member('m2', 'secretary'))).toEqual({ ok: false, reason: 'is_counter' });
    expect(mayDecide(cash, member('m3', 'chair'))).toEqual({ ok: true });
    for (const text of Object.values(REFUSAL_TEXT)) expect(text).not.toMatch(/!|error/i);
  });

  it('the counter rule applies to cash only', () => {
    const s: Subject = { type: 'disbursement', authorId: 'm1', counterId: 'm2', status: 'proposed' };
    expect(mayDecide(s, member('m2', 'chair'))).toEqual({ ok: true });
  });
});

describe('who may propose, and the committee', () => {
  it('the treasurer records cash and proposes spending; the chair proposes closing', () => {
    for (const role of ROLES) {
      expect(mayPropose('cash', role)).toBe(role === 'treasurer');
      expect(mayPropose('disbursement', role)).toBe(role === 'treasurer');
      expect(mayPropose('closure', role)).toBe(role === 'chair');
    }
  });

  it('needs four different people, one per role', () => {
    const ok = { chair: 'a', treasurer: 'b', secretary: 'c', signatory: 'd' };
    expect(committeeProblem(ok)).toBeNull();
    expect(committeeProblem({ ...ok, signatory: undefined })).toMatchObject({ field: 'signatory' });
    expect(committeeProblem({ ...ok, secretary: 'a' })).toMatchObject({ field: 'secretary' });
    expect(committeeProblem({})).toMatchObject({ field: 'chair' });
  });
});
