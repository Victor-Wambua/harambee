import { useEffect, useRef, useState } from 'preact/hooks';
import { checkWholeKes } from '../../../shared/money';
import { api, ApiError, newKey, type Boot, type Desk, type DeskPledge, type DriveSeat } from '../api';
import { dayLabel, dayShortLabel, kes, todayNairobi, when } from '../format';
import { go } from '../router';
import { t } from '../strings';
import {
  A,
  Confirm,
  CopyButton,
  ErrorNote,
  Field,
  Loaded,
  StatusMark,
  Tag,
  errorText,
  focusFirst,
  useLoad,
  useTitle,
} from '../ui';

/* -------------------------------------------------------------- sign in */

export function SignIn(props: { boot: Boot; onSignedIn: () => void }) {
  useTitle(t.signIn.title);
  const users = props.boot.login_users;
  const [who, setWho] = useState('');
  const [pin, setPin] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [top, setTop] = useState<string | null>(null);

  async function submit(e: Event) {
    e.preventDefault();
    const found: Record<string, string> = {};
    if (!who) found.who = t.signIn.validWho;
    if (!/^\d{6}$/.test(pin)) found.pin = t.signIn.validPin;
    setErrors(found);
    setTop(null);
    if (Object.keys(found).length) return focusFirst(['who', 'pin'], found);
    setBusy(true);
    try {
      await api('POST', '/api/auth/login', { user_id: who, pin }, { quietAuth: true });
      props.onSignedIn();
    } catch (err) {
      if (err instanceof ApiError && err.field === 'pin') setErrors({ pin: err.message });
      else setTop(errorText(err));
      setPin('');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div class="page">
      <h1 tabIndex={-1}>{t.signIn.title}</h1>
      <p>{t.signIn.lead}</p>
      {users.length === 0 ? (
        <p class="muted">{t.signIn.none}</p>
      ) : (
        <form onSubmit={submit} noValidate>
          <fieldset aria-describedby={errors.who ? 'who-err' : undefined}>
            <legend>{t.signIn.who}</legend>
            {users.map((u, i) => (
              <label class="choice" key={u.id}>
                <input
                  id={i === 0 ? 'who' : undefined}
                  type="radio"
                  name="who"
                  value={u.id}
                  checked={who === u.id}
                  onChange={() => {
                    setWho(u.id);
                    if (u.demo_pin) setPin(u.demo_pin);
                  }}
                />
                <span>
                  {u.name}
                  {u.demo_pin && <span class="sub">{t.signIn.demoPin(u.demo_pin)}</span>}
                </span>
              </label>
            ))}
            {errors.who && (
              <p class="error" id="who-err" role="alert">
                {errors.who}
              </p>
            )}
          </fieldset>
          {users.some((u) => u.demo_pin) && <p class="small muted">{t.signIn.demoNote}</p>}
          <Field id="pin" label={t.signIn.pin} hint={t.signIn.pinHint} error={errors.pin}>
            {(aria) => (
              <input
                {...aria}
                type="password"
                inputMode="numeric"
                pattern="[0-9]*"
                autoComplete="current-password"
                enterKeyHint="go"
                maxLength={6}
                value={pin}
                onInput={(e) => setPin((e.target as HTMLInputElement).value)}
              />
            )}
          </Field>
          <ErrorNote error={top} />
          <button type="submit" class="btn btn-primary btn-block" disabled={busy}>
            {busy ? t.signIn.signingIn : t.signIn.submit}
          </button>
        </form>
      )}
    </div>
  );
}

/** Shown over the page when the session locked after inactivity: the PIN again, nothing else. */
export function LockDialog(props: { open: boolean; onUnlocked: () => void; onSignOut: () => void }) {
  const [pin, setPin] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (props.open && !d.open) d.showModal();
    if (!props.open && d.open) d.close();
  }, [props.open]);
  async function unlock(e: Event) {
    e.preventDefault();
    if (!/^\d{6}$/.test(pin)) return setError(t.signIn.validPin);
    setBusy(true);
    try {
      await api('POST', '/api/auth/unlock', { pin }, { quietAuth: true });
      setPin('');
      setError(null);
      props.onUnlocked();
    } catch (err) {
      setError(errorText(err));
      if (err instanceof ApiError && err.code === 'locked') props.onSignOut();
    } finally {
      setBusy(false);
    }
  }
  return (
    <dialog ref={ref} class="dialog" aria-labelledby="lock-title" onCancel={(e) => e.preventDefault()}>
      <h2 id="lock-title">{t.signIn.lockTitle}</h2>
      <p>{t.signIn.lockBody}</p>
      <form onSubmit={unlock} noValidate>
        <Field id="unlock-pin" label={t.signIn.pin} error={error}>
          {(aria) => (
            <input
              {...aria}
              type="password"
              inputMode="numeric"
              pattern="[0-9]*"
              autoComplete="current-password"
              maxLength={6}
              value={pin}
              onInput={(e) => setPin((e.target as HTMLInputElement).value)}
            />
          )}
        </Field>
        <div class="row">
          <button type="button" class="btn btn-quiet" onClick={props.onSignOut}>
            {t.nav.signOut}
          </button>
          <button type="submit" class="btn btn-primary" disabled={busy}>
            {t.signIn.unlock}
          </button>
        </div>
      </form>
    </dialog>
  );
}

/* ----------------------------------------------------------- my drives */

export function DeskList(props: { boot: Boot }) {
  useTitle(t.desk.title);
  const s = props.boot.session;
  if (!s) return null;
  return (
    <div class="page">
      <h1 tabIndex={-1}>{t.desk.title}</h1>
      <p class="muted">{t.desk.lead(s.user.name)}</p>
      {s.drives.length === 0 ? (
        <p>{t.desk.empty}</p>
      ) : (
        <ul class="drive-list">
          {s.drives.map((d: DriveSeat) => (
            <li key={d.id}>
              <A href={`/desk/${d.id}`} class="title">
                {d.title}
              </A>{' '}
              {d.status === 'closed' && <Tag>{t.desk.closedTag}</Tag>} {d.held && <Tag>{t.desk.heldTag}</Tag>}
              <p class="small muted">{t.desk.roleLine(t.roles[d.role].toLowerCase())}</p>
            </li>
          ))}
        </ul>
      )}
      <p>
        <A href="/desk/new" class="btn btn-primary">
          {t.desk.start}
        </A>
      </p>
    </div>
  );
}

/* ------------------------------------------------------------ new drive */

export function NewDrive(props: { boot: Boot }) {
  useTitle(t.newDrive.title);
  const me = props.boot.session?.user.id ?? '';
  const others = props.boot.login_users.filter((u) => u.id !== me);
  const [title, setTitle] = useState('');
  const [purpose, setPurpose] = useState('');
  const [occasion, setOccasion] = useState('other');
  const [target, setTarget] = useState('');
  const [deadline, setDeadline] = useState('');
  const [kind, setKind] = useState<'till' | 'number'>('till');
  const [label, setLabel] = useState('');
  const [treasurer, setTreasurer] = useState('');
  const [secretary, setSecretary] = useState('');
  const [signatory, setSignatory] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [top, setTop] = useState<string | null>(null);
  const key = useRef({ sig: '', key: newKey() });
  const today = todayNairobi();
  const order = [
    'title',
    'purpose',
    'target',
    'deadline',
    'payoutLabel',
    'committee.treasurer',
    'committee.secretary',
    'committee.signatory',
  ];

  function applyTemplate(k: 'school_fees' | 'wedding' | 'funeral' | 'medical') {
    const tpl = t.newDrive.templates_[k];
    setTitle(tpl.title);
    setPurpose(tpl.purpose);
    setOccasion(tpl.occasion);
  }

  async function submit(e: Event) {
    e.preventDefault();
    const f: Record<string, string> = {};
    if (title.trim().length < 3) f.title = t.newDrive.driveTitleHint;
    if (purpose.trim().length < 10) f.purpose = t.newDrive.purposeHint;
    if (!checkWholeKes(target, 100, 10_000_000).ok) f.target = t.newDrive.targetHint;
    if (!deadline || deadline < today) f.deadline = t.newDrive.deadlineHint;
    if (label.trim().length < 2) f.payoutLabel = t.newDrive.payoutHint;
    if (!treasurer) f['committee.treasurer'] = t.newDrive.choose;
    if (!secretary) f['committee.secretary'] = t.newDrive.choose;
    if (!signatory) f['committee.signatory'] = t.newDrive.choose;
    const picks = [treasurer, secretary, signatory].filter(Boolean);
    if (new Set(picks).size !== picks.length) f['committee.secretary'] = t.newDrive.committeeHint;
    setErrors(f);
    setTop(null);
    if (Object.keys(f).length) return focusFirst(order, f);
    const sig = JSON.stringify([
      title,
      purpose,
      occasion,
      target,
      deadline,
      kind,
      label,
      treasurer,
      secretary,
      signatory,
    ]);
    if (key.current.sig !== sig) key.current = { sig, key: newKey() };
    setBusy(true);
    try {
      const r = await api<{ id: string }>('POST', '/api/drives', {
        client_key: key.current.key,
        title,
        purpose,
        occasion,
        target: Number(target),
        deadline,
        payoutKind: kind,
        payoutLabel: label,
        committee: { chair: me, treasurer, secretary, signatory },
      });
      window.dispatchEvent(new Event('hb:refresh'));
      go(`/desk/${r.id}`);
    } catch (err) {
      if (err instanceof ApiError && err.field) {
        setErrors({ [err.field]: err.message });
        focusFirst(order, { [err.field]: err.message });
      } else setTop(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  const person = (id: string, text: string, value: string, set: (v: string) => void) => (
    <Field id={id} label={text} error={errors[id]}>
      {(aria) => (
        <select {...aria} value={value} onChange={(e) => set((e.target as HTMLSelectElement).value)}>
          <option value="">{t.newDrive.choose}</option>
          {others.map((u) => (
            <option key={u.id} value={u.id}>
              {u.name}
            </option>
          ))}
        </select>
      )}
    </Field>
  );

  return (
    <div class="page">
      <h1 tabIndex={-1}>{t.newDrive.title}</h1>
      <p>{t.newDrive.lead}</p>
      <fieldset>
        <legend>{t.newDrive.templates}</legend>
        <p class="hint">{t.newDrive.templateNote}</p>
        <div class="actions">
          {(['school_fees', 'wedding', 'funeral', 'medical'] as const).map((k) => (
            <button type="button" class="btn btn-quiet btn-small" key={k} onClick={() => applyTemplate(k)}>
              {t.occasions[k]}
            </button>
          ))}
        </div>
      </fieldset>
      <form onSubmit={submit} noValidate>
        <Field id="title" label={t.newDrive.driveTitle} hint={t.newDrive.driveTitleHint} error={errors.title}>
          {(aria) => (
            <input
              {...aria}
              type="text"
              maxLength={60}
              autoComplete="off"
              enterKeyHint="next"
              value={title}
              onInput={(e) => setTitle((e.target as HTMLInputElement).value)}
            />
          )}
        </Field>
        <Field id="purpose" label={t.newDrive.purpose} hint={t.newDrive.purposeHint} error={errors.purpose}>
          {(aria) => (
            <textarea
              {...aria}
              maxLength={600}
              value={purpose}
              onInput={(e) => setPurpose((e.target as HTMLTextAreaElement).value)}
            />
          )}
        </Field>
        <Field id="occasion" label={t.newDrive.occasion}>
          {(aria) => (
            <select {...aria} value={occasion} onChange={(e) => setOccasion((e.target as HTMLSelectElement).value)}>
              {(Object.keys(t.occasions) as (keyof typeof t.occasions)[]).map((k) => (
                <option key={k} value={k}>
                  {t.occasions[k]}
                </option>
              ))}
            </select>
          )}
        </Field>
        <Field id="target" label={t.newDrive.target} hint={t.newDrive.targetHint} error={errors.target}>
          {(aria) => (
            <input
              {...aria}
              class="amount-input"
              type="text"
              inputMode="numeric"
              pattern="[0-9]*"
              autoComplete="off"
              enterKeyHint="next"
              value={target}
              onInput={(e) => setTarget((e.target as HTMLInputElement).value)}
            />
          )}
        </Field>
        <Field id="deadline" label={t.newDrive.deadline} hint={t.newDrive.deadlineHint} error={errors.deadline}>
          {(aria) => (
            <input
              {...aria}
              type="date"
              min={today}
              value={deadline}
              onInput={(e) => setDeadline((e.target as HTMLInputElement).value)}
            />
          )}
        </Field>
        <fieldset>
          <legend>{t.newDrive.payoutKind}</legend>
          <label class="choice">
            <input type="radio" name="kind" checked={kind === 'till'} onChange={() => setKind('till')} />
            <span>{t.newDrive.payoutTill}</span>
          </label>
          <label class="choice">
            <input type="radio" name="kind" checked={kind === 'number'} onChange={() => setKind('number')} />
            <span>{t.newDrive.payoutNumber}</span>
          </label>
        </fieldset>
        <Field id="payoutLabel" label={t.newDrive.payoutLabel} hint={t.newDrive.payoutHint} error={errors.payoutLabel}>
          {(aria) => (
            <input
              {...aria}
              type="text"
              maxLength={40}
              autoComplete="off"
              enterKeyHint="next"
              value={label}
              onInput={(e) => setLabel((e.target as HTMLInputElement).value)}
            />
          )}
        </Field>
        <h2>{t.newDrive.committee}</h2>
        <p class="hint">{t.newDrive.committeeHint}</p>
        {person('committee.treasurer', t.newDrive.treasurer, treasurer, setTreasurer)}
        {person('committee.secretary', t.newDrive.secretary, secretary, setSecretary)}
        {person('committee.signatory', t.newDrive.signatory, signatory, setSignatory)}
        <ErrorNote error={top} />
        <button type="submit" class="btn btn-primary btn-block" disabled={busy}>
          {busy ? t.newDrive.creating : t.newDrive.submit}
        </button>
      </form>
    </div>
  );
}

/* ----------------------------------------------------------- drive desk */

export function DriveDesk(props: { id: string; done: string | null }) {
  const state = useLoad(() => api<Desk>('GET', `/api/d/${props.id}/desk`), [props.id]);
  useTitle(state.data?.drive.title ?? t.desk.title);
  return (
    <div class="page page-wide">
      <Loaded state={state}>{(d) => <DeskBody d={d} reload={state.reload} done={props.done} />}</Loaded>
    </div>
  );
}

type Pending = { kind: 'cash' | 'spend' | 'closure'; id: string; decision: 'approve' | 'reject'; body: string };
const DONE: Record<string, string> = { cash: t.cash.done, spend: t.spend.done, close: t.close.done };

function PledgeTable(props: { rows: DeskPledge[]; canRemind: boolean; onRemind: (id: string, who: string) => void }) {
  const stateMark = (s: DeskPledge) => (
    <StatusMark
      kind={s.state === 'fulfilled' ? 'ok' : s.state === 'withdrawn' ? 'off' : s.timing === 'overdue' ? 'warn' : 'wait'}
    >
      {t.pledge.states[s.state]}
      {s.timing === 'overdue' || s.timing === 'due_today' ? ` · ${t.pledge.timing[s.timing]}` : ''}
    </StatusMark>
  );
  return (
    <div class="table-wrap" role="region" aria-label={t.desk.pledgesCaption} tabIndex={0}>
      <table class="stack">
        <caption class="sr-only">{t.desk.pledgesCaption}</caption>
        <thead>
          <tr>
            <th scope="col">{t.desk.colWho}</th>
            <th scope="col">{t.desk.colDate}</th>
            <th scope="col" class="num">
              {t.desk.colPromised}
            </th>
            <th scope="col" class="num">
              {t.desk.colPaid}
            </th>
            <th scope="col" class="num">
              {t.desk.colLeft}
            </th>
            <th scope="col">{t.desk.colState}</th>
            {props.canRemind && <th scope="col">{t.desk.colAction}</th>}
          </tr>
        </thead>
        <tbody>
          {props.rows.map((p) => (
            <tr key={p.id}>
              <th scope="row" data-label={t.desk.colWho}>
                <span>
                  {p.who}
                  {p.shown_publicly && <span class="muted small"> · {t.desk.shownPublic}</span>}
                </span>
              </th>
              <td data-label={t.desk.colDate}>
                <span>{dayShortLabel(p.promise_date)}</span>
              </td>
              <td class="num" data-label={t.desk.colPromised}>
                {kes(p.amount)}
              </td>
              <td class="num" data-label={t.desk.colPaid}>
                {kes(p.paid)}
              </td>
              <td class="num" data-label={t.desk.colLeft}>
                {kes(p.remaining)}
              </td>
              <td data-label={t.desk.colState}>
                <span>{stateMark(p)}</span>
              </td>
              {props.canRemind && (
                <td data-label={t.desk.colAction}>
                  <span>
                    {p.remaining > 0 && p.state !== 'withdrawn' && (
                      <button type="button" class="btn btn-quiet btn-small" onClick={() => props.onRemind(p.id, p.who)}>
                        {t.desk.reminder}
                      </button>
                    )}
                  </span>
                </td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function DeskBody(props: { d: Desk; reload: () => void; done: string | null }) {
  const { d } = props;
  const open = d.drive.status === 'open';
  const role = d.me.role;
  const [pending, setPending] = useState<Pending | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(props.done ? (DONE[props.done] ?? null) : null);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState<{ who: string; text: string } | null>(null);
  const [resolving, setResolving] = useState<{ id: string; kind: 'review' | 'after_close' } | null>(null);
  const [note, setNote] = useState('');

  async function decide() {
    if (!pending) return;
    setBusy(true);
    setError(null);
    const path = pending.kind === 'cash' ? 'cash' : pending.kind === 'spend' ? 'spend' : 'closure';
    try {
      await api('POST', `/api/d/${d.drive.id}/${path}/${pending.id}/decision`, { decision: pending.decision });
      setNotice(pending.decision === 'approve' ? t.desk.approved : t.desk.rejected);
      window.dispatchEvent(new Event('hb:refresh'));
    } catch (e) {
      setError(errorText(e));
    } finally {
      setPending(null);
      setBusy(false);
      props.reload();
    }
  }

  async function resolve(resolution: 'recorded' | 'not_received' | 'acknowledged') {
    if (!resolving) return;
    if (note.trim().length < 3) return setError(t.desk.resolveNoteHint);
    setBusy(true);
    setError(null);
    try {
      await api('POST', `/api/d/${d.drive.id}/contributions/${resolving.id}/resolve`, {
        resolution,
        note: note.trim(),
      });
      setNotice(resolution === 'recorded' ? t.desk.resolveRecordedDone : t.desk.resolveDone);
      setResolving(null);
      setNote('');
      props.reload();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  async function reminder(pledgeId: string, who: string) {
    setError(null);
    try {
      const r = await api<{ text: string }>('POST', `/api/d/${d.drive.id}/reminders`, { pledge_id: pledgeId });
      setDraft({ who, text: r.text });
    } catch (e) {
      setError(errorText(e));
    }
  }

  const waiting = [
    ...d.cash
      .filter((c) => c.status === 'proposed' && c.can_decide)
      .map((c) => ({
        kind: 'cash' as const,
        id: c.id,
        title: `${t.desk.cashHeading}: ${kes(c.amount)}`,
        detail: `${c.given_by}. ${t.desk.recordedBy(c.recorded_by, c.counted_by)}`,
        body: t.desk.approveCashBody(kes(c.amount), c.given_by),
      })),
    ...d.spends
      .filter((s) => s.status === 'proposed' && s.can_decide)
      .map((s) => ({
        kind: 'spend' as const,
        id: s.id,
        title: `${t.desk.spendHeading}: ${kes(s.amount)}`,
        detail: `${s.payee}. ${s.purpose} (${s.evidence_ref}). ${t.desk.proposedBy(s.proposed_by)}`,
        body: t.desk.approveSpendBody(kes(s.amount), s.payee),
      })),
    ...(d.closure && d.closure.status === 'proposed' && d.closure.can_decide
      ? [
          {
            kind: 'closure' as const,
            id: d.closure.id,
            title: t.desk.closeHeading,
            detail: t.desk.closeStatus(
              d.closure.proposed_by,
              d.closure.disposition === 'carried'
                ? t.desk.closeCarried(d.closure.carried_to ?? '')
                : t.desk.closeReturned,
            ),
            body: t.desk.approveCloseBody,
          },
        ]
      : []),
  ];
  const activePledges = d.pledges.filter((p) => p.state === 'unpaid' || p.state === 'partly');
  const donePledges = d.pledges.filter((p) => !(p.state === 'unpaid' || p.state === 'partly'));
  const canRemind = role === 'treasurer' && open;

  return (
    <>
      <p class="muted small">
        {t.desk.roleLine(t.roles[role].toLowerCase())} · {d.me.name}
      </p>
      <h1 tabIndex={-1}>{d.drive.title}</h1>
      <p class="no-print">
        {d.drive.status === 'closed' && <Tag>{t.desk.closedTag}</Tag>} {d.drive.held && <Tag>{t.desk.heldTag}</Tag>}{' '}
        <A href={`/d/${d.drive.id}`}>{t.desk.public}</A> · <A href={`/d/${d.drive.id}/ledger`}>{t.desk.ledger}</A>
      </p>
      {d.drive.held && (
        <div class="notice notice-bad" role="alert">
          {t.desk.held}
        </div>
      )}
      {notice && (
        <div class="notice notice-ok" role="status">
          {notice}
        </div>
      )}
      <ErrorNote error={error} />

      <dl class="tally">
        <div>
          <dt>{t.common.raised}</dt>
          <dd>{kes(d.money.raised)}</dd>
        </div>
        <div>
          <dt>{t.common.spent}</dt>
          <dd>{kes(d.money.spent)}</dd>
        </div>
        <div>
          <dt>{t.common.balance}</dt>
          <dd>{kes(d.money.balance)}</dd>
        </div>
        <div>
          <dt>{t.common.promised}</dt>
          <dd>{kes(d.money.outstanding)}</dd>
        </div>
      </dl>
      <p class="small muted">
        {t.home.daysLeft(d.drive.days_left)} · {t.drive.deadline(dayLabel(d.drive.deadline))}
      </p>

      <div class="desk-grid">
        <section class="section" aria-labelledby="waiting-h">
          <h2 id="waiting-h">
            {t.desk.waitingHeading}
            {waiting.length > 0 && ` (${waiting.length})`}
          </h2>
          {waiting.length === 0 ? (
            <p class="muted">{t.desk.waitingNone}</p>
          ) : (
            <>
              <p class="small muted">{t.desk.waitingNote}</p>
              {waiting.map((w) => (
                <div class="item" key={w.id}>
                  <p class="head">
                    <strong>{w.title}</strong>
                  </p>
                  <p class="small">{w.detail}</p>
                  <div class="actions">
                    <button
                      type="button"
                      class="btn btn-primary btn-small"
                      onClick={() => setPending({ kind: w.kind, id: w.id, decision: 'approve', body: w.body })}
                    >
                      {t.desk.approve}
                    </button>
                    <button
                      type="button"
                      class="btn btn-quiet btn-small"
                      onClick={() =>
                        setPending({ kind: w.kind, id: w.id, decision: 'reject', body: t.desk.rejectBody })
                      }
                    >
                      {t.desk.reject}
                    </button>
                  </div>
                </div>
              ))}
            </>
          )}
        </section>

        <section class="section" aria-labelledby="attention-h">
          <h2 id="attention-h">{t.desk.attentionHeading}</h2>
          {d.attention.length === 0 ? (
            <p class="muted">{t.desk.attentionNone}</p>
          ) : (
            d.attention.map((a) => (
              <div class="item" key={a.id}>
                <p class="head">
                  <strong class="nowrap">{kes(a.amount)}</strong>{' '}
                  <span class="muted small">
                    {when(a.at)}
                    {a.masked ? ` · ${a.masked}` : ''}
                  </span>
                </p>
                <ul class="small">
                  {a.reasons.map((r) => (
                    <li key={r}>{t.desk.attentionReasons[r] ?? r}</li>
                  ))}
                </ul>
                {a.mpesa_receipt && <p class="small mono">{a.mpesa_receipt}</p>}
                {a.can_resolve && (
                  <button
                    type="button"
                    class="btn btn-secondary btn-small"
                    onClick={() => {
                      setResolving({ id: a.id, kind: a.kind });
                      setNote('');
                    }}
                  >
                    {t.desk.resolveOpen}
                  </button>
                )}
              </div>
            ))
          )}
        </section>

        <section class="section span" aria-labelledby="pledges-h">
          <h2 id="pledges-h">{t.desk.pledgesHeading}</h2>
          <p class="small muted">{t.desk.pledgesNote}</p>
          {d.pledges.length === 0 ? (
            <p class="muted">{t.desk.pledgesNone}</p>
          ) : (
            <>
              {activePledges.length > 0 && (
                <PledgeTable rows={activePledges} canRemind={canRemind} onRemind={reminder} />
              )}
              {donePledges.length > 0 && (
                <details class="fold">
                  <summary>{t.desk.pledgesDone(donePledges.length)}</summary>
                  <PledgeTable rows={donePledges} canRemind={false} onRemind={reminder} />
                </details>
              )}
            </>
          )}
        </section>

        <section class="section" aria-labelledby="cash-h">
          <h2 id="cash-h">{t.desk.cashHeading}</h2>
          {canRemind && (
            <p>
              <A href={`/desk/${d.drive.id}/cash`} class="btn btn-secondary">
                {t.desk.recordCash}
              </A>
            </p>
          )}
          {d.cash.length === 0 ? (
            <p class="muted">{t.desk.cashNone}</p>
          ) : (
            d.cash.map((c) => (
              <div class="item" key={c.id}>
                <p class="head">
                  <strong class="nowrap">{kes(c.amount)}</strong>
                  <StatusMark kind={c.status === 'approved' ? 'ok' : c.status === 'rejected' ? 'bad' : 'wait'}>
                    {t.desk.status[c.status]}
                  </StatusMark>
                </p>
                <p class="small">
                  {c.given_by} ({c.show_name ? t.desk.shownPublic : t.desk.notShown}).{' '}
                  {t.desk.recordedBy(c.recorded_by, c.counted_by)}. {when(c.at)}
                  {c.from_review ? `. ${t.desk.fromReview}` : ''}
                </p>
                {c.note && <p class="small muted">{c.note}</p>}
                {c.status === 'proposed' && !c.can_decide && <p class="small muted">{t.desk.youRecorded}</p>}
              </div>
            ))
          )}
        </section>

        <section class="section" aria-labelledby="spend-h">
          <h2 id="spend-h">{t.desk.spendHeading}</h2>
          {canRemind && (
            <p>
              <A href={`/desk/${d.drive.id}/spend`} class="btn btn-secondary">
                {t.desk.proposeSpend}
              </A>
            </p>
          )}
          {d.spends.length === 0 ? (
            <p class="muted">{t.desk.spendNone}</p>
          ) : (
            d.spends.map((s) => (
              <div class="item" key={s.id}>
                <p class="head">
                  <strong class="nowrap">{kes(s.amount)}</strong>
                  <StatusMark kind={s.status === 'approved' ? 'ok' : s.status === 'rejected' ? 'bad' : 'wait'}>
                    {t.desk.status[s.status]}
                  </StatusMark>
                </p>
                <p class="small">
                  {s.payee}. {s.purpose} ({s.evidence_ref}). {t.desk.proposedBy(s.proposed_by)}. {when(s.at)}
                </p>
                {s.status === 'proposed' && !s.can_decide && <p class="small muted">{t.desk.youProposed}</p>}
              </div>
            ))
          )}
        </section>

        <section class="section span" aria-labelledby="close-h">
          <h2 id="close-h">{t.desk.closeHeading}</h2>
          {!open ? (
            <p>{t.desk.closedBody}</p>
          ) : d.closure ? (
            <p>
              {t.desk.closeStatus(
                d.closure.proposed_by,
                d.closure.disposition === 'carried'
                  ? t.desk.closeCarried(d.closure.carried_to ?? '')
                  : t.desk.closeReturned,
              )}{' '}
              <StatusMark kind="wait">{t.desk.status[d.closure.status]}</StatusMark>
              {!d.closure.can_decide && role === 'chair' && (
                <>
                  <br />
                  <span class="muted small">{t.desk.youProposed}</span>
                </>
              )}
            </p>
          ) : (
            <>
              <p class="muted">{t.desk.closeNone}</p>
              {role === 'chair' && (
                <A href={`/desk/${d.drive.id}/close`} class="btn btn-secondary">
                  {t.desk.closePropose}
                </A>
              )}
            </>
          )}
        </section>
      </div>

      <Confirm
        open={pending !== null}
        title={pending?.decision === 'approve' ? t.desk.decideApprove : t.desk.decideReject}
        yes={pending?.decision === 'approve' ? t.desk.approve : t.desk.reject}
        no={t.common.cancel}
        danger={pending?.decision === 'reject'}
        busy={busy}
        onYes={decide}
        onNo={() => setPending(null)}
      >
        <p>{pending?.body}</p>
      </Confirm>

      <Confirm
        open={draft !== null}
        title={t.desk.reminderTitle}
        yes={t.common.close}
        no={t.common.cancel}
        busy={false}
        onYes={() => setDraft(null)}
        onNo={() => setDraft(null)}
      >
        <p class="small muted">{t.desk.reminderBody}</p>
        <p>
          <strong>{draft?.who}</strong>
        </p>
        <p class="pledge-link">{draft?.text}</p>
        {draft && (
          <CopyButton
            text={draft.text}
            label={t.desk.reminderCopy}
            done={t.common.copied}
            failed={t.common.copyFailed}
          />
        )}
      </Confirm>

      <Confirm
        open={resolving !== null}
        title={t.desk.attentionHeading}
        yes={t.common.close}
        no={t.common.cancel}
        busy={false}
        onYes={() => setResolving(null)}
        onNo={() => setResolving(null)}
      >
        <Field id="resolve-note" label={t.desk.resolveNote} hint={t.desk.resolveNoteHint}>
          {(aria) => (
            <input
              {...aria}
              type="text"
              maxLength={100}
              autoComplete="off"
              value={note}
              onInput={(e) => setNote((e.target as HTMLInputElement).value)}
            />
          )}
        </Field>
        <div class="actions">
          {resolving?.kind === 'review' ? (
            <>
              <button
                type="button"
                class="btn btn-primary btn-small"
                disabled={busy}
                onClick={() => resolve('recorded')}
              >
                {t.desk.recordedFound}
              </button>
              <button
                type="button"
                class="btn btn-secondary btn-small"
                disabled={busy}
                onClick={() => resolve('not_received')}
              >
                {t.desk.notReceived}
              </button>
            </>
          ) : (
            <button
              type="button"
              class="btn btn-primary btn-small"
              disabled={busy}
              onClick={() => resolve('acknowledged')}
            >
              {t.desk.acknowledged}
            </button>
          )}
        </div>
      </Confirm>
    </>
  );
}

/* --------------------------------------------------- cash, spend, close */

const useDesk = (id: string) => useLoad(() => api<Desk>('GET', `/api/d/${id}/desk`), [id]);

export function CashNew(props: { id: string }) {
  const desk = useDesk(props.id);
  useTitle(t.cash.title);
  return (
    <div class="page">
      <Loaded state={desk}>{(d) => <CashForm d={d} />}</Loaded>
    </div>
  );
}

function CashForm(props: { d: Desk }) {
  const { d } = props;
  const [amount, setAmount] = useState('');
  const [givenBy, setGivenBy] = useState('');
  const [show, setShow] = useState(false);
  const [countedBy, setCountedBy] = useState('');
  const [pledgeId, setPledgeId] = useState('');
  const [note, setNote] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [top, setTop] = useState<string | null>(null);
  const key = useRef({ sig: '', key: newKey() });
  const order = ['amount', 'given_by', 'counted_by'];

  async function submit(e: Event) {
    e.preventDefault();
    const f: Record<string, string> = {};
    if (!checkWholeKes(amount, 1, 10_000_000).ok) f.amount = t.cash.validAmount;
    if (!givenBy.trim()) f.given_by = t.cash.validGivenBy;
    if (!countedBy) f.counted_by = t.cash.validCountedBy;
    setErrors(f);
    setTop(null);
    if (Object.keys(f).length) return focusFirst(order, f);
    const sig = JSON.stringify([amount, givenBy, show, countedBy, pledgeId, note]);
    if (key.current.sig !== sig) key.current = { sig, key: newKey() };
    setBusy(true);
    try {
      await api('POST', `/api/d/${d.drive.id}/cash`, {
        client_key: key.current.key,
        amount: Number(amount),
        given_by: givenBy,
        show_name: show,
        counted_by: countedBy,
        pledge_id: pledgeId || undefined,
        note: note || undefined,
      });
      go(`/desk/${d.drive.id}?done=cash`);
    } catch (err) {
      if (err instanceof ApiError && err.field && [...order, 'pledge_id'].includes(err.field)) {
        setErrors({ [err.field]: err.message });
        focusFirst(order, { [err.field]: err.message });
      } else setTop(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  if (d.me.role !== 'treasurer' || d.drive.status !== 'open')
    return <div class="notice notice-warn">{d.drive.status !== 'open' ? t.desk.closedBody : t.desk.commonDecline}</div>;

  return (
    <>
      <h1 tabIndex={-1}>{t.cash.title}</h1>
      <p class="muted">{d.drive.title}</p>
      <p>{t.cash.lead}</p>
      <form onSubmit={submit} noValidate>
        <Field id="amount" label={t.cash.amount} hint={t.cash.amountHint} error={errors.amount}>
          {(aria) => (
            <input
              {...aria}
              class="amount-input"
              type="text"
              inputMode="numeric"
              pattern="[0-9]*"
              autoComplete="off"
              enterKeyHint="next"
              value={amount}
              onInput={(e) => setAmount((e.target as HTMLInputElement).value)}
            />
          )}
        </Field>
        <Field id="given_by" label={t.cash.givenBy} hint={t.cash.givenByHint} error={errors.given_by}>
          {(aria) => (
            <input
              {...aria}
              type="text"
              maxLength={40}
              autoComplete="off"
              enterKeyHint="next"
              value={givenBy}
              onInput={(e) => setGivenBy((e.target as HTMLInputElement).value)}
            />
          )}
        </Field>
        <label class="choice">
          <input type="checkbox" checked={show} onChange={(e) => setShow((e.target as HTMLInputElement).checked)} />
          <span>{t.cash.showName}</span>
        </label>
        <Field id="counted_by" label={t.cash.countedBy} hint={t.cash.countedByHint} error={errors.counted_by}>
          {(aria) => (
            <select {...aria} value={countedBy} onChange={(e) => setCountedBy((e.target as HTMLSelectElement).value)}>
              <option value="">{t.newDrive.choose}</option>
              {d.committee.map((m) => (
                <option key={m.member_id} value={m.member_id}>
                  {m.name} ({t.roles[m.role]})
                </option>
              ))}
            </select>
          )}
        </Field>
        <Field id="pledge_id" label={t.cash.pledge} hint={t.cash.pledgeHint} error={errors.pledge_id} optional>
          {(aria) => (
            <select {...aria} value={pledgeId} onChange={(e) => setPledgeId((e.target as HTMLSelectElement).value)}>
              <option value="">{t.cash.pledgeNone}</option>
              {d.pledges
                .filter((p) => p.remaining > 0)
                .map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.who}: {kes(p.remaining)}
                  </option>
                ))}
            </select>
          )}
        </Field>
        <Field id="note" label={t.cash.note} hint={t.cash.noteHint} optional>
          {(aria) => (
            <input
              {...aria}
              type="text"
              maxLength={120}
              autoComplete="off"
              enterKeyHint="done"
              value={note}
              onInput={(e) => setNote((e.target as HTMLInputElement).value)}
            />
          )}
        </Field>
        <ErrorNote error={top} />
        <button type="submit" class="btn btn-primary btn-block" disabled={busy}>
          {t.cash.submit}
        </button>
      </form>
    </>
  );
}

export function SpendNew(props: { id: string }) {
  const desk = useDesk(props.id);
  useTitle(t.spend.title);
  return (
    <div class="page">
      <Loaded state={desk}>{(d) => <SpendForm d={d} />}</Loaded>
    </div>
  );
}

function SpendForm(props: { d: Desk }) {
  const { d } = props;
  const [amount, setAmount] = useState('');
  const [payee, setPayee] = useState('');
  const [purpose, setPurpose] = useState('');
  const [evidence, setEvidence] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [top, setTop] = useState<string | null>(null);
  const key = useRef({ sig: '', key: newKey() });
  const order = ['amount', 'payee', 'purpose', 'evidence_ref'];

  async function submit(e: Event) {
    e.preventDefault();
    const f: Record<string, string> = {};
    const a = checkWholeKes(amount, 1, 10_000_000);
    if (!a.ok) f.amount = t.spend.validAmount;
    else if (a.amount > d.money.balance) f.amount = t.spend.tooMuch(kes(d.money.balance));
    if (payee.trim().length < 2) f.payee = t.spend.validPayee;
    if (purpose.trim().length < 3) f.purpose = t.spend.validPurpose;
    if (evidence.trim().length < 2) f.evidence_ref = t.spend.validEvidence;
    setErrors(f);
    setTop(null);
    if (Object.keys(f).length) return focusFirst(order, f);
    const sig = JSON.stringify([amount, payee, purpose, evidence]);
    if (key.current.sig !== sig) key.current = { sig, key: newKey() };
    setBusy(true);
    try {
      await api('POST', `/api/d/${d.drive.id}/spend`, {
        client_key: key.current.key,
        amount: Number(amount),
        payee,
        purpose,
        evidence_ref: evidence,
      });
      go(`/desk/${d.drive.id}?done=spend`);
    } catch (err) {
      if (err instanceof ApiError && err.field && order.includes(err.field)) {
        setErrors({ [err.field]: err.message });
        focusFirst(order, { [err.field]: err.message });
      } else setTop(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  if (d.me.role !== 'treasurer' || d.drive.status !== 'open')
    return <div class="notice notice-warn">{d.drive.status !== 'open' ? t.desk.closedBody : t.desk.commonDecline}</div>;

  return (
    <>
      <h1 tabIndex={-1}>{t.spend.title}</h1>
      <p class="muted">{d.drive.title}</p>
      <p>{t.spend.lead}</p>
      <p>
        <strong>{t.spend.balance(kes(d.money.balance))}</strong>
      </p>
      <form onSubmit={submit} noValidate>
        <Field id="amount" label={t.spend.amount} hint={t.spend.amountHint} error={errors.amount}>
          {(aria) => (
            <input
              {...aria}
              class="amount-input"
              type="text"
              inputMode="numeric"
              pattern="[0-9]*"
              autoComplete="off"
              enterKeyHint="next"
              value={amount}
              onInput={(e) => setAmount((e.target as HTMLInputElement).value)}
            />
          )}
        </Field>
        <Field id="payee" label={t.spend.payee} hint={t.spend.payeeHint} error={errors.payee}>
          {(aria) => (
            <input
              {...aria}
              type="text"
              maxLength={60}
              autoComplete="off"
              enterKeyHint="next"
              value={payee}
              onInput={(e) => setPayee((e.target as HTMLInputElement).value)}
            />
          )}
        </Field>
        <Field id="purpose" label={t.spend.purpose} hint={t.spend.purposeHint} error={errors.purpose}>
          {(aria) => (
            <input
              {...aria}
              type="text"
              maxLength={120}
              autoComplete="off"
              enterKeyHint="next"
              value={purpose}
              onInput={(e) => setPurpose((e.target as HTMLInputElement).value)}
            />
          )}
        </Field>
        <Field id="evidence_ref" label={t.spend.evidence} hint={t.spend.evidenceHint} error={errors.evidence_ref}>
          {(aria) => (
            <input
              {...aria}
              type="text"
              maxLength={60}
              autoComplete="off"
              enterKeyHint="done"
              value={evidence}
              onInput={(e) => setEvidence((e.target as HTMLInputElement).value)}
            />
          )}
        </Field>
        <ErrorNote error={top} />
        <button type="submit" class="btn btn-primary btn-block" disabled={busy}>
          {t.spend.submit}
        </button>
      </form>
    </>
  );
}

export function CloseNew(props: { id: string }) {
  const desk = useDesk(props.id);
  useTitle(t.close.title);
  return (
    <div class="page">
      <Loaded state={desk}>{(d) => <CloseForm d={d} />}</Loaded>
    </div>
  );
}

function CloseForm(props: { d: Desk }) {
  const { d } = props;
  const [disp, setDisp] = useState<'returned' | 'carried'>('returned');
  const [to, setTo] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [top, setTop] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: Event) {
    e.preventDefault();
    setTop(null);
    if (disp === 'carried' && to.trim().length < 3) {
      setError(t.close.validCarried);
      return focusFirst(['carried_to'], { carried_to: t.close.validCarried });
    }
    setError(null);
    setBusy(true);
    try {
      await api('POST', `/api/d/${d.drive.id}/closure`, {
        disposition: disp,
        carried_to: disp === 'carried' ? to : undefined,
      });
      go(`/desk/${d.drive.id}?done=close`);
    } catch (err) {
      setTop(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  if (d.me.role !== 'chair' || d.drive.status !== 'open')
    return <div class="notice notice-warn">{d.drive.status !== 'open' ? t.desk.closedBody : t.desk.commonDecline}</div>;

  return (
    <>
      <h1 tabIndex={-1}>{t.close.title}</h1>
      <p class="muted">{d.drive.title}</p>
      <p>{t.close.lead}</p>
      <p>
        <strong>{t.close.balance(kes(d.money.balance))}</strong>
      </p>
      <form onSubmit={submit} noValidate>
        <fieldset>
          <legend>{t.close.disposition}</legend>
          <label class="choice">
            <input type="radio" name="disp" checked={disp === 'returned'} onChange={() => setDisp('returned')} />
            <span>{t.close.returned}</span>
          </label>
          <label class="choice">
            <input type="radio" name="disp" checked={disp === 'carried'} onChange={() => setDisp('carried')} />
            <span>{t.close.carried}</span>
          </label>
        </fieldset>
        {disp === 'carried' && (
          <Field id="carried_to" label={t.close.carriedTo} hint={t.close.carriedHint} error={error}>
            {(aria) => (
              <input
                {...aria}
                type="text"
                maxLength={120}
                autoComplete="off"
                enterKeyHint="done"
                value={to}
                onInput={(e) => setTo((e.target as HTMLInputElement).value)}
              />
            )}
          </Field>
        )}
        <ErrorNote error={top} />
        <button type="submit" class="btn btn-primary btn-block" disabled={busy}>
          {t.close.submit}
        </button>
      </form>
    </>
  );
}
