import type { AppInfo } from './api';
import { A } from './ui';
import { t } from './strings';

const SOURCE = 'https://github.com/Victor-Wambua/harambee';

/** The demo notice: one line on a phone, with the full text, the guided path, the reset and the source behind "Details". */
function DemoBar(props: { firstDriveId: string | null }) {
  return (
    <details class="demo-bar">
      <summary>
        <span>{t.banner.demoShort}</span>
        <span class="more">{t.banner.details}</span>
      </summary>
      <div class="demo-body">
        <p>{t.banner.demoFull}</p>
        <h2>{t.banner.tryTitle}</h2>
        <p class="muted">{t.banner.tryIntro}</p>
        <ol>
          {t.banner.steps.map((s) => (
            <li key={s}>{s}</li>
          ))}
        </ol>
        <div class="demo-links">
          {props.firstDriveId && (
            <>
              <A href={`/d/${props.firstDriveId}`}>{t.banner.openDrive}</A>
              <A href={`/d/${props.firstDriveId}/ledger`}>{t.banner.openLedger}</A>
            </>
          )}
          <A href="/operator">{t.banner.resetLink}</A>
          <a href={SOURCE}>{t.banner.sourceLink}</a>
        </div>
      </div>
    </details>
  );
}

export function Banners(props: { app: AppInfo | null | undefined; online: boolean; firstDriveId: string | null }) {
  const kind = props.app?.gateway_kind;
  // Before the first answer from the server, keep the one-line height the demo bar will take, so the page does not jump.
  if (!props.app && props.online) return <div class="banners-slot" aria-hidden="true" />;
  const mock = kind === 'mock' && props.app?.demo;
  if (!mock && kind !== 'sandbox' && kind !== 'unknown' && props.online) return null;
  return (
    <aside class="banners" aria-label={t.banner.region}>
      {mock && <DemoBar firstDriveId={props.firstDriveId} />}
      {kind === 'sandbox' && (
        <p class="banner banner-strong" role="note">
          {t.banner.sandbox}
        </p>
      )}
      {kind === 'unknown' && (
        <p class="banner banner-strong" role="alert">
          {t.banner.unknown}
        </p>
      )}
      {!props.online && (
        <p class="banner banner-offline" role="status">
          {t.banner.offline}
        </p>
      )}
    </aside>
  );
}
