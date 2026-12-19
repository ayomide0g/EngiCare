import { useEffect, useState } from 'react';
import { CircleAlert, CircleCheck } from 'lucide-react';

export interface RateLimitNoticeProps {
  /** When the guest may send the next report, as a timestamp in milliseconds. */
  until: number;
}

const formatCountdown = (seconds: number): string => {
  const minutes = Math.floor(seconds / 60);
  return `${minutes}:${String(seconds % 60).padStart(2, '0')}`;
};

/**
 * Shown when the guest submission limit is reached. It counts down to the moment
 * the guest can try again. The form stays filled in, so nothing has to be retyped.
 */
export default function RateLimitNotice({ until }: RateLimitNoticeProps) {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  const secondsLeft = Math.max(0, Math.ceil((until - now) / 1000));

  if (secondsLeft === 0) {
    return (
      <div
        role="status"
        className="flex items-start gap-3 rounded-lg border border-[#16a34a]/30 bg-[#dcfce7] p-4"
      >
        <CircleCheck className="mt-0.5 shrink-0 text-[#16a34a]" size={18} aria-hidden="true" />
        <p className="text-sm font-medium text-[#166534]">
          You can send a report again now. Your answers are still here, so just press the button.
        </p>
      </div>
    );
  }

  return (
    <div
      role="alert"
      className="flex items-start gap-3 rounded-lg border border-[#d97706]/30 bg-[#fef3c7] p-4"
    >
      <CircleAlert className="mt-0.5 shrink-0 text-[#d97706]" size={18} aria-hidden="true" />
      <div>
        <p className="text-sm font-semibold text-[#92400e]">Guest report limit reached</p>
        <p className="mt-1 text-sm text-[#92400e]">
          Please wait <span className="font-semibold tabular-nums">{formatCountdown(secondsLeft)}</span>{' '}
          before sending another report. Your answers are kept, so you can try again without
          retyping.
        </p>
      </div>
    </div>
  );
}
