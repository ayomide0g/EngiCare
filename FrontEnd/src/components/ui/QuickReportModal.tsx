import { useState } from 'react';
import type { FormEvent } from 'react';
import { CircleAlert, CircleCheck, Send } from 'lucide-react';

import { useAuth } from '../../context/useAuth';
import {
  REPORT_VALIDATION,
  createGuestQuickReport,
  createQuickReport,
  toServiceError,
  validateQuickReportInput,
} from '../../services/reports.service';
import type { GuestReportClaim, Report } from '../../types/report.types';
import Button from './Button';
import Input, { Textarea } from './Input';
import Modal from './Modal';
import RateLimitNotice from './RateLimitNotice';

export interface QuickReportModalProps {
  isOpen: boolean;
  onClose: () => void;
  /** True on the guest home page. Guest reports are anonymous and rate limited. */
  isGuest: boolean;
  /** Guests only: called with the claim details when they choose to sign in and track the report. */
  onSignInToTrack?: (claim: GuestReportClaim) => void;
  /** Called once after a report was created (for example to refresh counters). */
  onSubmitted?: (report: Report) => void;
  /** Signed-in users only: opens the report that was just created. */
  onViewReport?: (reportId: string) => void;
}

interface SubmissionOutcome {
  report: Report;
  /** Set for guests only. */
  claimToken: string | null;
}

/** The short "what's wrong and where is it" form behind the Quick Report button. */
export default function QuickReportModal({
  isOpen,
  onClose,
  isGuest,
  onSignInToTrack,
  onSubmitted,
  onViewReport,
}: QuickReportModalProps) {
  const { user } = useAuth();

  const [whatsWrong, setWhatsWrong] = useState('');
  const [where, setWhere] = useState('');
  const [touched, setTouched] = useState<Record<string, boolean>>({});
  const [submitAttempted, setSubmitAttempted] = useState(false);
  const [serverErrors, setServerErrors] = useState<Partial<Record<string, string>>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [rateLimitUntil, setRateLimitUntil] = useState<number | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [outcome, setOutcome] = useState<SubmissionOutcome | null>(null);

  const liveErrors = validateQuickReportInput({ whatsWrong, where });

  const fieldError = (name: string): string | undefined => {
    const fromServer = serverErrors[name];
    if (fromServer) return fromServer;
    if (submitAttempted || touched[name]) return liveErrors[name];
    return undefined;
  };

  const markTouched = (name: string) => {
    setTouched((previous) => (previous[name] ? previous : { ...previous, [name]: true }));
  };

  const clearServerError = (name: string) => {
    setServerErrors((previous) => {
      if (!(name in previous)) return previous;
      const next = { ...previous };
      delete next[name];
      return next;
    });
  };

  const resetForm = () => {
    setWhatsWrong('');
    setWhere('');
    setTouched({});
    setSubmitAttempted(false);
    setServerErrors({});
    setFormError(null);
    setRateLimitUntil(null);
    setOutcome(null);
  };

  const handleClose = () => {
    if (isSubmitting) return;
    onClose();
    /* Keep what was typed if nothing was sent, so closing by accident loses nothing. */
    if (outcome !== null) resetForm();
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (isSubmitting) return;

    setSubmitAttempted(true);
    setFormError(null);
    setServerErrors({});

    if (Object.keys(liveErrors).length > 0) return;

    setIsSubmitting(true);
    try {
      const input = { whatsWrong, where };
      let result: SubmissionOutcome;

      if (isGuest) {
        result = await createGuestQuickReport(input);
      } else if (user !== null) {
        result = { report: await createQuickReport(user, input), claimToken: null };
      } else {
        return;
      }

      setRateLimitUntil(null);
      setOutcome(result);
      onSubmitted?.(result.report);
    } catch (error) {
      const serviceError = toServiceError(error);

      if (serviceError.code === 'RATE_LIMITED') {
        setRateLimitUntil(Date.now() + (serviceError.retryAfterSeconds ?? 60) * 1000);
      } else {
        setServerErrors(serviceError.fieldErrors ?? {});
        setFormError(serviceError.message);
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  /* ---------------------------- Success view --------------------- */

  if (outcome !== null) {
    const { report, claimToken } = outcome;

    return (
      <Modal
        isOpen={isOpen}
        onClose={handleClose}
        title="Quick report sent"
        size="sm"
        footer={
          <>
            {claimToken !== null && onSignInToTrack && (
              <Button
                onClick={() =>
                  onSignInToTrack({
                    reportId: report.id,
                    referenceNumber: report.referenceNumber,
                    token: claimToken,
                  })
                }
              >
                Sign in to track this report
              </Button>
            )}
            {claimToken === null && onViewReport && (
              <Button
                onClick={() => {
                  handleClose();
                  onViewReport(report.id);
                }}
              >
                View report
              </Button>
            )}
            <Button variant="outline" onClick={handleClose}>
              Done
            </Button>
          </>
        }
      >
        <div className="text-center">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-[#dcfce7]">
            <CircleCheck className="text-[#16a34a]" size={26} aria-hidden="true" />
          </div>
          <p role="status" className="mt-4 text-sm text-slate-700">
            Thank you. An administrator will check your report, confirm its category and priority,
            and assign it to a technician.
          </p>
          <p className="mt-4 rounded-lg bg-slate-50 p-3 text-sm text-slate-600">
            Reference{' '}
            <span className="font-semibold tracking-wide text-slate-900">
              {report.referenceNumber}
            </span>
          </p>
          {claimToken !== null && (
            <p className="mt-3 text-xs text-slate-600">
              You sent this report as a guest, so it is anonymous. Sign in within 24 hours to find
              it under My reports.
            </p>
          )}
        </div>
      </Modal>
    );
  }

  /* ----------------------------- Form view ----------------------- */

  return (
    <Modal
      isOpen={isOpen}
      onClose={handleClose}
      title="Quick report"
      description="Two short answers are enough. An administrator adds the rest."
      size="sm"
      closeOnEscape={!isSubmitting}
      closeOnOverlayClick={!isSubmitting}
      hideCloseButton={isSubmitting}
      footer={
        <>
          <Button variant="outline" onClick={handleClose} disabled={isSubmitting}>
            Cancel
          </Button>
          <Button
            type="submit"
            form="quick-report-form"
            isLoading={isSubmitting}
            loadingText="Sending..."
            leftIcon={<Send size={16} aria-hidden="true" />}
          >
            Send report
          </Button>
        </>
      }
    >
      <form
        id="quick-report-form"
        noValidate
        onSubmit={(event) => {
          void handleSubmit(event);
        }}
        aria-label="Quick report"
      >
        <fieldset disabled={isSubmitting} className="m-0 min-w-0 space-y-5 border-0 p-0">
          {isGuest && (
            <p className="rounded-lg bg-slate-50 p-3 text-xs text-slate-600">
              You are reporting as a guest. Your report is anonymous.
            </p>
          )}

          {rateLimitUntil !== null && <RateLimitNotice until={rateLimitUntil} />}

          {formError && (
            <div
              role="alert"
              className="flex items-start gap-3 rounded-lg border border-[#dc2626]/30 bg-[#fee2e2] p-3"
            >
              <CircleAlert className="mt-0.5 shrink-0 text-[#dc2626]" size={18} aria-hidden="true" />
              <p className="text-sm font-medium text-[#991b1b]">{formError}</p>
            </div>
          )}

          <Textarea
            label="What’s wrong?"
            required
            rows={4}
            showCount
            maxLength={REPORT_VALIDATION.QUICK_WHAT_MAX_LENGTH}
            placeholder="The projector does not turn on."
            value={whatsWrong}
            onChange={(event) => {
              setWhatsWrong(event.target.value);
              clearServerError('whatsWrong');
            }}
            onBlur={() => markTouched('whatsWrong')}
            error={fieldError('whatsWrong')}
          />

          <Input
            label="Where is it?"
            required
            autoComplete="off"
            maxLength={REPORT_VALIDATION.QUICK_WHERE_MAX_LENGTH}
            placeholder="Computer Engineering Building, room C-305"
            value={where}
            onChange={(event) => {
              setWhere(event.target.value);
              clearServerError('where');
            }}
            onBlur={() => markTouched('where')}
            error={fieldError('where')}
            hint="The building and the room, hall or lab."
          />
        </fieldset>
      </form>
    </Modal>
  );
}
