import { useState } from 'preact/hooks';
import { api, ApiError } from '../api';
import { t } from '../strings';
import { Confirm, ErrorNote, Field, StatusMark, Tag, errorText, useTitle } from '../ui';

interface Reported {
  id: string;
  title: string;
  status: string;
  held: boolean;
  open_reports: number;
}

/**
 * The operator's page: for whoever deployed this copy, not a committee role. The token goes in a request header and is kept
 * only in this component's memory; leaving the page forgets it.
 */
export function OperatorPage() {
  useTitle(t.operator.title);
  const [token, setToken] = useState('');
  const [list, setList] = useState<Reported[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const opts = { headers: { 'X-Operator-Token': token }, quietAuth: true };

  function failed(e: unknown) {
    if (e instanceof ApiError && e.status === 404) setError(t.operator.notAvailable);
    else if (e instanceof ApiError && e.code === 'bad_operator_token') setError(t.operator.wrongToken);
    else setError(errorText(e));
  }
  const refresh = async () => setList(await api<Reported[]>('GET', '/api/operator/reports', undefined, opts));

  async function open(ev: Event) {
    ev.preventDefault();
    setError(null);
    try {
      await refresh();
    } catch (e) {
      setList(null);
      failed(e);
    }
  }

  async function reset() {
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ drives: number }>('POST', '/api/operator/reset', {}, opts);
      setNotice(t.operator.resetDone(r.drives));
      await refresh();
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) setError(t.operator.demoOnly);
      else failed(e);
    } finally {
      setBusy(false);
      setConfirm(false);
    }
  }

  async function hold(id: string, held: boolean) {
    setError(null);
    try {
      await api('POST', `/api/operator/drives/${id}/hold`, { held }, opts);
      await refresh();
    } catch (e) {
      failed(e);
    }
  }

  return (
    <div class="page">
      <h1 tabIndex={-1}>{t.operator.title}</h1>
      <p>{t.operator.lead}</p>
      <form onSubmit={open} noValidate>
        <Field id="token" label={t.operator.token} hint={t.operator.tokenHint}>
          {(aria) => (
            <input
              {...aria}
              type="password"
              autoComplete="off"
              spellcheck={false}
              enterKeyHint="go"
              value={token}
              onInput={(e) => setToken((e.target as HTMLInputElement).value)}
            />
          )}
        </Field>
        <button type="submit" class="btn btn-primary btn-block" disabled={token.length < 16}>
          {t.operator.open}
        </button>
      </form>
      <ErrorNote error={error} />
      {notice && (
        <div class="notice notice-ok" role="status">
          {notice}
        </div>
      )}
      {list && (
        <>
          <h2>{t.operator.resetHeading}</h2>
          <p>{t.operator.resetBody}</p>
          <button type="button" class="btn btn-danger" onClick={() => setConfirm(true)}>
            {t.operator.reset}
          </button>

          <h2>{t.operator.reportsHeading}</h2>
          {list.length === 0 ? (
            <p class="muted">{t.operator.reportsNone}</p>
          ) : (
            <div class="table-wrap" role="region" aria-label={t.operator.reportsCaption} tabIndex={0}>
              <table class="stack">
                <caption class="sr-only">{t.operator.reportsCaption}</caption>
                <thead>
                  <tr>
                    <th scope="col">{t.operator.colDrive}</th>
                    <th scope="col" class="num">
                      {t.operator.colReports}
                    </th>
                    <th scope="col">{t.operator.colState}</th>
                    <th scope="col">{t.operator.colAction}</th>
                  </tr>
                </thead>
                <tbody>
                  {list.map((d) => (
                    <tr key={d.id}>
                      <th scope="row" data-label={t.operator.colDrive}>
                        <span>
                          <a href={`/d/${d.id}`}>{d.title}</a> {d.status === 'closed' && <Tag>closed</Tag>}
                        </span>
                      </th>
                      <td class="num" data-label={t.operator.colReports}>
                        {d.open_reports}
                      </td>
                      <td data-label={t.operator.colState}>
                        <StatusMark kind={d.held ? 'warn' : 'ok'}>
                          {d.held ? t.operator.held : t.operator.notHeld}
                        </StatusMark>
                      </td>
                      <td data-label={t.operator.colAction}>
                        <button type="button" class="btn btn-quiet btn-small" onClick={() => hold(d.id, !d.held)}>
                          {d.held ? t.operator.lift : t.operator.hold}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
      <Confirm
        open={confirm}
        title={t.operator.resetTitle}
        yes={t.operator.resetConfirm}
        no={t.common.cancel}
        danger
        busy={busy}
        onYes={reset}
        onNo={() => setConfirm(false)}
      >
        <p>{t.operator.resetBody}</p>
      </Confirm>
    </div>
  );
}
