import { useCallback, useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { CircleAlert, CircleCheck, Loader2, X } from 'lucide-react';

import AppLayout from './components/layout/AppLayout';
import type { NavKey } from './components/layout/Sidebar';
import AuthProvider from './context/AuthContext';
import { useAuth, useCurrentUser } from './context/useAuth';
import DashboardPage from './pages/DashboardPage';
import LoginPage from './pages/LoginPage';
import MyReportsPage from './pages/MyReportsPage';
import RegisterPage from './pages/RegisterPage';
import ReportDetailsPage from './pages/ReportDetailsPage';
import SubmitReportPage from './pages/SubmitReportPage';
import TrackReportsPage from './pages/TrackReportsPage';
import type { ReportListPreset } from './pages/TrackReportsPage';
import GuestPortalPage from './pages/GuestPortalPage';
import TriageQueuePage from './pages/TriageQueuePage';
import { claimGuestReport, getReportStats, toServiceError } from './services/reports.service';
import type { GuestReportClaim, ReportScope } from './types/report.types';

/* ------------------------------------------------------------------ */
/* Navigation model                                                    */
/* ------------------------------------------------------------------ */

/**
 * A list page can be opened with a filter or a search already applied.
 * `instance` changes every time one is opened, so the page remounts and
 * applies the new initial values even when it is already on screen.
 */
interface ListView {
  name: 'feed' | 'mine';
  instance: number;
  preset?: ReportListPreset;
  search?: string;
}

type BackTarget = { name: 'dashboard' } | { name: 'triage' } | ListView;

type View =
  | { name: 'dashboard' }
  | { name: 'submit' }
  | { name: 'triage' }
  | ListView
  | { name: 'details'; reportId: string; backTo: BackTarget };

const firstNameOf = (fullName: string): string =>
  fullName.replace(/^(dr|eng|prof)\.?\s+/i, '').split(/\s+/)[0] ?? fullName;

/* ------------------------------------------------------------------ */
/* Screens for signed-out users                                        */
/* ------------------------------------------------------------------ */

function LoadingScreen() {
  return (
    <div
      role="status"
      className="flex min-h-screen items-center justify-center bg-[#0f172a] text-slate-300"
    >
      <Loader2 className="animate-spin" size={28} aria-hidden="true" />
      <span className="sr-only">Loading EngiCare</span>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Signed-in application                                               */
/* ------------------------------------------------------------------ */

interface AuthenticatedAppProps {
  onSignedOut: () => void;
  /** A guest report to link to this account, from "Sign in to track this report". */
  pendingClaim: GuestReportClaim | null;
  /** Called once the claim was tried, so the one-time token is not kept any longer. */
  onClaimHandled: () => void;
}

interface ClaimNotice {
  tone: 'success' | 'error';
  message: string;
}

function AuthenticatedApp({ onSignedOut, pendingClaim, onClaimHandled }: AuthenticatedAppProps) {
  const user = useCurrentUser();
  const { isAdmin, logout } = useAuth();

  const [view, setView] = useState<View>({ name: 'dashboard' });
  const [openCount, setOpenCount] = useState<number | undefined>(undefined);
  const listInstanceRef = useRef(0);
  const claimStartedRef = useRef(false);
  const [claimNotice, setClaimNotice] = useState<ClaimNotice | null>(null);

  /* Open reports = pending + under review + in progress. Shown as a sidebar badge. */
  const fetchOpenCount = useCallback(
    () => getReportStats(user, isAdmin ? 'all' : 'mine').then((stats) => stats.open),
    [user, isAdmin],
  );

  const refreshCounts = async () => {
    try {
      setOpenCount(await fetchOpenCount());
    } catch {
      /* The badge keeps its last known value. */
    }
  };

  useEffect(() => {
    let cancelled = false;
    void fetchOpenCount().then(
      (count) => {
        if (!cancelled) setOpenCount(count);
      },
      () => { /* The badge keeps its last known value. */ },
    );
    return () => {
      cancelled = true;
    };
  }, [fetchOpenCount]);

  const createListView = (
    name: ListView['name'],
    options: Pick<ListView, 'preset' | 'search'> = {},
  ): ListView => {
    listInstanceRef.current += 1;
    return { name, instance: listInstanceRef.current, ...options };
  };

  const navigate = (next: View) => {
    setView(next);
    window.scrollTo({ top: 0, left: 0 });
  };

  /*
   * Links the guest report this person just sent to their account, then opens it.
   * The token works once, so the attempt is made only once (a ref also survives the
   * double effect run of React StrictMode in development).
   */
  useEffect(() => {
    if (pendingClaim === null || claimStartedRef.current) return;
    claimStartedRef.current = true;

    const link = async () => {
      if (isAdmin) {
        setClaimNotice({
          tone: 'error',
          message: `Report ${pendingClaim.referenceNumber} was sent as a guest. Only student, faculty and staff accounts can track a report.`,
        });
        onClaimHandled();
        return;
      }

      try {
        const claimed = await claimGuestReport(user, {
          reportId: pendingClaim.reportId,
          token: pendingClaim.token,
        });
        setClaimNotice({
          tone: 'success',
          message: `Report ${claimed.referenceNumber} is now linked to your account. It still shows as anonymous to other people.`,
        });
        void refreshCounts();
        listInstanceRef.current += 1;
        setView({
          name: 'details',
          reportId: claimed.id,
          backTo: { name: 'mine', instance: listInstanceRef.current },
        });
      } catch (error) {
        setClaimNotice({ tone: 'error', message: toServiceError(error).message });
      } finally {
        onClaimHandled();
      }
    };

    void link();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleSidebarNavigate = (key: NavKey) => {
    if (key === 'dashboard') navigate({ name: 'dashboard' });
    else if (key === 'submit') navigate({ name: 'submit' });
    else if (key === 'triage') navigate({ name: 'triage' });
    else navigate(createListView(key));
  };

  const openList = (scope: ReportScope, preset?: ReportListPreset) => {
    navigate(createListView(scope === 'mine' ? 'mine' : 'feed', { preset }));
  };

  const openReport = (reportId: string) => {
    /* "Back" returns to the list the user came from, with the same filters. */
    const backTo: BackTarget =
      view.name === 'feed' || view.name === 'mine' || view.name === 'triage'
        ? view
        : { name: 'dashboard' };
    navigate({ name: 'details', reportId, backTo });
  };

  const handleLogout = async () => {
    await logout();
    onSignedOut();
  };

  /* ----------------------------- Page chrome ---------------------- */

  let title: string;
  let subtitle: string;

  switch (view.name) {
    case 'dashboard':
      title = isAdmin ? 'Facilities overview' : 'Dashboard';
      subtitle = isAdmin
        ? 'Track and manage every maintenance report in the faculty'
        : `Welcome back, ${firstNameOf(user.fullName)}. Track ongoing maintenance and report new campus issues.`;
      break;
    case 'submit':
      title = 'Report an issue';
      subtitle = 'Report a maintenance or safety issue in the faculty';
      break;
    case 'triage':
      title = 'Triage queue';
      subtitle = 'Confirm the category and priority of new reports and assign a technician';
      break;
    case 'mine':
      title = 'My reports';
      subtitle = 'Every issue you reported and where it stands';
      break;
    case 'feed':
      title = isAdmin ? 'All reports' : 'Faculty feed';
      subtitle = isAdmin
        ? 'Search, filter and manage every report'
        : 'Issues reported across the faculty. Reporter names are hidden.';
      break;
    default:
      title = 'Report details';
      subtitle = 'Full information, history and discussion of this report';
  }

  const activeItem: NavKey = view.name === 'details' ? view.backTo.name : view.name;

  const badgeCounts: Partial<Record<NavKey, number>> | undefined =
    openCount === undefined ? undefined : isAdmin ? { feed: openCount } : { mine: openCount };

  const renderPage = (): ReactNode => {
    switch (view.name) {
      case 'dashboard':
        return (
          <DashboardPage
            onViewReport={openReport}
            onViewList={openList}
            onNewReport={() => navigate({ name: 'submit' })}
            onReportCreated={() => {
              void refreshCounts();
            }}
          />
        );

      case 'triage':
        return (
          <TriageQueuePage
            onViewReport={openReport}
            onReportChanged={() => {
              void refreshCounts();
            }}
          />
        );

      case 'submit':
        return (
          <SubmitReportPage
            onViewReport={openReport}
            onCancel={() => navigate({ name: 'dashboard' })}
            onSubmitted={() => {
              void refreshCounts();
            }}
          />
        );

      case 'mine':
        return (
          <MyReportsPage
            key={`mine-${view.instance}`}
            initialPreset={view.preset}
            initialSearch={view.search}
            onViewReport={openReport}
            onNewReport={() => navigate({ name: 'submit' })}
          />
        );

      case 'feed':
        return (
          <TrackReportsPage
            key={`feed-${view.instance}`}
            scope="all"
            initialPreset={view.preset}
            initialSearch={view.search}
            onViewReport={openReport}
            onNewReport={() => navigate({ name: 'submit' })}
          />
        );

      case 'details':
        return (
          <ReportDetailsPage
            key={view.reportId}
            reportId={view.reportId}
            backLabel={
              view.backTo.name === 'dashboard'
                ? 'Back to dashboard'
                : view.backTo.name === 'mine'
                  ? 'Back to my reports'
                  : view.backTo.name === 'triage'
                    ? 'Back to triage queue'
                    : 'Back to reports'
            }
            onBack={() => navigate(view.backTo)}
            onReportChanged={() => {
              void refreshCounts();
            }}
          />
        );

      default:
        return null;
    }
  };

  return (
    <AppLayout
      activeItem={activeItem}
      onNavigate={handleSidebarNavigate}
      user={user}
      isAdmin={isAdmin}
      onLogout={() => {
        void handleLogout();
      }}
      title={title}
      subtitle={subtitle}
      badgeCounts={badgeCounts}
      onSearch={
        view.name === 'submit' ? undefined : (query) => navigate(createListView('feed', { search: query }))
      }
      onNewReport={
        isAdmin || view.name === 'submit' ? undefined : () => navigate({ name: 'submit' })
      }
    >
      {claimNotice && (
        <div
          role={claimNotice.tone === 'error' ? 'alert' : 'status'}
          className={`mb-6 flex items-start gap-3 rounded-xl border p-4 ${
            claimNotice.tone === 'error'
              ? 'border-[#d97706]/30 bg-[#fef3c7]'
              : 'border-[#16a34a]/30 bg-[#dcfce7]'
          }`}
        >
          {claimNotice.tone === 'error' ? (
            <CircleAlert className="mt-0.5 shrink-0 text-[#d97706]" size={20} aria-hidden="true" />
          ) : (
            <CircleCheck className="mt-0.5 shrink-0 text-[#16a34a]" size={20} aria-hidden="true" />
          )}
          <p
            className={`flex-1 text-sm font-medium ${
              claimNotice.tone === 'error' ? 'text-[#92400e]' : 'text-[#166534]'
            }`}
          >
            {claimNotice.message}
          </p>
          <button
            type="button"
            onClick={() => setClaimNotice(null)}
            aria-label="Dismiss message"
            className="flex h-6 w-6 shrink-0 items-center justify-center rounded text-slate-600 transition-colors hover:bg-black/5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#2563eb]"
          >
            <X size={14} aria-hidden="true" />
          </button>
        </div>
      )}
      {renderPage()}
    </AppLayout>
  );
}

/* ------------------------------------------------------------------ */
/* Root                                                                */
/* ------------------------------------------------------------------ */

function AppContent() {
  const { status, user } = useAuth();
  const [authView, setAuthView] = useState<'login' | 'register' | 'guest'>('login');
  /** The guest report to link after the next sign-in. Kept in memory only. */
  const [pendingClaim, setPendingClaim] = useState<GuestReportClaim | null>(null);

  if (status === 'loading') {
    return <LoadingScreen />;
  }

  if (status === 'unauthenticated' || user === null) {
    if (authView === 'register') {
      return <RegisterPage onBackToLogin={() => setAuthView('login')} />;
    }

    if (authView === 'guest') {
      return (
        <GuestPortalPage
          onSignIn={() => setAuthView('login')}
          onSignInToTrack={(claim) => {
            setPendingClaim(claim);
            setAuthView('login');
          }}
        />
      );
    }

    return (
      <LoginPage
        onRegister={() => setAuthView('register')}
        onContinueAsGuest={() => setAuthView('guest')}
        trackNotice={
          pendingClaim
            ? `Sign in or register to track report ${pendingClaim.referenceNumber}.`
            : null
        }
      />
    );
  }

  /* `key` makes sure nothing from a previous user survives a change of account. */
  return (
    <AuthenticatedApp
      key={user.id}
      onSignedOut={() => setAuthView('login')}
      pendingClaim={pendingClaim}
      onClaimHandled={() => setPendingClaim(null)}
    />
  );
}

export default function App() {
  return (
    <AuthProvider>
      <AppContent />
    </AuthProvider>
  );
}
