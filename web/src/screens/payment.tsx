import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import {
  api,
  ApiError,
  type PaymentInfo,
  type PledgeInfo,
  type ReceiptInfo,
  type Stage,
  type VerifyInfo,
} from '../api';
import { kes, mmss, whenYear } from '../format';
import { go } from '../router';
import { t } from '../strings';
import { A, Confirm, ErrorNote, Field, Loaded, Money, errorText, useLoad, useNow, useTitle, useVisible } from '../ui';

const TERMINAL: Stage[] = ['paid', 'failed', 'cancelled', 'needs_review', 'after_close', 'recorded'];
const nextDelay = (unchanged: number): number => Math.min(1500 + unchanged * 500, 5000);

function stageTitle(stage: Stage): string {
  const s = t.status;
  return {
    requesting: s.requestingTitle,
    no_answer: s.noAnswerTitle,
    pending: s.pendingTitle,
    confirming: s.confirmingTitle,
    paid: s.paidTitle,
    failed: s.failedTitle,
    cancelled: s.cancelledTitle,
    timed_out: s.timedOutTitle,
    needs_review: s.needsReviewTitle,
    after_close: s.afterCloseTitle,
    recorded: s.recordedTitle,
  }[stage];
}

/** Follows one payment until the gateway has settled it. Polling pauses while the page is hidden. */
export function PaymentPage(props: { id: string }) {
  const first = useLoad(() => api<PaymentInfo>('GET', `/api/pub/contributions/${props.id}`), [props.id]);
  const [payment, setPayment] = useState<PaymentInfo | null>(null);
  const p = payment ?? first.data;
  useTitle(p ? stageTitle(p.stage) : t.states.loading);
  return (
    <div class="page">
      {p ? (
        <Status p={p} setPayment={setPayment} />
      ) : first.error ? (
        <Loaded state={first}>{() => null}</Loaded>
      ) : (
        <p class="muted" role="status">
          {t.states.loading}
        </p>
      )}
    </div>
  );
}

function Status(props: { p: PaymentInfo; setPayment: (p: PaymentInfo) => void }) {
  const { p } = props;
  const visible = useVisible();
  const settledAt = useRef<number | null>(null);
  const unchanged = useRef(0);
  const last = useRef(p.stage);
  const panel = useRef<HTMLElement>(null);
  const skew = useMemo(() => Date.parse(p.server_now) - Date.now(), [p.server_now]);
  const now = useNow(1000);
  const [pledge, setPledge] = useState<PledgeInfo | null>(null);

  useEffect(() => {
    if (p.stage === 'timed_out' && settledAt.current === null) settledAt.current = Date.now();
    // A prompt that timed out can still turn up as a late result: keep looking, gently, for five minutes.
    const slow = p.stage === 'timed_out' && Date.now() - (settledAt.current ?? Date.now()) < 5 * 60_000;
    if (TERMINAL.includes(p.stage) || (p.stage === 'timed_out' && !slow) || !visible) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const tick = (wait: number) => {
      timer = setTimeout(async () => {
        if (stopped) return;
        let next = nextDelay(unchanged.current);
        try {
          const fresh = await api<PaymentInfo>('GET', `/api/pub/contributions/${p.id}`, undefined, {
            background: true,
          });
          unchanged.current = fresh.stage === last.current ? unchanged.current + 1 : 0;
          last.current = fresh.stage;
          if (!stopped) props.setPayment(fresh);
          if (slow) next = 10_000;
        } catch (e) {
          next = e instanceof ApiError && e.retryAfter ? e.retryAfter * 1000 : 5000; // honour Retry-After
        }
        tick(next);
      }, wait);
    };
    tick(p.stage === 'requesting' || p.stage === 'no_answer' ? 1200 : nextDelay(unchanged.current));
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [p.id, p.stage, visible]);

  // When the situation changes the panel is brought into view and announced, and a paid screen updates every balance on it.
  useEffect(() => {
    panel.current?.scrollIntoView({ block: 'start' });
    panel.current?.querySelector('h1')?.focus();
    if (p.stage === 'paid' && p.pledge_id)
      api<PledgeInfo>('GET', `/api/pub/pledges/${p.pledge_id}`).then(setPledge, () => undefined);
  }, [p.stage]);

  async function retryNow() {
    try {
      props.setPayment(await api<PaymentInfo>('POST', `/api/pub/contributions/${p.id}/resend`, {}));
    } catch {
      // The next poll tries again.
    }
  }

  const remaining = p.expires_at ? (Date.parse(p.expires_at) - (now + skew)) / 1000 : null;
  const total = p.expires_at ? (Date.parse(p.expires_at) - Date.parse(p.created_at)) / 1000 : null;
  const amount = kes(p.amount);
  const drive = p.drive;
  const back = (
    <A href={`/d/${drive.id}`} class="btn btn-secondary">
      {t.status.backToDrive}
    </A>
  );
  const retry = (
    <div class="actions">
      {p.can_retry && (
        <A
          href={`/d/${drive.id}/pay${p.pledge_id ? `?pledge=${p.pledge_id}&amount=${p.list_amount}` : `?amount=${p.list_amount}`}`}
          class="btn btn-primary"
        >
          {t.status.retry}
        </A>
      )}
      {back}
    </div>
  );

  let tone: 'ok' | 'bad' | 'warn' | 'wait' = 'wait';
  let spin = false;
  let body: preact.ComponentChildren = null;
  switch (p.stage) {
    case 'requesting':
      spin = true;
      body = <p>{t.status.requestingBody}</p>;
      break;
    case 'no_answer':
      spin = true;
      body = (
        <>
          <p>{t.status.noAnswerBody}</p>
          <button type="button" class="btn btn-secondary" onClick={retryNow}>
            {t.status.noAnswerRetry}
          </button>
        </>
      );
      break;
    case 'pending':
      body = (
        <>
          <p>{t.status.pendingBody(amount)}</p>
          {p.test_charge && <p class="small">{t.pay.sandboxStandIn(kes(p.list_amount))}</p>}
          {remaining !== null && remaining > 0 ? (
            <>
              <p class="countdown" aria-hidden="true">
                {mmss(remaining)}
              </p>
              <div class="timer" aria-hidden="true">
                <span style={{ width: `${total ? Math.max(0, Math.min(100, (remaining / total) * 100)) : 0}%` }} />
              </div>
              <p class="small muted">{t.status.pendingCountdown(mmss(remaining))}</p>
            </>
          ) : (
            <p>{t.status.pendingSettling}</p>
          )}
          <p class="small muted">{t.status.pendingWrong}</p>
        </>
      );
      break;
    case 'confirming':
      spin = true;
      body = <p>{t.status.confirmingBody}</p>;
      break;
    case 'paid':
      tone = 'ok';
      body = (
        <>
          <p>{t.status.paidBody(amount, drive.title)}</p>
          {pledge && <p>{pledge.remaining > 0 ? t.status.pledgeLeft(kes(pledge.remaining)) : t.status.pledgeDone}</p>}
          {p.test_charge && <p class="small">{t.pay.sandboxStandIn(kes(p.list_amount))}</p>}
          {p.receipt_id && (
            <div class="actions">
              <A href={`/r/${p.receipt_id}`} class="btn btn-primary">
                {t.status.openReceipt}
              </A>
              {back}
            </div>
          )}
        </>
      );
      break;
    case 'failed':
      tone = 'bad';
      body = (
        <>
          <p>{t.status.failedBody}</p>
          {p.result_desc && (
            <p class="small muted">{t.status.failedWhy(p.result_desc.replace(/\s*\(illustrative\)\s*$/i, ''))}</p>
          )}
          {retry}
        </>
      );
      break;
    case 'cancelled':
      tone = 'bad';
      body = (
        <>
          <p>{t.status.cancelledBody}</p>
          {retry}
        </>
      );
      break;
    case 'timed_out':
      tone = 'warn';
      body = (
        <>
          <p>{t.status.timedOutBody}</p>
          {retry}
        </>
      );
      break;
    case 'needs_review':
      tone = 'warn';
      body = (
        <>
          <p>{p.reason === 'gateway_unreachable' ? t.status.needsReviewUnreachable : t.status.needsReviewBody}</p>
          {back}
        </>
      );
      break;
    case 'recorded':
      tone = 'warn';
      body = <p>{t.status.recordedBody}</p>;
      break;
    case 'after_close':
      tone = 'warn';
      body = (
        <>
          <p>{t.status.afterCloseBody}</p>
          {back}
        </>
      );
      break;
  }

  return (
    <>
      <p class="muted">{drive.title}</p>
      <section ref={panel} class={`panel${tone === 'wait' ? '' : ` panel-${tone}`}`} aria-live="polite">
        <h1 tabIndex={-1}>
          {spin && <span class="spinner" aria-hidden="true" />}
          {stageTitle(p.stage)}
        </h1>
        {body}
      </section>
    </>
  );
}

/* -------------------------------------------------------------- receipt */

export function ReceiptPage(props: { id: string }) {
  const state = useLoad(() => api<ReceiptInfo>('GET', `/api/pub/receipts/${props.id}`), [props.id]);
  useTitle(t.receipt.title);
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function erase() {
    setBusy(true);
    try {
      const r = await api<{ forgotten: boolean }>('POST', `/api/pub/receipts/${props.id}/forget`, {});
      setMsg(r.forgotten ? t.receipt.erased : t.receipt.nothingToErase);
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
        {(r) => (
          <>
            <h1 tabIndex={-1}>{t.receipt.title}</h1>
            <p>{t.receipt.lead}</p>
            <dl class="dl">
              <dt>{t.receipt.drive}</dt>
              <dd>{r.drive_title}</dd>
              <dt>{t.receipt.amount}</dt>
              <dd>
                <Money value={r.amount} size="lg" />
              </dd>
              <dt>{t.receipt.when}</dt>
              <dd>{whenYear(r.paid_at)}</dd>
              <dt>{t.receipt.mpesa}</dt>
              <dd class="mono">{r.mpesa_receipt}</dd>
              <dt>{t.receipt.code}</dt>
              <dd class="mono">{r.code}</dd>
              <dt>{t.receipt.number}</dt>
              <dd class="mono">{r.phone_masked ?? t.receipt.none}</dd>
              <dt>{t.receipt.shownName}</dt>
              <dd>{r.name_shown ?? t.receipt.none}</dd>
            </dl>
            <p class="small muted">{t.receipt.codeHint}</p>
            {msg && (
              <div class="notice notice-ok" role="status">
                {msg}
              </div>
            )}
            <ErrorNote error={error} />
            <div class="actions no-print">
              <button type="button" class="btn btn-secondary" onClick={() => window.print()}>
                {t.receipt.print}
              </button>
              <A href={`/d/${r.drive_id}`} class="btn btn-quiet">
                {t.status.backToDrive}
              </A>
            </div>
            <p class="no-print">
              <button type="button" class="btn btn-quiet" onClick={() => setConfirm(true)}>
                {t.receipt.erase}
              </button>
            </p>
            <Confirm
              open={confirm}
              title={t.receipt.eraseTitle}
              yes={t.receipt.eraseConfirm}
              no={t.common.cancel}
              danger
              busy={busy}
              onYes={erase}
              onNo={() => setConfirm(false)}
            >
              <p>{t.receipt.eraseBody}</p>
            </Confirm>
          </>
        )}
      </Loaded>
    </div>
  );
}

/* --------------------------------------------------------------- verify */

export function VerifyPage(props: { code: string | null }) {
  useTitle(t.verify.title);
  const [code, setCode] = useState(props.code ?? '');
  const [result, setResult] = useState<VerifyInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function check(value: string) {
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      setResult(await api<VerifyInfo>('GET', `/api/pub/verify/${encodeURIComponent(value.trim())}`));
    } catch (e) {
      setError(e instanceof ApiError && e.status === 404 ? t.verify.notFound : errorText(e));
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    if (props.code) void check(props.code);
  }, []);

  return (
    <div class="page">
      <h1 tabIndex={-1}>{t.verify.title}</h1>
      <p>{t.verify.lead}</p>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (code.trim()) {
            go(`/verify/${encodeURIComponent(code.trim())}`, true);
            void check(code);
          }
        }}
        noValidate
      >
        <Field id="code" label={t.verify.code} hint={t.verify.codeHint} error={error}>
          {(aria) => (
            <input
              {...aria}
              type="text"
              autoComplete="off"
              autoCapitalize="characters"
              spellcheck={false}
              enterKeyHint="search"
              maxLength={20}
              value={code}
              onInput={(e) => setCode((e.target as HTMLInputElement).value)}
            />
          )}
        </Field>
        <button type="submit" class="btn btn-primary btn-block" disabled={busy || !code.trim()}>
          {t.verify.submit}
        </button>
      </form>
      {result && (
        <section class="panel panel-ok" aria-live="polite">
          <h2>{t.verify.genuine}</h2>
          <dl class="dl">
            <dt>{t.receipt.drive}</dt>
            <dd>{result.drive_title}</dd>
            <dt>{t.receipt.amount}</dt>
            <dd>
              <Money value={result.amount} />
            </dd>
            <dt>{t.receipt.when}</dt>
            <dd>{whenYear(result.paid_at)}</dd>
            <dt>{t.receipt.mpesa}</dt>
            <dd class="mono">{result.mpesa_receipt}</dd>
          </dl>
        </section>
      )}
    </div>
  );
}
