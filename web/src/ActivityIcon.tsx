import type { ReactNode } from 'react';
import { ACTIVITY_ICON_LABELS, type ActivityIconKind } from './calendarActivity';

/** Original Tres Fort silhouettes, drawn on a shared 32-unit grid. */
const shapes: Record<ActivityIconKind, ReactNode> = {
  run: <g>
    <circle cx="20.5" cy="5.4" r="2.7" fill="currentColor" />
    <path d="M17.5 11.1 13.5 18.4" stroke="currentColor" strokeWidth="4.6" strokeLinecap="round" />
    <path d="m17.2 11.1-6-1.7-3.6 4.9m9.9-3.2 4.7 5 5.7-2.9" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
    <path d="m13.5 18.4 6 4.8-3.4 5.5m-2.6-10.3-4.9 5.2-5.2-2.1" stroke="currentColor" strokeWidth="3.5" strokeLinecap="round" strokeLinejoin="round" />
  </g>,
  ride: <g>
    <g stroke="currentColor" strokeWidth="2.3" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="7" cy="21.5" r="5" />
      <circle cx="25" cy="21.5" r="5" />
      <path d="m7 21.5 5-10 6 10H7m5-10h9.2l-3.2 10m7 0-4.2-15h4" />
      <path d="M9.8 8.7h4.6" strokeWidth="2.8" />
    </g>
  </g>,
  strength: <g fill="currentColor">
    <g transform="rotate(-40 16 16)">
      <rect x="8" y="14.2" width="16" height="3.6" rx="1.2" />
      <rect x="6.4" y="9" width="4.4" height="14" rx="1.3" />
      <rect x="21.2" y="9" width="4.4" height="14" rx="1.3" />
      <rect x="2.7" y="12" width="2.8" height="8" rx="1.1" />
      <rect x="26.5" y="12" width="2.8" height="8" rx="1.1" />
      <rect x="4.7" y="14.2" width="3" height="3.6" />
      <rect x="24.3" y="14.2" width="3" height="3.6" />
    </g>
  </g>,
  core: <g>
    <circle cx="6.8" cy="10.2" r="2.7" fill="currentColor" />
    <path d="m10 15.5 5.4 7.2" stroke="currentColor" strokeWidth="4.7" strokeLinecap="round" />
    <path d="m10 15.5 4-3-3.1-3.1" stroke="currentColor" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round" />
    <path d="m15.4 22.7 6.6-7.1 5.3 7.1h2" stroke="currentColor" strokeWidth="3.5" strokeLinecap="round" strokeLinejoin="round" />
    <path d="M3 28h26" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
  </g>,
  soccer: <g>
    <circle cx="16" cy="16" r="12.3" stroke="currentColor" strokeWidth="2.4" />
    <path d="m16 10.2 5.5 4-2.1 6.4h-6.8l-2.1-6.4Z" fill="currentColor" />
    <path d="M16 10.3V6m5.4 8 4.2-1.4m-6.2 8 2.5 3.6m-9.3-3.6-2.5 3.6m.5-10.2-4.2-1.4" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" />
    <path d="m12.5 4.1 3.5 3 3.5-3M4.7 10.8 7 13l-3.2 4.2m23.5-6.4L25 13l3.2 4.2M7.5 24.5l3.3-1.3 1.6 4.5m12.1-3.2-3.3-1.3-1.6 4.5" fill="currentColor" />
  </g>,
  squash: <g>
    <g transform="rotate(38 16 16)" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round">
      <ellipse cx="16" cy="10" rx="6.2" ry="7.6" strokeWidth="2.7" />
      <path d="M13.9 3.2v13.6m4.2-13.6v13.6M10 7.8h12M10 12.1h12" strokeWidth="1.3" />
      <path d="M16 17.7v4.8" strokeWidth="2.7" />
      <path d="M16 22.5v7" strokeWidth="4" />
    </g>
    <circle cx="25.7" cy="25.6" r="2.1" fill="currentColor" />
  </g>,
  other: <g stroke="currentColor" strokeWidth="2.4" strokeLinecap="round">
    <rect x="5" y="4" width="22" height="24" rx="4" />
    <path d="M11 11h10M11 16h10M11 21h6" />
  </g>,
};

export function ActivityIcon({ kind }: { kind: ActivityIconKind }) {
  return <svg className="activity-icon" data-activity-icon={kind} viewBox="0 0 32 32" fill="none" aria-hidden="true" focusable="false">
    {shapes[kind]}
  </svg>;
}

/** Names remain available on hover and in the containing day button's accessible description. */
export function CalendarActivityChip({ kind, name, className, time, target, status }: {
  kind: ActivityIconKind; name: string; className: string; time?: string | null; target?: string;
  status?: string;
}) {
  const label = [name, target, time, status?.replaceAll('_', ' ')].filter(Boolean).join(' · ');
  return <span className={`${className} calendar-icon-chip`} title={label}>
    <span className="calendar-icon-picture">
      <ActivityIcon kind={kind} />
      {status === 'completed' || status === 'skipped' || status === 'in_progress'
        ? <span className="calendar-icon-status" aria-hidden="true">{status === 'completed' ? '✓' : status === 'skipped' ? '×' : '…'}</span>
        : null}
    </span>
    {time ? <small>{time}</small> : null}
  </span>;
}

export function CalendarIconLegend() {
  return <ul className="calendar-icon-legend" aria-label="Activity types">
    {(Object.keys(ACTIVITY_ICON_LABELS) as ActivityIconKind[]).map(kind =>
      <li key={kind}><ActivityIcon kind={kind} /><span>{ACTIVITY_ICON_LABELS[kind]}</span></li>)}
  </ul>;
}
