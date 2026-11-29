import { useRef, useState } from 'preact/hooks';
import { checkWholeKes } from '../../../shared/money';
import { checkPhoneInput } from '../../../shared/phone';
import { api, ApiError, newKey, type AppInfo, type ListedDrive, type PledgeInfo, type PublicDrive } from '../api';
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
  Meter,
  Money,
  StatusMark,
  Tag,
  errorText,
  focusFirst,
  useLoad,
  useTitle,
} from '../ui';

/* ---------------------------------------------------------------- home */

export function Home(props: { signedIn: boolean }) {
  useTitle(t.home.title);
  const list = useLoad(() => api<ListedDrive[]>('GET', '/api/pub/drives'), []);
  return (
    <div class="page">
      <h1 tabIndex={-1} class="big-title">
        {t.home.title}
      </h1>
      <p class="lead">{t.home.lead}</p>
      <p>{t.home.notBank}</p>

      <h2>{t.home.drivesTitle}</h2>
      <Loaded state={list}>
        {(drives) =>
          drives.length === 0 ? (
            <p class="muted">{t.home.drivesEmpty}</p>
          ) : (
            <ul class="drive-list">
              {drives.map((d) => (
                <li key={d.id}>
                  <A href={`/d/${d.id}`} class="title">
                    {d.title}
                  </A>{' '}
                  {d.status === 'closed' && <Tag>{t.home.closedTag}</Tag>} {d.held && <Tag>{t.home.heldTag}</Tag>}
                  <Meter
                    raised={d.raised}
                    outstanding={0}
                    target={d.target}
                    label={`${kes(d.raised)} ${t.home.ofTarget(kes(d.target))}`}
                  />
                  <p class="small muted">
                    <strong class="nowrap">{kes(d.raised)}</strong> {t.home.ofTarget(kes(d.target))}
                    {d.status === 'open' && <> · {t.home.daysLeft(d.days_left)}</>}
                  </p>
                </li>
              ))}
            </ul>
          )
        }
      </Loaded>

      <h2>{t.home.committeeTitle}</h2>
      <p>{t.home.committeeBody}</p>
      <p>
        <A href={props.signedIn ? '/desk' : '/sign-in'} class="btn btn-secondary">
          {props.signedIn ? t.nav.committee : t.nav.signIn}
        </A>
      </p>
    </div>
  );
}

/* ----------------------------------------------------------- drive page */

export function DrivePage(props: { id: string; app: AppInfo }) {
  const state = useLoad(() => api<PublicDrive>('GET', `/api/pub/drives/${props.id}`), [props.id]);
  useTitle(state.data?.title ?? t.app.name);
  return (
    <div class="page">
      <Loaded state={state}>{(d) => <DriveBody d={d} app={props.app} />}</Loaded>
    </div>
  );
}

function DriveBody(props: { d: PublicDrive; app: AppInfo }) {
  const { d } = props;
  const payNote =
    d.payout.kind === 'till' ? t.drive.moneyGoesTill(d.payout.label) : t.drive.moneyGoesNumber(d.payout.label);
  return (
    <>
      <p class="muted small">{t.occasions[d.occasion as keyof typeof t.occasions] ?? t.occasions.other}</p>
      <h1 tabIndex={-1}>{d.title}</h1>

      <div class="figure">
        <Money value={d.raised} size="xl" />
        <span class="of">{t.drive.receivedOfTarget(kes(d.target))}</span>
      </div>
      <Meter
        raised={d.raised}
        outstanding={d.outstanding}
        target={d.target}
        label={t.drive.barLabel(kes(d.raised), kes(d.outstanding))}
      />
      <ul class="legend" aria-hidden="true">
        <li>
          <span class="swatch" /> {t.common.received}
        </li>
        <li>
          <span class="swatch swatch-promised" /> {t.common.promised}
        </li>
      </ul>
      <p>
        {d.pledge_count > 0 ? `${t.drive.promisedLine(kes(d.outstanding), d.pledge_count)} ` : ''}
        <strong>{d.status === 'open' ? t.home.daysLeft(d.days_left) : t.home.closedTag}</strong> ·{' '}
        {t.drive.deadline(dayLabel(d.deadline))}
      </p>

      {d.status === 'closed' && <div class="notice notice-ok">{t.drive.closedNote}</div>}
      {d.held && (
        <div class="notice notice-bad" role="alert">
          {t.drive.heldNote}
        </div>
      )}
      {d.accepts.reason === 'deadline_passed' && <div class="notice">{t.drive.deadlinePassedNote}</div>}
      {d.after_close_payments > 0 && <div class="notice">{t.drive.afterCloseNote(d.after_close_payments)}</div>}

      <div class="actions">
        {d.accepts.payments && (
          <A href={`/d/${d.id}/pay`} class="btn btn-primary">
            {t.drive.pay}
          </A>
        )}
        {d.accepts.pledges && (
          <A href={`/d/${d.id}/pledge`} class="btn btn-secondary">
            {t.drive.pledge}
          </A>
        )}
        <A href={`/d/${d.id}/ledger`} class="btn btn-quiet">
          {t.drive.ledgerLink}
        </A>
      </div>

      <div class="notice notice-warn" role="note">
        <p>
          <strong>{t.drive.unverified}.</strong> {t.drive.unverifiedBody}
        </p>
        {props.app.demo && <p>{t.drive.demoBody}</p>}
      </div>

      <h2>{t.drive.purposeHeading}</h2>
      <p>{d.purpose}</p>
      <p class="muted">{payNote}</p>

      <h2>{t.drive.recentHeading}</h2>
      {d.recent.length === 0 ? (
        <p class="muted">{t.drive.recentEmpty}</p>
      ) : (
        <ul class="ledger-list">
          {d.recent.map((r, i) => (
            <li key={i}>
              <span class="what">
                {r.who}
                <span class="when">
                  {t.drive.recentVia[r.via]} · {when(r.at)}
                </span>
              </span>
              <span class="amt">{kes(r.amount)}</span>
            </li>
          ))}
        </ul>
      )}
      {d.spent > 0 && <p class="muted">{t.drive.spentLine(kes(d.spent), kes(d.balance))}</p>}

      <h2>{t.drive.committeeHeading}</h2>
      <dl class="dl">
        {d.committee.map((c) => (
          <>
            <dt key={`${c.role}-t`}>{t.roles[c.role]}</dt>
            <dd key={`${c.role}-d`}>{c.name}</dd>
          </>
        ))}
      </dl>
      <p class="small muted">{t.drive.committeeNote}</p>
      <p class="small">
        <A href={`/d/${d.id}/report`}>{t.drive.report}</A>
      </p>
    </>
  );
}

/* --------------------------------------------------------------- pledge */

export function PledgeForm(props: { id: string }) {
  const drive = useLoad(() => api<PublicDrive>('GET', `/api/pub/drives/${props.id}`), [props.id]);
  useTitle(t.pledge.title);
  return (
    <div class="page">
      <Loaded state={drive}>{(d) => <PledgeFormBody d={d} />}</Loaded>
    </div>
  );
}

function PledgeFormBody(props: { d: PublicDrive }) {
  const { d } = props;
  const today = todayNairobi();
  const [amount, setAmount] = useState('');
  const [date, setDate] = useState('');
  const [name, setName] = useState('');
  const [show, setShow] = useState(false);
  const [phone, setPhone] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [topError, setTopError] = useState<string | null>(null);
  const key = useRef({ sig: '', key: newKey() });
  const order = ['amount', 'promise_date', 'name', 'phone'];

  if (!d.accepts.pledges) {
    return (
      <>
        <h1 tabIndex={-1}>{t.pledge.title}</h1>
        <div class="notice notice-warn">
          {d.status === 'closed' ? t.drive.closedNote : d.held ? t.drive.heldNote : t.drive.deadlinePassedNote}
        </div>
        <A href={`/d/${d.id}`} class="btn btn-secondary">
          {t.status.backToDrive}
        </A>
      </>
    );
  }

  async function submit(ev: Event) {
    ev.preventDefault();
    const e: Record<string, string> = {};
    if (!checkWholeKes(amount, 1, 1_000_000).ok) e.amount = t.pledge.amountHint;
    if (!date || date < today || date > d.deadline) e.promise_date = t.pledge.promiseHint;
    if (show && !name.trim()) e.name = t.pledge.validName;
    if (checkPhoneInput(phone.replace(/[\s-]/g, '')).state !== 'valid') e.phone = t.pay.validPhone;
    setErrors(e);
    setTopError(null);
    if (Object.keys(e).length) return focusFirst(order, e);
    const sig = JSON.stringify([amount, date, name, show, phone]);
    if (key.current.sig !== sig) key.current = { sig, key: newKey() };
    setBusy(true);
    try {
      const p = await api<PledgeInfo>('POST', `/api/pub/drives/${d.id}/pledges`, {
        client_key: key.current.key,
        amount: Number(amount),
        promise_date: date,
        name: name.trim() || undefined,
        show_name: show,
        phone,
      });
      go(`/p/${p.id}?new=1`);
    } catch (err) {
      if (err instanceof ApiError && err.field) {
        setErrors({ [err.field]: err.message });
        focusFirst(order, { [err.field]: err.message });
      } else setTopError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <h1 tabIndex={-1}>{t.pledge.title}</h1>
      <p class="muted">{d.title}</p>
      <p>{t.pledge.lead}</p>
      <form onSubmit={submit} noValidate>
        <Field id="amount" label={t.pledge.amount} hint={t.pledge.amountHint} error={errors.amount}>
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
        <Field
          id="promise_date"
          label={t.pledge.promiseDate}
          hint={`${t.pledge.promiseHint} (${dayShortLabel(d.deadline)})`}
          error={errors.promise_date}
        >
          {(aria) => (
            <input
              {...aria}
              type="date"
              min={today}
              max={d.deadline}
              value={date}
              onInput={(e) => setDate((e.target as HTMLInputElement).value)}
            />
          )}
        </Field>
        <Field id="name" label={t.pledge.name} hint={t.pledge.nameHint} error={errors.name} optional>
          {(aria) => (
            <input
              {...aria}
              type="text"
              autoComplete="name"
              enterKeyHint="next"
              maxLength={40}
              value={name}
              onInput={(e) => setName((e.target as HTMLInputElement).value)}
            />
          )}
        </Field>
        <label class="choice">
          <input type="checkbox" checked={show} onChange={(e) => setShow((e.target as HTMLInputElement).checked)} />
          <span>
            {t.pledge.showName}
            <span class="sub">{t.pledge.anonymousNote}</span>
          </span>
        </label>
        <Field id="phone" label={t.pledge.phone} hint={t.pledge.phoneHint} error={errors.phone}>
          {(aria) => (
            <input
              {...aria}
              type="tel"
              inputMode="tel"
              autoComplete="tel-national"
              enterKeyHint="done"
              value={phone}
              onInput={(e) => setPhone((e.target as HTMLInputElement).value)}
            />
          )}
        </Field>
        <ErrorNote error={topError} />
        <button type="submit" class="btn btn-primary btn-block" disabled={busy}>
          {busy ? t.pledge.sending : t.pledge.submit}
        </button>
      </form>
    </>
  );
}

/* ---------------------------------------------------------- pledge page */

export function PledgePage(props: { id: string; isNew: boolean }) {
  const state = useLoad(() => api<PledgeInfo>('GET', `/api/pub/pledges/${props.id}`), [props.id]);
  useTitle(t.pledge.summary);
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const link = `${location.origin}/p/${props.id}`;

  async function withdraw() {
    setBusy(true);
    try {
      const r = await api<{ withdrawn: boolean }>('POST', `/api/pub/pledges/${props.id}/withdraw`, {});
      setDone(r.withdrawn ? t.pledge.withdrawnDone : t.pledge.erasedClosed);
      state.reload();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setConfirm(false);
      setBusy(false);
    }
  }

  return (
    <div class="page">
      <Loaded state={state}>
        {(p) => (
          <>
            <h1 tabIndex={-1}>{props.isNew ? t.pledge.madeTitle : t.pledge.summary}</h1>
            <p class="muted">{p.drive.title}</p>
            {props.isNew && p.status === 'active' && (
              <p>{t.pledge.madeBody(kes(p.amount), dayLabel(p.promise_date))}</p>
            )}
            {done && (
              <div class="notice notice-ok" role="status">
                {done}
              </div>
            )}
            <ErrorNote error={error} />
            <dl class="dl">
              <dt>{t.pledge.promised}</dt>
              <dd>
                <Money value={p.amount} />
              </dd>
              <dt>{t.pledge.paid}</dt>
              <dd>
                <Money value={p.paid} />
              </dd>
              <dt>{t.pledge.left}</dt>
              <dd>
                <Money value={p.remaining} />
              </dd>
              {p.gift > 0 && (
                <>
                  <dt>{t.pledge.gift}</dt>
                  <dd>
                    <Money value={p.gift} />
                  </dd>
                </>
              )}
              <dt>{t.pledge.by}</dt>
              <dd>{dayLabel(p.promise_date)}</dd>
            </dl>
            <p>
              <StatusMark
                kind={
                  p.state === 'fulfilled'
                    ? 'ok'
                    : p.state === 'withdrawn'
                      ? 'off'
                      : p.timing === 'overdue'
                        ? 'warn'
                        : 'wait'
                }
              >
                {t.pledge.states[p.state]}
                {p.timing === 'overdue' || p.timing === 'due_today' ? `. ${t.pledge.timing[p.timing]}` : ''}
              </StatusMark>
            </p>

            {p.status === 'active' && p.remaining > 0 && p.drive.accepts_payments && (
              <div class="actions">
                <A href={`/d/${p.drive.id}/pay?pledge=${p.id}&amount=${p.remaining}`} class="btn btn-primary">
                  {t.pledge.payRest(kes(p.remaining))}
                </A>
                <A href={`/d/${p.drive.id}/pay?pledge=${p.id}`} class="btn btn-secondary">
                  {t.pledge.payOther}
                </A>
              </div>
            )}

            {p.payments.length > 0 && (
              <>
                <h2>{t.pledge.paymentsHeading}</h2>
                <ul class="ledger-list">
                  {p.payments.map((x, i) => (
                    <li key={i}>
                      <span class="what">{when(x.at)}</span>
                      <span class="amt">{kes(x.amount)}</span>
                    </li>
                  ))}
                </ul>
              </>
            )}

            {props.isNew && (
              <>
                <h2>{t.pledge.yourLink}</h2>
                <p>{t.pledge.savePrompt}</p>
                <span class="pledge-link">{link}</span>
                <CopyButton text={link} label={t.common.copy} done={t.common.copied} failed={t.common.copyFailed} />
              </>
            )}

            <p class="no-print">
              <A href={`/d/${p.drive.id}`}>{t.status.backToDrive}</A>
            </p>
            {p.status === 'active' && (
              <p class="no-print">
                <button type="button" class="btn btn-quiet" onClick={() => setConfirm(true)}>
                  {p.drive.status === 'closed' ? t.pledge.eraseClosed : t.pledge.withdraw}
                </button>
              </p>
            )}
            <Confirm
              open={confirm}
              title={t.pledge.withdrawTitle}
              yes={t.pledge.withdrawConfirm}
              no={t.common.cancel}
              danger
              busy={busy}
              onYes={withdraw}
              onNo={() => setConfirm(false)}
            >
              <p>{t.pledge.withdrawBody}</p>
            </Confirm>
          </>
        )}
      </Loaded>
    </div>
  );
}

/* ------------------------------------------------------------------ pay */

const scenarioOrder = [
  'success',
  'wrong_pin',
  'insufficient_funds',
  'cancelled_by_user',
  'timeout_no_callback',
  'duplicate_callback',
  'late_success',
  'callback_then_query_disagree',
  'success_slow_confirm',
  'push_failed',
  'push_unknown',
];

export function PayForm(props: { id: string; pledgeId: string | null; amount: string | null; app: AppInfo }) {
  const drive = useLoad(() => api<PublicDrive>('GET', `/api/pub/drives/${props.id}`), [props.id]);
  const pledge = useLoad(
    () => (props.pledgeId ? api<PledgeInfo>('GET', `/api/pub/pledges/${props.pledgeId}`) : Promise.resolve(null)),
    [props.pledgeId],
  );
  useTitle(t.pay.title);
  return (
    <div class="page">
      <Loaded state={drive}>
        {(d) =>
          props.pledgeId && !pledge.data && !pledge.error ? (
            <p class="muted" role="status">
              {t.states.loading}
            </p>
          ) : (
            <PayFormBody d={d} app={props.app} pledge={pledge.data} initialAmount={props.amount} />
          )
        }
      </Loaded>
    </div>
  );
}

function PayFormBody(props: { d: PublicDrive; app: AppInfo; pledge: PledgeInfo | null; initialAmount: string | null }) {
  const { d, app } = props;
  const sandbox = app.gateway_kind === 'sandbox';
  const [amount, setAmount] = useState(
    props.initialAmount && /^\d+$/.test(props.initialAmount) ? props.initialAmount : '',
  );
  // In the sandbox nothing is carried over and the browser may not fill the number in: the person types their own, every time.
  const [phone, setPhone] = useState('');
  const [name, setName] = useState('');
  const [show, setShow] = useState(false);
  const [scenario, setScenario] = useState('success');
  const [ack, setAck] = useState(false);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [topError, setTopError] = useState<string | null>(null);
  const key = useRef({ sig: '', key: newKey() });
  const pledge =
    props.pledge && props.pledge.status === 'active' && props.pledge.drive.id === d.id ? props.pledge : null;
  const order = ['amount', 'phone', 'name', 'sandbox_ack'];

  if (!d.accepts.payments) {
    return (
      <>
        <h1 tabIndex={-1}>{t.pay.closedTitle}</h1>
        <div class="notice notice-warn">{d.status === 'closed' ? t.drive.closedNote : t.drive.heldNote}</div>
        <A href={`/d/${d.id}`} class="btn btn-secondary">
          {t.status.backToDrive}
        </A>
      </>
    );
  }

  const phoneState = checkPhoneInput(phone.replace(/[\s-]/g, ''));
  async function submit(ev: Event) {
    ev.preventDefault();
    const e: Record<string, string> = {};
    if (!checkWholeKes(amount, 1, app.max_payment_kes).ok) e.amount = t.pay.validAmount;
    if (phoneState.state !== 'valid') e.phone = t.pay.validPhone;
    if (show && !name.trim()) e.name = t.pledge.validName;
    if (sandbox && !ack) e.sandbox_ack = t.pay.sandboxAckNeeded;
    setErrors(e);
    setTopError(null);
    if (Object.keys(e).length) return focusFirst(order, e);
    const sig = JSON.stringify([amount, phone, name, show, scenario, pledge?.id]);
    if (key.current.sig !== sig) key.current = { sig, key: newKey() };
    setBusy(true);
    try {
      const body: Record<string, unknown> = {
        checkout_key: key.current.key,
        phone,
        amount: Number(amount),
        pledge_id: pledge?.id,
        name: name.trim() || undefined,
        show_name: show,
      };
      if (sandbox) body.sandbox_ack = ack;
      else if (app.scenarios.length) body.scenario = scenario;
      const p = await api<{ id: string }>('POST', `/api/pub/drives/${d.id}/pay`, body);
      go(`/c/${p.id}`);
    } catch (err) {
      if (err instanceof ApiError && err.field && order.includes(err.field)) {
        setErrors({ [err.field]: err.message });
        focusFirst(order, { [err.field]: err.message });
      } else setTopError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  const typed = checkWholeKes(amount, 1, app.max_payment_kes);
  const label = sandbox ? kes(app.sandbox_charge_kes ?? 1) : typed.ok ? kes(typed.amount) : '';

  return (
    <>
      <h1 tabIndex={-1}>{t.pay.title}</h1>
      <p class="muted">{d.title}</p>
      <p>{t.pay.lead}</p>
      {pledge && (
        <div class="notice" role="note">
          {t.pay.toPledge(kes(pledge.remaining))} {t.pay.giftNote}
        </div>
      )}
      {sandbox && (
        <div class="notice notice-warn">
          <h2>{t.pay.sandboxTitle}</h2>
          <p>{t.pay.sandboxBody}</p>
          {typed.ok && <p>{t.pay.sandboxStandIn(kes(typed.amount))}</p>}
        </div>
      )}
      <form onSubmit={submit} noValidate>
        <Field id="amount" label={t.pay.amount} hint={t.pay.amountHint(kes(app.max_payment_kes))} error={errors.amount}>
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
        <Field
          id="phone"
          label={t.pay.phone}
          hint={phoneState.state === 'partial' ? t.pay.phoneTyping : t.pay.phoneHint}
          error={errors.phone}
        >
          {(aria) => (
            <input
              {...aria}
              type="tel"
              inputMode="tel"
              autoComplete={sandbox ? 'off' : 'tel-national'}
              enterKeyHint="next"
              value={phone}
              onInput={(e) => setPhone((e.target as HTMLInputElement).value)}
            />
          )}
        </Field>
        <details class="more">
          <summary>
            {t.pay.name} ({t.common.optional})
          </summary>
          <Field id="name" label={t.pay.name} hint={t.pay.nameHint} error={errors.name} optional>
            {(aria) => (
              <input
                {...aria}
                type="text"
                autoComplete="name"
                enterKeyHint="done"
                maxLength={40}
                value={name}
                onInput={(e) => setName((e.target as HTMLInputElement).value)}
              />
            )}
          </Field>
          <label class="choice">
            <input type="checkbox" checked={show} onChange={(e) => setShow((e.target as HTMLInputElement).checked)} />
            <span>
              {t.pay.showName}
              <span class="sub">{t.pledge.anonymousNote}</span>
            </span>
          </label>
        </details>
        {!sandbox && app.scenarios.length > 0 && (
          <Field id="scenario" label={t.pay.scenario} hint={t.pay.scenarioHint}>
            {(aria) => (
              <select {...aria} value={scenario} onChange={(e) => setScenario((e.target as HTMLSelectElement).value)}>
                {scenarioOrder
                  .filter((s) => app.scenarios.includes(s))
                  .map((s) => (
                    <option key={s} value={s}>
                      {t.pay.scenarios[s] ?? s}
                    </option>
                  ))}
              </select>
            )}
          </Field>
        )}
        {sandbox && (
          <div class="ack">
            <label class="choice">
              <input
                id="sandbox_ack"
                type="checkbox"
                checked={ack}
                aria-invalid={Boolean(errors.sandbox_ack)}
                aria-describedby={errors.sandbox_ack ? 'sandbox_ack-err' : undefined}
                onChange={(e) => setAck((e.target as HTMLInputElement).checked)}
              />
              <span>{t.pay.sandboxAck}</span>
            </label>
            {errors.sandbox_ack && (
              <p class="error" id="sandbox_ack-err" role="alert">
                {errors.sandbox_ack}
              </p>
            )}
          </div>
        )}
        <ErrorNote error={topError} />
        <button type="submit" class="btn btn-primary btn-block" disabled={busy}>
          {busy ? t.pay.sending : label ? t.pay.submit(label) : t.pay.submit('').trim()}
        </button>
      </form>
    </>
  );
}
