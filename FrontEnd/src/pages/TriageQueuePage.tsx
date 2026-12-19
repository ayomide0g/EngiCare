import { useEffect, useState } from 'react';
import { CircleCheck, Folder, Inbox, MapPin, RefreshCw, TriangleAlert, UserRound } from 'lucide-react';

import Button from '../components/ui/Button';
import Select from '../components/ui/Select';
import type { SelectOption } from '../components/ui/Select';
import { useCurrentUser } from '../context/useAuth';
import {
  getAssignableTechnicians,
  getReports,
  toServiceError,
  triageReport,
} from '../services/reports.service';
import type {
  AssigneeOption,
  Report,
  ReportCategory,
  ReportPriority,
} from '../types/report.types';
import {
  CATEGORY_LABELS,
  PRIORITY_LABELS,
  REPORT_CATEGORIES,
  REPORT_PRIORITIES,
  formatLocationLabel,
  isReportCategory,
  isReportPriority,
} from '../types/report.types';

export interface TriageQueuePageProps {
  /** Opens the details page of a report. */
  onViewReport: (reportId: string) => void;
  /** Called after a report was triaged, e.g. to refresh counters. */
  onReportChanged?: () => void;
}

const CATEGORY_OPTIONS: SelectOption[] = REPORT_CATEGORIES.map((value) => ({
  value,
  label: CATEGORY_LABELS[value],
}));

const PRIORITY_OPTIONS: SelectOption[] = REPORT_PRIORITIES.map((value) => ({
  value,
  label: PRIORITY_LABELS[value],
}));

const dateFormatter = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
});

/* ------------------------------------------------------------------ */
/* One report waiting for triage                                       */
/* ------------------------------------------------------------------ */

interface TriageRowProps {
  report: Report;
  technicians: AssigneeOption[];
  onTriaged: (report: Report) => void;
  onViewReport: (reportId: string) => void;
}

function TriageRow({ report, technicians, onTriaged, onViewReport }: TriageRowProps) {
  const user = useCurrentUser();

  /* A full report already has the reporter's own choices, which the admin confirms or changes. */
  const [category, setCategory] = useState<ReportCategory | ''>(report.category ?? '');
  const [priority, setPriority] = useState<ReportPriority | ''>(report.priority ?? '');
  const [assigneeId, setAssigneeId] = useState('');
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<string, string>>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  const technicianOptions: SelectOption[] = technicians.map((technician) => ({
    value: technician.id,
    label: technician.fullName,
  }));

  const handleConfirm = async () => {
    if (isSaving) return;

    const errors: Partial<Record<string, string>> = {};
    if (category === '') errors.category = 'Select a category.';
    if (priority === '') errors.priority = 'Select a priority.';
    setFieldErrors(errors);
    setFormError(null);

    if (category === '' || priority === '') return;

    setIsSaving(true);
    try {
      const updated = await triageReport(user, {
        reportId: report.id,
        category,
        priority,
        assigneeId: assigneeId === '' ? null : assigneeId,
      });
      onTriaged(updated);
    } catch (error) {
      const serviceError = toServiceError(error);
      setFieldErrors(serviceError.fieldErrors ?? {});
      setFormError(serviceError.fieldErrors ? null : serviceError.message);
      setIsSaving(false);
    }
  };

  return (
    <li className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="font-mono text-xs text-slate-600">{report.referenceNumber}</span>
        <time dateTime={report.createdAt} className="text-xs text-slate-600">
          Sent {dateFormatter.format(new Date(report.createdAt))}
        </time>
        {report.category === null && (
          <span className="rounded-full bg-[#e0e7ff] px-2 py-0.5 text-xs font-medium text-[#3730a3]">
            Quick report
          </span>
        )}
      </div>

      <h3 className="mt-2 break-words text-base font-semibold text-slate-900">{report.title}</h3>
      {report.description !== report.title && (
        <p className="mt-1 line-clamp-3 break-words text-sm text-slate-600">{report.description}</p>
      )}

      <div className="mt-3 flex flex-wrap gap-x-5 gap-y-1 text-xs text-slate-600">
        <span className="inline-flex items-center gap-1.5">
          <MapPin size={14} className="text-slate-500" aria-hidden="true" />
          {formatLocationLabel(report.location)}
        </span>
        <span className="inline-flex items-center gap-1.5">
          <UserRound size={14} className="text-slate-500" aria-hidden="true" />
          {report.reporter.displayName}
        </span>
        {report.category !== null && (
          <span className="inline-flex items-center gap-1.5">
            <Folder size={14} className="text-slate-500" aria-hidden="true" />
            Reporter chose {CATEGORY_LABELS[report.category]}
          </span>
        )}
      </div>

      {formError && (
        <p role="alert" className="mt-4 rounded-lg bg-[#fee2e2] p-3 text-sm font-medium text-[#991b1b]">
          {formError}
        </p>
      )}

      <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-3">
        <Select
          label="Category"
          required
          placeholder="Select a category"
          options={CATEGORY_OPTIONS}
          value={category}
          disabled={isSaving}
          onChange={(event) => {
            setCategory(isReportCategory(event.target.value) ? event.target.value : '');
            setFieldErrors((previous) => ({ ...previous, category: undefined }));
          }}
          error={fieldErrors.category}
        />
        <Select
          label="Priority"
          required
          placeholder="Select a priority"
          options={PRIORITY_OPTIONS}
          value={priority}
          disabled={isSaving}
          onChange={(event) => {
            setPriority(isReportPriority(event.target.value) ? event.target.value : '');
            setFieldErrors((previous) => ({ ...previous, priority: undefined }));
          }}
          error={fieldErrors.priority}
        />
        <Select
          label="Assign technician"
          placeholder="Assign later"
          options={technicianOptions}
          value={assigneeId}
          disabled={isSaving}
          onChange={(event) => {
            setAssigneeId(event.target.value);
            setFieldErrors((previous) => ({ ...previous, assigneeId: undefined }));
          }}
          error={fieldErrors.assigneeId}
        />
      </div>

      <div className="mt-4 flex flex-wrap justify-end gap-2">
        <Button variant="ghost" onClick={() => onViewReport(report.id)} disabled={isSaving}>
          View details
        </Button>
        <Button
          onClick={() => {
            void handleConfirm();
          }}
          isLoading={isSaving}
          loadingText="Saving..."
        >
          Confirm triage
        </Button>
      </div>
    </li>
  );
}

/* ------------------------------------------------------------------ */
/* Page                                                                */
/* ------------------------------------------------------------------ */

/** The queue of new reports. Administrators confirm category and priority and assign a technician. */
export default function TriageQueuePage({ onViewReport, onReportChanged }: TriageQueuePageProps) {
  const user = useCurrentUser();

  const [reports, setReports] = useState<Report[]>([]);
  const [technicians, setTechnicians] = useState<AssigneeOption[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let isCancelled = false;

    const load = async () => {
      try {
        const [queue, technicianList] = await Promise.all([
          getReports(user, {
            triage: 'untriaged',
            sortBy: 'createdAt',
            sortDirection: 'asc',
            pageSize: 100,
          }),
          getAssignableTechnicians(user),
        ]);
        if (isCancelled) return;

        setReports(queue.items);
        setTechnicians(technicianList);
        setErrorMessage(null);
      } catch (error) {
        if (isCancelled) return;
        setErrorMessage(toServiceError(error).message);
      } finally {
        if (!isCancelled) setIsLoading(false);
      }
    };

    void load();

    return () => {
      isCancelled = true;
    };
  }, [user, reloadKey]);

  const handleRetry = () => {
    setIsLoading(true);
    setErrorMessage(null);
    setReloadKey((key) => key + 1);
  };

  const handleTriaged = (updated: Report) => {
    setReports((previous) => previous.filter((report) => report.id !== updated.id));
    setNotice(`${updated.referenceNumber} was triaged and left the queue.`);
    onReportChanged?.();
  };

  if (isLoading) {
    return (
      <div role="status" aria-label="Loading the triage queue" className="animate-pulse space-y-4">
        {Array.from({ length: 2 }, (_, index) => (
          <div key={index} className="space-y-3 rounded-xl border border-slate-200 bg-white p-5">
            <div className="h-3 w-32 rounded bg-slate-200" />
            <div className="h-5 w-2/3 rounded bg-slate-200" />
            <div className="h-10 rounded bg-slate-100" />
          </div>
        ))}
      </div>
    );
  }

  if (errorMessage !== null) {
    return (
      <div
        role="alert"
        className="mx-auto flex max-w-md flex-col items-center rounded-xl border border-slate-200 bg-white px-6 py-10 text-center shadow-sm"
      >
        <div className="flex h-12 w-12 items-center justify-center rounded-full bg-[#fee2e2]">
          <TriangleAlert className="text-[#dc2626]" size={24} aria-hidden="true" />
        </div>
        <h2 className="mt-4 text-lg font-semibold text-slate-900">Couldn’t load the triage queue</h2>
        <p className="mt-1 text-sm text-slate-600">{errorMessage}</p>
        <Button
          className="mt-5"
          variant="outline"
          onClick={handleRetry}
          leftIcon={<RefreshCw size={16} aria-hidden="true" />}
        >
          Try again
        </Button>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {notice && (
        <div
          role="status"
          className="flex items-center gap-3 rounded-xl border border-[#16a34a]/30 bg-[#dcfce7] p-4"
        >
          <CircleCheck className="shrink-0 text-[#16a34a]" size={20} aria-hidden="true" />
          <p className="text-sm font-medium text-[#166534]">{notice}</p>
        </div>
      )}

      {reports.length === 0 ? (
        <div className="flex flex-col items-center rounded-xl border border-slate-200 bg-white px-6 py-12 text-center shadow-sm">
          <div className="flex h-12 w-12 items-center justify-center rounded-full bg-slate-100">
            <Inbox className="text-slate-500" size={24} aria-hidden="true" />
          </div>
          <h2 className="mt-4 text-base font-semibold text-slate-900">The triage queue is empty</h2>
          <p className="mt-1 max-w-sm text-sm text-slate-600">
            New reports that still need a category, a priority or a technician will show up here.
          </p>
        </div>
      ) : (
        <>
          <p className="text-sm text-slate-600">
            {reports.length} {reports.length === 1 ? 'report is' : 'reports are'} waiting for triage,
            oldest first.
          </p>
          <ul className="space-y-4">
            {reports.map((report) => (
              <TriageRow
                key={report.id}
                report={report}
                technicians={technicians}
                onTriaged={handleTriaged}
                onViewReport={onViewReport}
              />
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
