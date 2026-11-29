import { useCallback, useEffect, useState } from 'preact/hooks';
import { api, onAuthProblem, type Boot, type ListedDrive } from './api';
import { Banners } from './banners';
import { go, isPublic, match, useRoute } from './router';
import { CashNew, CloseNew, DeskList, DriveDesk, LockDialog, NewDrive, SignIn, SpendNew } from './screens/committee';
import { LedgerPage, ReportPage } from './screens/ledger';
import { OperatorPage } from './screens/operator';
import { PaymentPage, ReceiptPage, VerifyPage } from './screens/payment';
import { DrivePage, Home, PayForm, PledgeForm, PledgePage } from './screens/public';
import { t } from './strings';
import { A, Failed, Loading, useOnline, useTitle } from './ui';

function Mark() {
  return (
    <svg viewBox="0 0 32 32" aria-hidden="true" focusable="false">
      <rect width="32" height="32" rx="6" fill="currentColor" />
      <path d="M9 7v18M23 7v18M9 16h14" stroke="var(--paper)" stroke-width="3.4" stroke-linecap="square" fill="none" />
    </svg>
  );
}

function NotFound() {
  useTitle(t.app.notFoundTitle);
  return (
    <div class="page">
      <h1 tabIndex={-1}>{t.app.notFoundTitle}</h1>
      <p>{t.app.notFoundBody}</p>
      <A href="/" class="btn btn-secondary">
        {t.app.home}
      </A>
    </div>
  );
}

export function App() {
  const route = useRoute();
  const m = match(route.path);
  const online = useOnline();
  const [boot, setBoot] = useState<Boot | null>(null);
  const [bootError, setBootError] = useState<unknown>(null);
  const [locked, setLocked] = useState(false);
  const [firstDrive, setFirstDrive] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      const b = await api<Boot>('GET', '/api/session', undefined, { quietAuth: true });
      setBoot(b);
      setLocked(Boolean(b.session?.locked));
      setBootError(null);
      if (b.app.demo)
        api<ListedDrive[]>('GET', '/api/pub/drives').then(
          (l) => setFirstDrive(l.find((d) => d.status === 'open')?.id ?? null),
          () => undefined,
        );
    } catch (e) {
      setBootError(e);
    }
  }, []);

  useEffect(() => {
    void refresh();
    onAuthProblem({
      unauthenticated: () => {
        void refresh();
        go('/sign-in');
      },
      locked: () => setLocked(true),
    });
    const on = () => void refresh();
    addEventListener('hb:refresh', on);
    return () => removeEventListener('hb:refresh', on);
  }, [refresh]);

  async function signOut() {
    try {
      await api('POST', '/api/auth/logout', {}, { quietAuth: true });
    } catch {
      // Already signed out.
    }
    setLocked(false);
    await refresh();
    go('/');
  }

  const session = boot?.session ?? null;
  const committeeRoute = !isPublic(m) && m.name !== 'signIn' && m.name !== 'operator';

  let screen;
  if (!boot) {
    screen = (
      <div class="page">{bootError ? <Failed error={bootError} onRetry={() => void refresh()} /> : <Loading />}</div>
    );
  } else if (committeeRoute && !session) {
    // A committee page without a session: the sign-in form, with the page they wanted waiting behind it.
    screen = (
      <SignIn
        boot={boot}
        onSignedIn={async () => {
          await refresh();
          go(route.path, true);
        }}
      />
    );
  } else {
    switch (m.name) {
      case 'home':
        screen = <Home signedIn={session !== null} />;
        break;
      case 'drive':
        screen = <DrivePage id={m.id} app={boot.app} />;
        break;
      case 'pledge':
        screen = <PledgeForm id={m.id} />;
        break;
      case 'pay':
        screen = (
          <PayForm id={m.id} pledgeId={route.query.get('pledge')} amount={route.query.get('amount')} app={boot.app} />
        );
        break;
      case 'ledger':
        screen = <LedgerPage id={m.id} />;
        break;
      case 'report':
        screen = <ReportPage id={m.id} />;
        break;
      case 'pledgePage':
        screen = <PledgePage id={m.id} isNew={route.query.get('new') === '1'} />;
        break;
      case 'payment':
        screen = <PaymentPage id={m.id} />;
        break;
      case 'receipt':
        screen = <ReceiptPage id={m.id} />;
        break;
      case 'verify':
        screen = <VerifyPage code={m.code} />;
        break;
      case 'signIn':
        screen = session ? (
          <DeskList boot={boot} />
        ) : (
          <SignIn
            boot={boot}
            onSignedIn={async () => {
              await refresh();
              go('/desk', true);
            }}
          />
        );
        break;
      case 'desk':
        screen = <DeskList boot={boot} />;
        break;
      case 'newDrive':
        screen = <NewDrive boot={boot} />;
        break;
      case 'driveDesk':
        screen = <DriveDesk id={m.id} done={route.query.get('done')} />;
        break;
      case 'cash':
        screen = <CashNew id={m.id} />;
        break;
      case 'spend':
        screen = <SpendNew id={m.id} />;
        break;
      case 'close':
        screen = <CloseNew id={m.id} />;
        break;
      case 'operator':
        screen = <OperatorPage />;
        break;
      default:
        screen = <NotFound />;
    }
  }

  return (
    <>
      <a href="#main" class="skip">
        {t.app.skip}
      </a>
      <header class="site">
        <A href="/" class="brand" aria-label={`${t.app.name}: ${t.nav.home}`}>
          <Mark />
          {t.app.name}
        </A>
        <nav aria-label={t.app.nav}>
          <A href="/" aria-current={m.name === 'home' ? 'page' : undefined}>
            {t.nav.home}
          </A>
          <A href="/verify" aria-current={m.name === 'verify' ? 'page' : undefined}>
            {t.nav.verify}
          </A>
          {session ? (
            <>
              <A href="/desk" aria-current={m.name === 'desk' ? 'page' : undefined}>
                {t.nav.committee}
              </A>
              <button type="button" onClick={() => void signOut()}>
                {t.nav.signOut}
              </button>
            </>
          ) : (
            <A href="/sign-in" aria-current={m.name === 'signIn' ? 'page' : undefined}>
              {t.nav.signIn}
            </A>
          )}
        </nav>
      </header>
      <Banners app={boot?.app} online={online} firstDriveId={firstDrive} />
      <main id="main">{screen}</main>
      <footer class="foot">
        <p>{t.app.footerNote}</p>
      </footer>
      <LockDialog
        open={locked && session !== null}
        onUnlocked={() => {
          setLocked(false);
          void refresh();
        }}
        onSignOut={() => void signOut()}
      />
    </>
  );
}
