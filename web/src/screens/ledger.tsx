import { useState } from 'preact/hooks';
import { api, ApiError, type LedgerEntry, type LedgerInfo, type PublicDrive } from '../api';
import { kes, when, whenYear } from '../format';
import { t } from '../strings';
import { A, ErrorNote, Field, Loaded, Money, StatusMark, errorText, useLoad, useTitle } from '../ui';

const typeLabel = (type: string): string =>
  type === 'M-Pesa in'
    ? t.ledger.mpesaIn
    : type === 'Cash in'
      ? t.ledger.cashIn
      : type === 'Spent'
        ? t.ledger.spentType
        : t.ledger.closing;

/** Entries beyond this many are grouped under "Earlier entries", collapsed, so a long ledger does not bury the latest. */
const RECENT = 12;

export function LedgerPage(props: { id: string }) {
  const state = useLoad(() => api<LedgerInfo>('GET', `/api/pub/drives/${props.id}/ledger`), [props.id]);
  useTitle(state.data ? `${t.ledger.title}: ${state.data.drive.title}` : t.ledger.title);
  return (
    <div class="page page-wide">
      <Loaded state={state}>{(l) => <LedgerBody l={l} />}</Loaded>
    </div>
  );
}

function EntriesTable(props: { entries: LedgerEntry[] }) {
  return (
    <div class="table-wrap" role="region" aria-label={t.ledger.caption} tabIndex={0}>
      <table class="stack">
        <caption class="sr-only">{t.ledger.caption}</caption>
        <thead>
          <tr>
            <th scope="col">{t.ledger.colNo}</th>
            <th scope="col">{t.ledger.colDate}</th>
            <th scope="col">{t.ledger.colWhat}</th>
            <th scope="col">{t.ledger.colFromTo}</th>
            <th scope="col" class="num">
              {t.ledger.colAmount}
            </th>
            <th scope="col" class="num">
              {t.ledger.colBalance}
            </th>
          </tr>
        </thead>
        <tbody>
          {props.entries.map((e) => (
            <tr key={e.n}>
              <th scope="row" data-label={t.ledger.colNo}>
                <span>{e.n}</span>
              </th>
              <td data-label={t.ledger.colDate}>
                <span>{when(e.at)}</span>
              </td>
              <td data-label={t.ledger.colWhat}>
                <span>
                  {typeLabel(e.type)}
                  {e.note && <span class="muted small"> · {e.note}</span>}
                </span>
              </td>
              <td data-label={t.ledger.colFromTo}>
                <span>
                  {e.from} → {e.to}
                </span>
              </td>
              <td class="num" data-label={t.ledger.colAmount}>
                {e.type === 'M-Pesa in' || e.type === 'Cash in' ? '+' : '−'}
                {kes(e.amount)}
              </td>
              <td class="num" data-label={t.ledger.colBalance}>
                {kes(e.balance_after)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function LedgerBody(props: { l: LedgerInfo }) {
  const { l } = props;
  const tt = l.totals;
  const r = l.report;
  const earlier = l.entries.length > RECENT ? l.entries.slice(0, l.entries.length - RECENT) : [];
  const recent = l.entries.slice(earlier.length);
  return (
    <>
      <p class="muted small">{l.drive.title}</p>
      <h1 tabIndex={-1}>{t.ledger.title}</h1>
      <p>{t.ledger.lead}</p>
      <p>
        <StatusMark kind={l.reconciles ? 'ok' : 'bad'}>
          {l.reconciles ? t.ledger.reconciles : t.ledger.notReconciled}
        </StatusMark>
      </p>

      <dl class="tally">
        <div>
          <dt>{t.common.raised}</dt>
          <dd>{kes(tt.raised)}</dd>
        </div>
        <div>
          <dt>{t.common.spent}</dt>
          <dd>{kes(tt.spent)}</dd>
        </div>
        <div>
          <dt>{t.common.balance}</dt>
          <dd>{kes(tt.balance)}</dd>
        </div>
        <div>
          <dt>{t.ledger.pledgesOutstanding}</dt>
          <dd>{kes(tt.pledges_outstanding)}</dd>
        </div>
      </dl>
      <p class="small muted">
        {t.ledger.mpesa} <span class="nowrap">{kes(tt.mpesa)}</span> · {t.ledger.cash}{' '}
        <span class="nowrap">{kes(tt.cash)}</span>
        {l.drive.status === 'closed' && l.drive.closed_at && <> · {t.ledger.closedOn(whenYear(l.drive.closed_at))}</>}
      </p>

      <h2>{t.ledger.entriesHeading}</h2>
      {l.entries.length === 0 ? (
        <p class="muted">{t.ledger.empty}</p>
      ) : (
        <>
          {earlier.length > 0 && (
            <details class="fold">
              <summary>{t.ledger.earlier(earlier.length)}</summary>
              <EntriesTable entries={earlier} />
            </details>
          )}
          <EntriesTable entries={recent} />
        </>
      )}

      {r && (
        <section class="section" aria-labelledby="report-h">
          <h2 id="report-h">{t.ledger.reportHeading}</h2>
          <dl class="dl">
            <dt>{t.ledger.reportTarget}</dt>
            <dd>
              <Money value={r.target} />
            </dd>
            <dt>{t.ledger.reportRaised}</dt>
            <dd>
              <Money value={r.raised} />
            </dd>
            <dt>{t.ledger.reportSpent}</dt>
            <dd>
              <Money value={r.spent} />
            </dd>
            <dt>{t.ledger.reportDisposed}</dt>
            <dd>
              <Money value={r.balance_disposed} /> ·{' '}
              {r.disposition === 'carried' ? t.ledger.reportCarried(r.carried_to ?? '') : t.ledger.reportReturned}
            </dd>
            <dt>{t.ledger.reportPledged}</dt>
            <dd>
              <Money value={r.pledged} />
            </dd>
            <dt>{t.ledger.reportGifts}</dt>
            <dd>
              <Money value={r.gifts_beyond_pledges} />
            </dd>
          </dl>
          <p>{t.ledger.reportUnfulfilled(r.pledges_unfulfilled, kes(r.pledges_unfulfilled_amount))}</p>
          {r.received_after_close.count > 0 && (
            <p>{t.ledger.reportAfterClose(r.received_after_close.count, kes(r.received_after_close.amount))}</p>
          )}
        </section>
      )}

      <div class="actions no-print">
        <a class="btn btn-secondary" href={`/api/pub/drives/${l.drive.id}/ledger.csv`} download>
          {t.ledger.csv}
        </a>
        <button type="button" class="btn btn-secondary" onClick={() => window.print()}>
          {t.common.printPage}
        </button>
        <A href={`/d/${l.drive.id}`} class="btn btn-quiet">
          {t.ledger.drive}
        </A>
      </div>
      <p class="small muted">{t.ledger.csvNote}</p>
      <h2>{t.drive.committeeHeading}</h2>
      <dl class="dl">
        {l.committee.map((c) => (
          <>
            <dt key={`${c.role}-t`}>{t.roles[c.role]}</dt>
            <dd key={`${c.role}-d`}>{c.name}</dd>
          </>
        ))}
      </dl>
    </>
  );
}

/* --------------------------------------------------------------- report */

export function ReportPage(props: { id: string }) {
  const drive = useLoad(() => api<PublicDrive>('GET', `/api/pub/drives/${props.id}`), [props.id]);
  useTitle(t.report.title);
  const [reason, setReason] = useState('fake');
  const [note, setNote] = useState('');
  const [state, setState] = useState<'idle' | 'busy' | 'sent' | 'held'>('idle');
  const [error, setError] = useState<string | null>(null);

  async function send(e: Event) {
    e.preventDefault();
    setState('busy');
    setError(null);
    try {
      const r = await api<{ held: boolean }>('POST', `/api/pub/drives/${props.id}/report`, {
        reason,
        note: note.trim() || undefined,
      });
      setState(r.held ? 'held' : 'sent');
    } catch (err) {
      setState('idle');
      setError(err instanceof ApiError && err.field ? err.message : errorText(err));
    }
  }

  return (
    <div class="page">
      <h1 tabIndex={-1}>{t.report.title}</h1>
      <Loaded state={drive}>
        {(d) => (
          <>
            <p class="muted">{d.title}</p>
            {state === 'sent' || state === 'held' ? (
              <div class="notice notice-ok" role="status">
                <p>{t.report.thanks}</p>
                {state === 'held' && <p>{t.report.held}</p>}
              </div>
            ) : (
              <form onSubmit={send} noValidate>
                <p>{t.report.lead}</p>
                <fieldset>
                  <legend>{t.report.reason}</legend>
                  {(['fake', 'not_the_organiser', 'wrong_details', 'other'] as const).map((v) => (
                    <label class="choice" key={v}>
                      <input type="radio" name="reason" checked={reason === v} onChange={() => setReason(v)} />
                      <span>{t.report.reasons[v]}</span>
                    </label>
                  ))}
                </fieldset>
                <Field id="report-note" label={t.report.note} optional>
                  {(aria) => (
                    <input
                      {...aria}
                      type="text"
                      maxLength={200}
                      autoComplete="off"
                      enterKeyHint="send"
                      value={note}
                      onInput={(e) => setNote((e.target as HTMLInputElement).value)}
                    />
                  )}
                </Field>
                <ErrorNote error={error} />
                <button type="submit" class="btn btn-primary btn-block" disabled={state === 'busy'}>
                  {t.report.send}
                </button>
              </form>
            )}
            <p>
              <A href={`/d/${d.id}`}>{t.status.backToDrive}</A>
            </p>
          </>
        )}
      </Loaded>
    </div>
  );
}
