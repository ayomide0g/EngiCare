import { useEffect, useState } from 'react';
import { CircleCheck, RefreshCw, TriangleAlert } from 'lucide-react';

import { getRecentlyResolved, toServiceError } from '../../services/reports.service';
import type { PublicResolvedIssue } from '../../types/report.types';
import Button from './Button';

export interface RecentlyResolvedProps {
  /** How many issues to show. Defaults to 5. */
  limit?: number;
}

const dateFormatter = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
});

/**
 * A short public list of the newest resolved issues. It shows only a public
 * summary and the resolution date, never who reported it, comments or photos.
 */
export default function RecentlyResolved({ limit = 5 }: RecentlyResolvedProps) {
  const [issues, setIssues] = useState<PublicResolvedIssue[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let isCancelled = false;

    const load = async () => {
      try {
        const loaded = await getRecentlyResolved(limit);
        if (isCancelled) return;
        setIssues(loaded);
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
  }, [limit, reloadKey]);

  const handleRetry = () => {
    setIsLoading(true);
    setErrorMessage(null);
    setReloadKey((key) => key + 1);
  };

  return (
    <section aria-labelledby="recently-resolved-heading">
      <h2 id="recently-resolved-heading" className="text-lg font-semibold text-slate-900">
        Recently resolved issues
      </h2>
      <p className="mt-1 text-sm text-slate-600">
        Public summaries only. Reporter names, comments and photos are never shown.
      </p>

      <div className="mt-4">
        {isLoading ? (
          <ul
            role="status"
            aria-label="Loading resolved issues"
            className="animate-pulse divide-y divide-slate-200 rounded-xl border border-slate-200 bg-white shadow-sm"
          >
            {Array.from({ length: 3 }, (_, index) => (
              <li key={index} className="flex items-center gap-3 px-4 py-4">
                <div className="h-8 w-8 shrink-0 rounded-full bg-slate-200" />
                <div className="h-4 w-2/3 rounded bg-slate-200" />
              </li>
            ))}
          </ul>
        ) : errorMessage !== null ? (
          <div
            role="alert"
            className="flex flex-col items-center rounded-xl border border-slate-200 bg-white px-6 py-8 text-center shadow-sm"
          >
            <TriangleAlert className="text-[#dc2626]" size={24} aria-hidden="true" />
            <p className="mt-2 text-sm font-medium text-slate-900">
              Couldn’t load the resolved issues
            </p>
            <p className="mt-1 text-sm text-slate-600">{errorMessage}</p>
            <Button
              className="mt-4"
              variant="outline"
              size="sm"
              onClick={handleRetry}
              leftIcon={<RefreshCw size={14} aria-hidden="true" />}
            >
              Try again
            </Button>
          </div>
        ) : issues.length === 0 ? (
          <p className="rounded-xl border border-slate-200 bg-white px-6 py-8 text-center text-sm text-slate-600 shadow-sm">
            No issues have been resolved yet.
          </p>
        ) : (
          <ul className="divide-y divide-slate-200 rounded-xl border border-slate-200 bg-white shadow-sm">
            {issues.map((issue) => (
              <li key={issue.id} className="flex items-start gap-3 px-4 py-4">
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[#dcfce7]">
                  <CircleCheck className="text-[#16a34a]" size={16} aria-hidden="true" />
                </span>
                <div className="min-w-0">
                  <p className="break-words text-sm font-medium text-slate-900">{issue.summary}</p>
                  <p className="mt-0.5 text-xs text-slate-600">
                    Resolved on{' '}
                    <time dateTime={issue.resolvedAt}>
                      {dateFormatter.format(new Date(issue.resolvedAt))}
                    </time>
                  </p>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
