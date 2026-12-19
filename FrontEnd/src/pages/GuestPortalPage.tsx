import { useState } from 'react';
import { Building2, ClipboardList, LogIn, Zap } from 'lucide-react';

import Button from '../components/ui/Button';
import QuickReportModal from '../components/ui/QuickReportModal';
import RecentlyResolved from '../components/ui/RecentlyResolved';
import SubmitReportPage from './SubmitReportPage';
import type { GuestReportClaim } from '../types/report.types';

export interface GuestPortalPageProps {
  /** Goes back to the sign-in page. */
  onSignIn: () => void;
  /** The guest chose to sign in and track the report they just sent. */
  onSignInToTrack: (claim: GuestReportClaim) => void;
}

type GuestView = 'home' | 'submit';

/**
 * What a signed-out visitor sees after pressing "Continue as guest": the home page
 * with Quick Report and the recently resolved issues, and the full report form.
 */
export default function GuestPortalPage({ onSignIn, onSignInToTrack }: GuestPortalPageProps) {
  const [view, setView] = useState<GuestView>('home');
  const [isQuickReportOpen, setIsQuickReportOpen] = useState(false);

  const goHome = () => {
    setView('home');
    window.scrollTo({ top: 0, left: 0 });
  };

  return (
    <div className="min-h-screen bg-[#f8fafc] text-slate-900">
      <header className="sticky top-0 z-30 flex h-16 items-center justify-between gap-3 border-b border-slate-200 bg-white px-4 sm:px-6 lg:px-8">
        <div className="flex items-center gap-3">
          <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-[#2563eb]">
            <Building2 className="text-white" size={20} aria-hidden="true" />
          </div>
          <div className="leading-tight">
            <p className="text-base font-semibold text-slate-900">EngiCare</p>
            <p className="text-xs text-slate-600">Reporting as a guest</p>
          </div>
        </div>

        <Button
          variant="outline"
          onClick={onSignIn}
          leftIcon={<LogIn size={16} aria-hidden="true" />}
        >
          Sign in
        </Button>
      </header>

      <main className="mx-auto w-full max-w-5xl px-4 py-6 sm:px-6 lg:px-8 lg:py-8">
        {view === 'submit' ? (
          <div className="space-y-6">
            <div>
              <h1 className="text-xl font-semibold text-slate-900">Report an issue</h1>
              <p className="mt-1 text-sm text-slate-600">
                Report a maintenance or safety issue in the faculty
              </p>
            </div>
            <SubmitReportPage
              onViewReport={goHome}
              onCancel={goHome}
              guestMode={{ onSignInToTrack }}
            />
          </div>
        ) : (
          <div className="space-y-8">
            <section
              aria-labelledby="guest-home-heading"
              className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm sm:p-8"
            >
              <h1 id="guest-home-heading" className="text-2xl font-semibold text-slate-900">
                See something broken in the faculty?
              </h1>
              <p className="mt-2 max-w-2xl text-sm text-slate-600">
                You do not need an account to report an issue. Reports sent as a guest are
                anonymous. Sign in afterwards if you want to follow what happens to your report.
              </p>
              <div className="mt-6 flex flex-col gap-3 sm:flex-row">
                <Button
                  size="lg"
                  onClick={() => setIsQuickReportOpen(true)}
                  leftIcon={<Zap size={18} aria-hidden="true" />}
                >
                  Quick Report
                </Button>
                <Button
                  size="lg"
                  variant="outline"
                  onClick={() => {
                    setView('submit');
                    window.scrollTo({ top: 0, left: 0 });
                  }}
                  leftIcon={<ClipboardList size={18} aria-hidden="true" />}
                >
                  Full report with photos
                </Button>
              </div>
            </section>

            <RecentlyResolved />
          </div>
        )}
      </main>

      <QuickReportModal
        isOpen={isQuickReportOpen}
        onClose={() => setIsQuickReportOpen(false)}
        isGuest
        onSignInToTrack={onSignInToTrack}
      />
    </div>
  );
}
