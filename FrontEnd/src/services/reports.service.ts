/**
 * EngiCare - Reports service (mock implementation)
 * ------------------------------------------------------------------
 * The ONLY layer the UI is allowed to use to read or write reports.
 * Every function is asynchronous, simulates network latency, and takes
 * the VIEWER (the signed-in user) as its first argument, because what a
 * person may see and do depends on who they are:
 *
 *  - every report is visible in the faculty feed, but the identity of its
 *    reporter is masked (for example "Student (*82)") unless the viewer
 *    owns the report or is a facilities manager (technician / admin);
 *  - only the owner of a report and facilities managers can comment on it;
 *  - only facilities managers can change a status or assign a technician;
 *  - only administrators can triage a report;
 *  - a report sent as a guest stays anonymous for everyone but its owner, and
 *    guest submissions are rate limited.
 *
 * A real backend must enforce the same rules on the SERVER. The UI hides
 * actions the user cannot perform, but hiding a button is not security.
 *
 * To connect a real backend later, keep the exported function names and
 * signatures and replace the bodies with fetch/axios calls.
 */

import { mockReports, mockUsers } from '../data/mockReports';
import type {
  StoredComment,
  StoredGuestClaim,
  StoredReport,
  StoredTimelineEntry,
} from '../data/mockReports';
import { USER_ROLE_LABELS } from '../types/auth.types';
import type {
  AddCommentInput,
  AssigneeOption,
  AssignReportInput,
  ClaimGuestReportInput,
  CreateReportInput,
  GuestSubmissionResult,
  PaginatedResponse,
  PublicResolvedIssue,
  QuickReportInput,
  Report,
  ReportAttachment,
  ReportComment,
  ReportFilters,
  ReportPerson,
  ReportPriority,
  ReportScope,
  ReportSortField,
  ReportStats,
  ReportStatus,
  ReportTimelineEntry,
  ReportUser,
  ReportViewer,
  ServiceError,
  TriageReportInput,
  UpdateReportStatusInput,
} from '../types/report.types';
import {
  BUILDING_LABELS,
  CATEGORY_LABELS,
  PRIORITY_LABELS,
  STATUS_DESCRIPTIONS,
  STATUS_LABELS,
  STATUS_TRANSITIONS,
  STATUSES_REQUIRING_NOTE,
  canManageReports,
  canTriageReports,
  isBuildingId,
  isOpenStatus,
  isReportCategory,
  isReportPriority,
  isReportStatus,
} from '../types/report.types';

/* ------------------------------------------------------------------ */
/* Validation rules (shared with the forms)                            */
/* ------------------------------------------------------------------ */

export const REPORT_VALIDATION = {
  TITLE_MIN_LENGTH: 5,
  TITLE_MAX_LENGTH: 100,
  DESCRIPTION_MIN_LENGTH: 20,
  DESCRIPTION_MAX_LENGTH: 1000,
  ROOM_MAX_LENGTH: 30,
  FLOOR_MIN: -2,
  FLOOR_MAX: 20,
  MAX_IMAGES: 5,
  MAX_IMAGE_SIZE_BYTES: 5 * 1024 * 1024,
  NOTE_MAX_LENGTH: 300,
  COMMENT_MAX_LENGTH: 500,
  QUICK_WHAT_MIN_LENGTH: 10,
  QUICK_WHAT_MAX_LENGTH: 300,
  QUICK_WHERE_MIN_LENGTH: 3,
  QUICK_WHERE_MAX_LENGTH: 100,
} as const;

/**
 * Guest rate limit. A guest may send at most `MAX_SUBMISSIONS` reports (full or
 * quick) in any `WINDOW_MS` period. The mock keeps the counter in memory; a real
 * backend needs shared storage when it runs on more than one instance.
 */
export const GUEST_LIMIT = {
  MAX_SUBMISSIONS: 3,
  WINDOW_MS: 5 * 60 * 1000,
} as const;

/** A guest can link a report to an account for this long after sending it. */
const GUEST_CLAIM_TTL_MS = 24 * 60 * 60 * 1000;

/** Actor id used in the timeline for an event caused by a signed-out guest. */
const GUEST_ACTOR_ID = 'guest';

/** The viewer used for reports that a guest has just sent. It never owns anything. */
const GUEST_VIEWER: ReportViewer = {
  id: 'guest-viewer',
  fullName: 'Guest',
  email: '',
  role: 'student',
};

/* ------------------------------------------------------------------ */
/* Internal state & helpers                                            */
/* ------------------------------------------------------------------ */

const LATENCY_MIN_MS = 350;
const LATENCY_MAX_MS = 800;

const PRIORITY_WEIGHT: Record<ReportPriority, number> = {
  low: 1,
  medium: 2,
  high: 3,
  urgent: 4,
};

const STATUS_WEIGHT: Record<ReportStatus, number> = {
  pending: 1,
  under_review: 2,
  in_progress: 3,
  resolved: 4,
  rejected: 5,
};

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

/** In-memory "reports table". Lives for the lifetime of the page. */
let reportsStore: StoredReport[] = clone(mockReports);

/**
 * In-memory "users table", used to turn stored ids into people.
 * Accounts created while the app runs are added when they first act.
 */
const knownUsers = new Map<string, ReportUser>(
  mockUsers.map((user): [string, ReportUser] => [user.id, { ...user }]),
);

const rememberUser = (viewer: ReportViewer): void => {
  knownUsers.set(viewer.id, {
    id: viewer.id,
    fullName: viewer.fullName,
    email: viewer.email,
    role: viewer.role,
  });
};

const delay = (ms: number): Promise<void> =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });

const simulateLatency = (): Promise<void> =>
  delay(LATENCY_MIN_MS + Math.random() * (LATENCY_MAX_MS - LATENCY_MIN_MS));

const createServiceError = (
  code: ServiceError['code'],
  message: string,
  fieldErrors?: ServiceError['fieldErrors'],
): ServiceError => ({
  code,
  message,
  ...(fieldErrors ? { fieldErrors } : {}),
});

/** Type guard used by UI catch blocks. */
export const isServiceError = (value: unknown): value is ServiceError =>
  typeof value === 'object' &&
  value !== null &&
  'code' in value &&
  'message' in value &&
  typeof (value as { message: unknown }).message === 'string';

/** Converts anything thrown into the normalized ServiceError shape. */
export const toServiceError = (error: unknown): ServiceError => {
  if (isServiceError(error)) return error;
  if (error instanceof Error) return createServiceError('UNKNOWN', error.message);
  return createServiceError('UNKNOWN', 'Something went wrong. Please try again.');
};

const forbiddenError = (
  message = 'You don’t have permission to do this.',
): ServiceError => createServiceError('FORBIDDEN', message);

const assertManager = (viewer: ReportViewer): void => {
  if (!canManageReports(viewer)) throw forbiddenError();
};

const assertAdmin = (viewer: ReportViewer): void => {
  if (!canTriageReports(viewer)) throw forbiddenError('Only administrators can triage reports.');
};

/* ------------------------------------------------------------------ */
/* Guest rate limit and claim tokens                                   */
/* ------------------------------------------------------------------ */

let guestSubmissionTimes: number[] = [];

const formatWait = (seconds: number): string => {
  if (seconds < 60) return `${seconds} seconds`;
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  return rest === 0 ? `${minutes} min` : `${minutes} min ${rest} s`;
};

/** Throws RATE_LIMITED when the guest already sent the allowed number of reports in the window. */
const assertGuestWithinLimit = (): void => {
  const now = Date.now();
  guestSubmissionTimes = guestSubmissionTimes.filter((time) => now - time < GUEST_LIMIT.WINDOW_MS);

  if (guestSubmissionTimes.length < GUEST_LIMIT.MAX_SUBMISSIONS) return;

  const retryAfterSeconds = Math.max(
    1,
    Math.ceil((guestSubmissionTimes[0] + GUEST_LIMIT.WINDOW_MS - now) / 1000),
  );

  throw {
    ...createServiceError(
      'RATE_LIMITED',
      `Too many reports in a short time. Please wait ${formatWait(retryAfterSeconds)} before sending another one.`,
    ),
    retryAfterSeconds,
  } satisfies ServiceError;
};

const recordGuestSubmission = (): void => {
  guestSubmissionTimes.push(Date.now());
};

const generateClaimToken = (): string => {
  const cryptoApi = typeof globalThis.crypto !== 'undefined' ? globalThis.crypto : undefined;
  if (cryptoApi && typeof cryptoApi.getRandomValues === 'function') {
    const bytes = cryptoApi.getRandomValues(new Uint8Array(24));
    return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  }
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2)}${Math.random().toString(36).slice(2)}`;
};

/** SHA-256 when the browser offers it (secure contexts). The fallback is for the mock only. */
const hashToken = async (token: string): Promise<string> => {
  const subtle = typeof globalThis.crypto !== 'undefined' ? globalThis.crypto.subtle : undefined;
  if (subtle) {
    const digest = await subtle.digest('SHA-256', new TextEncoder().encode(token));
    return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
  }

  let hash = 5381;
  for (let index = 0; index < token.length; index += 1) {
    hash = ((hash << 5) + hash + token.charCodeAt(index)) | 0;
  }
  return `weak-${hash}`;
};

const findStoredReport = (reportId: string): StoredReport => {
  const stored = reportsStore.find((item) => item.id === reportId);
  if (!stored) {
    throw createServiceError('NOT_FOUND', 'This report could not be found.');
  }
  return stored;
};

const replaceStoredReport = (updated: StoredReport): void => {
  reportsStore = reportsStore.map((item) => (item.id === updated.id ? updated : item));
};

const readFileAsDataUrl = (file: File): Promise<string> =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
    reader.onerror = () => reject(reader.error ?? new Error('Failed to read file.'));
    reader.readAsDataURL(file);
  });

const compareReports = (a: StoredReport, b: StoredReport, field: ReportSortField): number => {
  switch (field) {
    case 'priority':
      return (
        (a.priority === null ? 0 : PRIORITY_WEIGHT[a.priority]) -
        (b.priority === null ? 0 : PRIORITY_WEIGHT[b.priority])
      );
    case 'status':
      return STATUS_WEIGHT[a.status] - STATUS_WEIGHT[b.status];
    case 'updatedAt':
      return Date.parse(a.updatedAt) - Date.parse(b.updatedAt);
    case 'createdAt':
    default:
      return Date.parse(a.createdAt) - Date.parse(b.createdAt);
  }
};

const buildNextReferenceNumber = (year: number): string => {
  const highest = reportsStore.reduce((max, report) => {
    const match = /(\d+)$/.exec(report.referenceNumber);
    const value = match ? Number(match[1]) : 0;
    return value > max ? value : max;
  }, 0);
  return `ENG-${year}-${String(highest + 1).padStart(4, '0')}`;
};

/* ------------------------------------------------------------------ */
/* Privacy: turning stored ids into people the viewer may see          */
/* ------------------------------------------------------------------ */

/** A stable two-digit tag derived from the id, so the same person always gets the same mask. */
const maskSuffix = (userId: string): string => {
  let hash = 0;
  for (let index = 0; index < userId.length; index += 1) {
    hash = (hash * 31 + userId.charCodeAt(index)) % 100;
  }
  return String(hash).padStart(2, '0');
};

/**
 * Real identity is shown when the viewer is the person, when the viewer is a
 * facilities manager, or when the person is facilities staff (their role is
 * public). Everybody else is masked, for example "Student (*82)". An email
 * is only ever revealed to the person and to facilities managers.
 */
const toPerson = (userId: string, viewer: ReportViewer): ReportPerson => {
  const user: ReportUser = knownUsers.get(userId) ?? {
    id: userId,
    fullName: 'Unknown user',
    email: '',
    role: 'student',
  };

  const isSelf = user.id === viewer.id;
  const viewerIsManager = canManageReports(viewer);
  const personIsFacilitiesStaff = canManageReports(user);

  if (isSelf || viewerIsManager || personIsFacilitiesStaff) {
    return {
      id: user.id,
      displayName: user.fullName,
      role: user.role,
      email: isSelf || viewerIsManager ? user.email : null,
      isMasked: false,
    };
  }

  return {
    id: null,
    displayName: `${USER_ROLE_LABELS[user.role]} (*${maskSuffix(user.id)})`,
    role: user.role,
    email: null,
    isMasked: true,
  };
};

/** The person shown for a report sent without an account. No name, no email, no id. */
const anonymousPerson = (): ReportPerson => ({
  id: null,
  displayName: 'Anonymous guest',
  role: 'student',
  email: null,
  isMasked: true,
  isAnonymous: true,
});

/**
 * Guest reports stay anonymous for everybody, facilities managers included, even
 * after an account has claimed them. Only the owner sees their own name.
 */
const toReporter = (stored: StoredReport, viewer: ReportViewer): ReportPerson => {
  if (stored.reporterId === null) return anonymousPerson();
  if (stored.isAnonymous && stored.reporterId !== viewer.id) return anonymousPerson();
  return toPerson(stored.reporterId, viewer);
};

const toActor = (actorId: string, viewer: ReportViewer, stored: StoredReport): ReportPerson => {
  if (actorId !== GUEST_ACTOR_ID) return toPerson(actorId, viewer);
  return stored.reporterId !== null && stored.reporterId === viewer.id
    ? toPerson(stored.reporterId, viewer)
    : anonymousPerson();
};

const toTimelineEntry = (
  entry: StoredTimelineEntry,
  viewer: ReportViewer,
  stored: StoredReport,
): ReportTimelineEntry => ({
  id: entry.id,
  type: entry.type,
  title: entry.title,
  message: entry.message,
  createdAt: entry.createdAt,
  actor: toActor(entry.actorId, viewer, stored),
  ...(entry.status ? { status: entry.status } : {}),
});

/** The note an administrator or technician wrote when resolving, if there is one. */
const resolutionNoteOf = (stored: StoredReport): string | null => {
  if (stored.status !== 'resolved') return null;
  const entry = [...stored.timeline].reverse().find((item) => item.type === 'resolved');
  if (!entry || entry.message === STATUS_DESCRIPTIONS.resolved) return null;
  return entry.message;
};

const toComment = (comment: StoredComment, viewer: ReportViewer): ReportComment => ({
  id: comment.id,
  reportId: comment.reportId,
  author: toPerson(comment.authorId, viewer),
  message: comment.message,
  createdAt: comment.createdAt,
});

/** Builds the report exactly as this viewer is allowed to see it. */
const toReport = (stored: StoredReport, viewer: ReportViewer): Report => ({
  id: stored.id,
  referenceNumber: stored.referenceNumber,
  title: stored.title,
  description: stored.description,
  category: stored.category,
  status: stored.status,
  priority: stored.priority,
  location: { ...stored.location },
  attachments: stored.attachments.map((attachment) => ({ ...attachment })),
  reporter: toReporter(stored, viewer),
  assignee: stored.assigneeId === null ? null : toPerson(stored.assigneeId, viewer),
  timeline: stored.timeline.map((entry) => toTimelineEntry(entry, viewer, stored)),
  comments: stored.comments.map((comment) => toComment(comment, viewer)),
  rejectionReason: stored.rejectionReason,
  resolutionNote: resolutionNoteOf(stored),
  isTriaged: stored.isTriaged,
  isOwnReport: stored.reporterId !== null && stored.reporterId === viewer.id,
  createdAt: stored.createdAt,
  updatedAt: stored.updatedAt,
  resolvedAt: stored.resolvedAt,
});

/* ------------------------------------------------------------------ */
/* Permissions (used by the UI to show or hide actions)                */
/* ------------------------------------------------------------------ */

/** Only the person who submitted a report and facilities managers may comment on it. */
export const canCommentOnReport = (
  viewer: Pick<ReportViewer, 'role'>,
  report: Pick<Report, 'isOwnReport'>,
): boolean => report.isOwnReport || canManageReports(viewer);

/* ------------------------------------------------------------------ */
/* Validation                                                          */
/* ------------------------------------------------------------------ */

/**
 * Validates a create-report payload and returns a map of field errors.
 * Keys: title, description, category, priority, buildingId, floor, room, images.
 * An empty object means the payload is valid. Synchronous, so the form can
 * also call it for instant client-side feedback.
 */
export const validateCreateReportInput = (
  input: CreateReportInput,
): Partial<Record<string, string>> => {
  const errors: Partial<Record<string, string>> = {};
  const rules = REPORT_VALIDATION;

  const title = input.title.trim();
  if (title.length < rules.TITLE_MIN_LENGTH) {
    errors.title = `Title must be at least ${rules.TITLE_MIN_LENGTH} characters.`;
  } else if (title.length > rules.TITLE_MAX_LENGTH) {
    errors.title = `Title must be ${rules.TITLE_MAX_LENGTH} characters or fewer.`;
  }

  const description = input.description.trim();
  if (description.length < rules.DESCRIPTION_MIN_LENGTH) {
    errors.description = `Description must be at least ${rules.DESCRIPTION_MIN_LENGTH} characters.`;
  } else if (description.length > rules.DESCRIPTION_MAX_LENGTH) {
    errors.description = `Description must be ${rules.DESCRIPTION_MAX_LENGTH} characters or fewer.`;
  }

  if (!isReportCategory(input.category)) {
    errors.category = 'Select a category.';
  }

  if (!isReportPriority(input.priority)) {
    errors.priority = 'Select a priority level.';
  }

  if (!isBuildingId(input.location.buildingId)) {
    errors.buildingId = 'Select a building.';
  }

  if (
    !Number.isInteger(input.location.floor) ||
    input.location.floor < rules.FLOOR_MIN ||
    input.location.floor > rules.FLOOR_MAX
  ) {
    errors.floor = `Floor must be a whole number between ${rules.FLOOR_MIN} and ${rules.FLOOR_MAX}.`;
  }

  const room = input.location.room.trim();
  if (room.length === 0) {
    errors.room = 'Enter the room, hall or lab number.';
  } else if (room.length > rules.ROOM_MAX_LENGTH) {
    errors.room = `Room must be ${rules.ROOM_MAX_LENGTH} characters or fewer.`;
  }

  if (input.images.length > rules.MAX_IMAGES) {
    errors.images = `You can attach up to ${rules.MAX_IMAGES} images.`;
  } else if (input.images.some((image) => !image.file.type.startsWith('image/'))) {
    errors.images = 'Only image files are allowed.';
  } else if (input.images.some((image) => image.file.size > rules.MAX_IMAGE_SIZE_BYTES)) {
    errors.images = `Each image must be ${rules.MAX_IMAGE_SIZE_BYTES / (1024 * 1024)} MB or smaller.`;
  }

  return errors;
};

/** Validates the text of a comment. Returns an error message, or undefined when valid. */
export const validateCommentMessage = (message: string): string | undefined => {
  const trimmed = message.trim();
  if (trimmed.length === 0) return 'Write a message before posting.';
  if (trimmed.length > REPORT_VALIDATION.COMMENT_MAX_LENGTH) {
    return `A comment must be ${REPORT_VALIDATION.COMMENT_MAX_LENGTH} characters or fewer.`;
  }
  return undefined;
};

/* ------------------------------------------------------------------ */
/* Public API: reading                                                 */
/* ------------------------------------------------------------------ */

/**
 * Returns a filtered, sorted and paginated list of reports.
 * `scope: 'all'` is the faculty feed, `scope: 'mine'` is "My Reports".
 */
export const getReports = async (
  viewer: ReportViewer,
  filters: ReportFilters = {},
): Promise<PaginatedResponse<Report>> => {
  await simulateLatency();
  if (filters.triage === 'untriaged') assertAdmin(viewer);

  const {
    scope = 'all',
    search = '',
    status = 'all',
    priority = 'all',
    category = 'all',
    buildingId = 'all',
    triage = 'all',
    sortBy = 'createdAt',
    sortDirection = 'desc',
    page = 1,
    pageSize = 10,
  } = filters;

  const query = search.trim().toLowerCase();

  const filtered = reportsStore.filter((report) => {
    if (scope === 'mine' && report.reporterId !== viewer.id) return false;
    if (status !== 'all' && report.status !== status) return false;
    if (priority !== 'all' && report.priority !== priority) return false;
    if (category !== 'all' && report.category !== category) return false;
    if (buildingId !== 'all' && report.location.buildingId !== buildingId) return false;
    if (triage === 'untriaged' && report.isTriaged) return false;

    if (query) {
      /* The reporter is deliberately not searchable, so a search can never reveal who they are. */
      const haystack = [
        report.title,
        report.description,
        report.referenceNumber,
        report.location.room,
        report.location.buildingId === null ? '' : BUILDING_LABELS[report.location.buildingId],
      ]
        .join(' ')
        .toLowerCase();
      if (!haystack.includes(query)) return false;
    }

    return true;
  });

  const direction = sortDirection === 'asc' ? 1 : -1;
  const sorted = [...filtered].sort((a, b) => direction * compareReports(a, b, sortBy));

  const safePageSize = Math.max(1, Math.floor(pageSize));
  const total = sorted.length;
  const totalPages = Math.max(1, Math.ceil(total / safePageSize));
  const safePage = Math.min(Math.max(1, Math.floor(page)), totalPages);
  const start = (safePage - 1) * safePageSize;

  return {
    items: sorted.slice(start, start + safePageSize).map((report) => toReport(report, viewer)),
    total,
    page: safePage,
    pageSize: safePageSize,
    totalPages,
  };
};

/** Returns the most recently created reports (used by the dashboards). */
export const getRecentReports = async (
  viewer: ReportViewer,
  limit = 5,
  scope: ReportScope = 'all',
): Promise<Report[]> => {
  await simulateLatency();

  const scoped = reportsStore.filter(
    (report) => scope === 'all' || report.reporterId === viewer.id,
  );
  const sorted = [...scoped].sort((a, b) => compareReports(b, a, 'createdAt'));

  return sorted.slice(0, Math.max(1, Math.floor(limit))).map((report) => toReport(report, viewer));
};

/** Returns a single report by its internal id. Throws NOT_FOUND if missing. */
export const getReportById = async (viewer: ReportViewer, reportId: string): Promise<Report> => {
  await simulateLatency();

  return toReport(findStoredReport(reportId), viewer);
};

/**
 * Returns the numbers for the dashboard stat cards.
 * `open` counts pending, under review and in progress reports.
 * `urgent` counts urgent-priority reports that are still open.
 */
export const getReportStats = async (
  viewer: ReportViewer,
  scope: ReportScope = 'all',
): Promise<ReportStats> => {
  await simulateLatency();

  const scoped = reportsStore.filter(
    (report) => scope === 'all' || report.reporterId === viewer.id,
  );

  const countByStatus = (status: ReportStatus): number =>
    scoped.filter((report) => report.status === status).length;

  const resolvedReports = scoped.filter(
    (report) => report.status === 'resolved' && report.resolvedAt !== null,
  );

  const totalResolutionMs = resolvedReports.reduce(
    (sum, report) => sum + (Date.parse(report.resolvedAt as string) - Date.parse(report.createdAt)),
    0,
  );

  const averageResolutionHours =
    resolvedReports.length > 0
      ? Math.round((totalResolutionMs / resolvedReports.length / 3_600_000) * 10) / 10
      : null;

  return {
    total: scoped.length,
    pending: countByStatus('pending'),
    underReview: countByStatus('under_review'),
    inProgress: countByStatus('in_progress'),
    resolved: resolvedReports.length,
    rejected: countByStatus('rejected'),
    open: scoped.filter((report) => isOpenStatus(report.status)).length,
    urgent: scoped.filter((report) => report.priority === 'urgent' && isOpenStatus(report.status))
      .length,
    averageResolutionHours,
  };
};

/** Technicians a report can be assigned to. Facilities managers only. */
export const getAssignableTechnicians = async (viewer: ReportViewer): Promise<AssigneeOption[]> => {
  await simulateLatency();
  assertManager(viewer);

  return Array.from(knownUsers.values())
    .filter((user) => user.role === 'technician')
    .sort((a, b) => a.fullName.localeCompare(b.fullName))
    .map((user) => ({ id: user.id, fullName: user.fullName, role: user.role }));
};

/* ------------------------------------------------------------------ */
/* Public API: writing                                                 */
/* ------------------------------------------------------------------ */

/** Who a new report belongs to and who is recorded as the actor of its first timeline entry. */
interface NewReportOwner {
  reporterId: string | null;
  actorId: string;
  isAnonymous: boolean;
  claim: StoredGuestClaim | null;
}

interface NewReportFields {
  title: string;
  description: string;
  category: StoredReport['category'];
  priority: StoredReport['priority'];
  location: StoredReport['location'];
  attachments: ReportAttachment[];
  createdMessage: string;
}

/** Adds a new Pending report, always untriaged, to the in-memory table. */
const insertNewReport = (fields: NewReportFields, owner: NewReportOwner): StoredReport => {
  const now = new Date();
  const nowIso = now.toISOString();
  const reportId = `rep-${Date.now()}`;

  const stored: StoredReport = {
    id: reportId,
    referenceNumber: buildNextReferenceNumber(now.getFullYear()),
    title: fields.title,
    description: fields.description,
    category: fields.category,
    status: 'pending',
    priority: fields.priority,
    location: fields.location,
    attachments: fields.attachments,
    reporterId: owner.reporterId,
    isAnonymous: owner.isAnonymous,
    isTriaged: false,
    claim: owner.claim,
    assigneeId: null,
    timeline: [
      {
        id: `tl-${reportId}-1`,
        type: 'created',
        title: 'Ticket submitted',
        message: fields.createdMessage,
        status: 'pending',
        createdAt: nowIso,
        actorId: owner.actorId,
      },
    ],
    comments: [],
    rejectionReason: null,
    createdAt: nowIso,
    updatedAt: nowIso,
    resolvedAt: null,
  };

  reportsStore = [stored, ...reportsStore];
  return stored;
};

const readAttachments = async (input: CreateReportInput): Promise<ReportAttachment[]> => {
  const nowIso = new Date().toISOString();

  try {
    return await Promise.all(
      input.images.map(
        async (image): Promise<ReportAttachment> => ({
          id: `att-${image.id}`,
          fileName: image.file.name,
          url: await readFileAsDataUrl(image.file),
          mimeType: image.file.type,
          sizeBytes: image.file.size,
          uploadedAt: nowIso,
        }),
      ),
    );
  } catch {
    throw createServiceError('UNKNOWN', 'One of the images could not be processed. Try again.');
  }
};

const assertValidCreateInput = (input: CreateReportInput): void => {
  const fieldErrors = validateCreateReportInput(input);
  if (Object.keys(fieldErrors).length > 0) {
    throw createServiceError(
      'VALIDATION_ERROR',
      'Please fix the highlighted fields and try again.',
      fieldErrors,
    );
  }
};

const toFullReportFields = (input: CreateReportInput, attachments: ReportAttachment[]): NewReportFields => ({
  title: input.title.trim(),
  description: input.description.trim(),
  category: input.category,
  priority: input.priority,
  location: {
    buildingId: input.location.buildingId,
    floor: input.location.floor,
    room: input.location.room.trim(),
  },
  attachments,
  createdMessage: 'Issue ticket was registered in the EngiCare portal.',
});

/**
 * Creates a new report on behalf of the viewer.
 * Throws VALIDATION_ERROR with `fieldErrors` when the payload is invalid.
 */
export const createReport = async (
  viewer: ReportViewer,
  input: CreateReportInput,
): Promise<Report> => {
  await simulateLatency();
  assertValidCreateInput(input);

  rememberUser(viewer);

  const attachments = await readAttachments(input);
  const stored = insertNewReport(toFullReportFields(input, attachments), {
    reporterId: viewer.id,
    actorId: viewer.id,
    isAnonymous: false,
    claim: null,
  });

  return toReport(stored, viewer);
};

/* ------------------------------------------------------------------ */
/* Public API: guest reporting                                         */
/* ------------------------------------------------------------------ */

/** Builds the guest ownership data (token hash, expiry, claim state) and the token to hand to the guest. */
const issueGuestClaim = async (): Promise<{ token: string; owner: NewReportOwner }> => {
  const token = generateClaimToken();

  return {
    token,
    owner: {
      reporterId: null,
      actorId: GUEST_ACTOR_ID,
      isAnonymous: true,
      claim: {
        tokenHash: await hashToken(token),
        expiresAt: new Date(Date.now() + GUEST_CLAIM_TTL_MS).toISOString(),
        claimedAt: null,
        claimedById: null,
      },
    },
  };
};

/**
 * Accepts a full report from a signed-out guest. The report is anonymous, goes to
 * the admin queue, and is subject to the guest rate limit (RATE_LIMITED).
 * The returned claim token lets the guest link it to an account after signing in.
 */
export const createGuestReport = async (input: CreateReportInput): Promise<GuestSubmissionResult> => {
  await simulateLatency();
  assertValidCreateInput(input);
  assertGuestWithinLimit();

  const attachments = await readAttachments(input);
  const { token, owner } = await issueGuestClaim();
  const stored = insertNewReport(toFullReportFields(input, attachments), owner);

  recordGuestSubmission();
  return { report: toReport(stored, GUEST_VIEWER), claimToken: token };
};

/* ------------------------------------------------------------------ */
/* Public API: Quick Report                                            */
/* ------------------------------------------------------------------ */

/** Validates the Quick Report form. Keys: whatsWrong, where. Returns an empty object when valid. */
export const validateQuickReportInput = (input: QuickReportInput): Partial<Record<string, string>> => {
  const errors: Partial<Record<string, string>> = {};
  const rules = REPORT_VALIDATION;

  const whatsWrong = input.whatsWrong.trim();
  if (whatsWrong.length < rules.QUICK_WHAT_MIN_LENGTH) {
    errors.whatsWrong = `Describe the problem in at least ${rules.QUICK_WHAT_MIN_LENGTH} characters.`;
  } else if (whatsWrong.length > rules.QUICK_WHAT_MAX_LENGTH) {
    errors.whatsWrong = `Keep it to ${rules.QUICK_WHAT_MAX_LENGTH} characters or fewer.`;
  }

  const where = input.where.trim();
  if (where.length < rules.QUICK_WHERE_MIN_LENGTH) {
    errors.where = 'Tell us where it is.';
  } else if (where.length > rules.QUICK_WHERE_MAX_LENGTH) {
    errors.where = `Keep it to ${rules.QUICK_WHERE_MAX_LENGTH} characters or fewer.`;
  }

  return errors;
};

const assertValidQuickInput = (input: QuickReportInput): void => {
  const fieldErrors = validateQuickReportInput(input);
  if (Object.keys(fieldErrors).length > 0) {
    throw createServiceError(
      'VALIDATION_ERROR',
      'Please fix the highlighted fields and try again.',
      fieldErrors,
    );
  }
};

const QUICK_TITLE_MAX_LENGTH = 80;

/** A Quick Report has no title field, so the title is the start of what is wrong. */
const deriveQuickTitle = (whatsWrong: string): string => {
  const firstLine = whatsWrong.trim().split(/\r?\n/)[0] ?? '';
  return firstLine.length <= QUICK_TITLE_MAX_LENGTH
    ? firstLine
    : `${firstLine.slice(0, QUICK_TITLE_MAX_LENGTH - 1).trimEnd()}…`;
};

/** Category and priority stay empty: an administrator fills them in during triage. */
const toQuickReportFields = (input: QuickReportInput): NewReportFields => ({
  title: deriveQuickTitle(input.whatsWrong),
  description: input.whatsWrong.trim(),
  category: null,
  priority: null,
  location: { buildingId: null, floor: null, room: input.where.trim() },
  attachments: [],
  createdMessage: 'Quick report was registered in the EngiCare portal.',
});

/** Creates a Quick Report for a signed-in user. It goes to the same admin queue as a full report. */
export const createQuickReport = async (
  viewer: ReportViewer,
  input: QuickReportInput,
): Promise<Report> => {
  await simulateLatency();
  assertValidQuickInput(input);

  rememberUser(viewer);

  const stored = insertNewReport(toQuickReportFields(input), {
    reporterId: viewer.id,
    actorId: viewer.id,
    isAnonymous: false,
    claim: null,
  });

  return toReport(stored, viewer);
};

/** Creates an anonymous Quick Report for a signed-out guest. Subject to the guest rate limit. */
export const createGuestQuickReport = async (
  input: QuickReportInput,
): Promise<GuestSubmissionResult> => {
  await simulateLatency();
  assertValidQuickInput(input);
  assertGuestWithinLimit();

  const { token, owner } = await issueGuestClaim();
  const stored = insertNewReport(toQuickReportFields(input), owner);

  recordGuestSubmission();
  return { report: toReport(stored, GUEST_VIEWER), claimToken: token };
};

/**
 * Links a guest report to the signed-in account, using the token the guest received.
 * The token is private, expires, and works once. The report keeps its anonymous
 * display for everyone else. Only student, faculty and staff accounts can claim.
 */
export const claimGuestReport = async (
  viewer: ReportViewer,
  input: ClaimGuestReportInput,
): Promise<Report> => {
  await simulateLatency();

  if (canManageReports(viewer)) {
    throw forbiddenError('Only student, faculty and staff accounts can track a report.');
  }

  const current = findStoredReport(input.reportId);
  const claim = current.claim;
  const invalid = forbiddenError('This link is not valid for this report.');

  if (claim === null || input.token.length === 0) throw invalid;
  if (claim.tokenHash !== (await hashToken(input.token))) throw invalid;

  if (claim.claimedAt !== null) {
    throw forbiddenError('This report was already linked to an account.');
  }
  if (Date.parse(claim.expiresAt) <= Date.now()) {
    throw forbiddenError('The link to track this report has expired.');
  }

  rememberUser(viewer);

  const updated: StoredReport = {
    ...current,
    reporterId: viewer.id,
    claim: { ...claim, claimedAt: new Date().toISOString(), claimedById: viewer.id },
  };

  replaceStoredReport(updated);
  return toReport(updated, viewer);
};

/* ------------------------------------------------------------------ */
/* Public API: recently resolved issues (public, no viewer)            */
/* ------------------------------------------------------------------ */

/**
 * A summary that is safe to publish. It is built only from the category and the
 * building, so it can never contain the reporter, comments, photos, the report's
 * free text or the resolution note.
 */
const buildPublicSummary = (stored: StoredReport): string => {
  const subject = stored.category === null ? 'Reported issue' : `${CATEGORY_LABELS[stored.category]} issue`;
  const place =
    stored.location.buildingId === null ? '' : ` in the ${BUILDING_LABELS[stored.location.buildingId]}`;
  return `${subject}${place} was fixed and closed.`;
};

/** The newest resolved issues, newest first. Needs no account and returns no private details. */
export const getRecentlyResolved = async (limit = 5): Promise<PublicResolvedIssue[]> => {
  await simulateLatency();

  return reportsStore
    .filter((report) => report.status === 'resolved' && report.resolvedAt !== null)
    .sort((a, b) => Date.parse(b.resolvedAt as string) - Date.parse(a.resolvedAt as string))
    .slice(0, Math.max(1, Math.floor(limit)))
    .map((report) => ({
      id: report.id,
      summary: buildPublicSummary(report),
      resolvedAt: report.resolvedAt as string,
    }));
};

/* ------------------------------------------------------------------ */
/* Public API: admin triage                                            */
/* ------------------------------------------------------------------ */

/**
 * Confirms the category and priority of a report and optionally assigns a technician.
 * Administrators only. Every change is recorded in the timeline.
 */
export const triageReport = async (
  viewer: ReportViewer,
  input: TriageReportInput,
): Promise<Report> => {
  await simulateLatency();
  assertAdmin(viewer);

  const fieldErrors: Partial<Record<string, string>> = {};
  if (!isReportCategory(input.category)) fieldErrors.category = 'Select a category.';
  if (!isReportPriority(input.priority)) fieldErrors.priority = 'Select a priority.';

  const technician = input.assigneeId === null ? undefined : knownUsers.get(input.assigneeId);
  if (input.assigneeId !== null && (!technician || technician.role !== 'technician')) {
    fieldErrors.assigneeId = 'Choose a technician from the list.';
  }

  if (Object.keys(fieldErrors).length > 0) {
    throw createServiceError(
      'VALIDATION_ERROR',
      'Please fix the highlighted fields and try again.',
      fieldErrors,
    );
  }

  const current = findStoredReport(input.reportId);
  rememberUser(viewer);

  const nowIso = new Date().toISOString();
  const stamp = Date.now();

  const timelineEntries: StoredTimelineEntry[] = [
    {
      id: `tl-${current.id}-${stamp}-triage`,
      type: 'triaged',
      title: 'Triage completed',
      message: `Category: ${CATEGORY_LABELS[input.category]}. Priority: ${PRIORITY_LABELS[input.priority]}.`,
      createdAt: nowIso,
      actorId: viewer.id,
    },
  ];

  if (technician && current.assigneeId !== technician.id) {
    timelineEntries.push({
      id: `tl-${current.id}-${stamp}-assign`,
      type: 'assigned',
      title: 'Assigned to technician',
      message: `Assigned to ${technician.fullName}.`,
      createdAt: nowIso,
      actorId: viewer.id,
    });
  }

  const updated: StoredReport = {
    ...current,
    category: input.category,
    priority: input.priority,
    isTriaged: true,
    assigneeId: technician ? technician.id : current.assigneeId,
    timeline: [...current.timeline, ...timelineEntries],
    updatedAt: nowIso,
  };

  replaceStoredReport(updated);
  return toReport(updated, viewer);
};

/**
 * Changes the status of a report and adds an entry to its timeline.
 * Facilities managers only. Only the transitions listed in STATUS_TRANSITIONS
 * are allowed, and resolving or rejecting a report requires a written note.
 */
export const updateReportStatus = async (
  viewer: ReportViewer,
  input: UpdateReportStatusInput,
): Promise<Report> => {
  await simulateLatency();
  assertManager(viewer);

  if (!isReportStatus(input.status)) {
    throw createServiceError('VALIDATION_ERROR', 'The selected status is not valid.', {
      status: 'Select a valid status.',
    });
  }

  const current = findStoredReport(input.reportId);

  if (current.status === input.status) {
    throw createServiceError(
      'VALIDATION_ERROR',
      `This report is already marked as ${STATUS_LABELS[input.status]}.`,
      { status: 'Choose a different status.' },
    );
  }

  if (!STATUS_TRANSITIONS[current.status].includes(input.status)) {
    throw createServiceError(
      'VALIDATION_ERROR',
      `A report that is ${STATUS_LABELS[current.status]} can’t be moved to ${STATUS_LABELS[input.status]}.`,
      { status: 'This change is not allowed from the current status.' },
    );
  }

  const note = input.note?.trim() ?? '';

  if (note.length > REPORT_VALIDATION.NOTE_MAX_LENGTH) {
    throw createServiceError('VALIDATION_ERROR', 'The note is too long.', {
      note: `The note must be ${REPORT_VALIDATION.NOTE_MAX_LENGTH} characters or fewer.`,
    });
  }

  if (STATUSES_REQUIRING_NOTE.includes(input.status) && note.length === 0) {
    const isResolving = input.status === 'resolved';
    throw createServiceError(
      'VALIDATION_ERROR',
      isResolving ? 'A resolution note is required to resolve a report.' : 'A reason is required for this status.',
      {
        note: isResolving
          ? 'Write a short note about what was done, so the reporter knows how it was fixed.'
          : 'Write the reason so the reporter understands the decision.',
      },
    );
  }

  rememberUser(viewer);

  const nowIso = new Date().toISOString();
  const isResolved = input.status === 'resolved';
  const isRejected = input.status === 'rejected';

  const entry: StoredTimelineEntry = {
    id: `tl-${current.id}-${Date.now()}`,
    type: isResolved ? 'resolved' : isRejected ? 'rejected' : 'status_changed',
    title: `Status updated to: ${STATUS_LABELS[input.status]}`,
    message: note.length > 0 ? note : STATUS_DESCRIPTIONS[input.status],
    status: input.status,
    createdAt: nowIso,
    actorId: viewer.id,
  };

  const updated: StoredReport = {
    ...current,
    status: input.status,
    timeline: [...current.timeline, entry],
    rejectionReason: isRejected ? note : null,
    resolvedAt: isResolved ? nowIso : null,
    updatedAt: nowIso,
  };

  replaceStoredReport(updated);
  return toReport(updated, viewer);
};

/**
 * Assigns a report to a technician, or removes the assignment when
 * `assigneeId` is null. Facilities managers only.
 */
export const assignReport = async (
  viewer: ReportViewer,
  input: AssignReportInput,
): Promise<Report> => {
  await simulateLatency();
  assertManager(viewer);

  const current = findStoredReport(input.reportId);
  const nowIso = new Date().toISOString();

  let entry: StoredTimelineEntry;

  if (input.assigneeId === null) {
    if (current.assigneeId === null) {
      throw createServiceError('VALIDATION_ERROR', 'This report has no technician assigned.', {
        assigneeId: 'There is no assignment to remove.',
      });
    }

    entry = {
      id: `tl-${current.id}-${Date.now()}`,
      type: 'assigned',
      title: 'Technician unassigned',
      message: 'The technician was removed from this report.',
      createdAt: nowIso,
      actorId: viewer.id,
    };
  } else {
    const technician = knownUsers.get(input.assigneeId);

    if (!technician || technician.role !== 'technician') {
      throw createServiceError('VALIDATION_ERROR', 'Choose a technician from the list.', {
        assigneeId: 'Choose a technician from the list.',
      });
    }

    if (current.assigneeId === technician.id) {
      throw createServiceError(
        'VALIDATION_ERROR',
        `This report is already assigned to ${technician.fullName}.`,
        { assigneeId: 'Choose a different technician.' },
      );
    }

    entry = {
      id: `tl-${current.id}-${Date.now()}`,
      type: 'assigned',
      title: 'Assigned to technician',
      message: `Assigned to ${technician.fullName}.`,
      createdAt: nowIso,
      actorId: viewer.id,
    };
  }

  rememberUser(viewer);

  const updated: StoredReport = {
    ...current,
    assigneeId: input.assigneeId,
    timeline: [...current.timeline, entry],
    updatedAt: nowIso,
  };

  replaceStoredReport(updated);
  return toReport(updated, viewer);
};

/**
 * Posts a comment under a report and returns the updated report.
 * Only the owner of the report and facilities managers may comment.
 */
export const addComment = async (viewer: ReportViewer, input: AddCommentInput): Promise<Report> => {
  await simulateLatency();

  const current = findStoredReport(input.reportId);

  if (current.reporterId !== viewer.id && !canManageReports(viewer)) {
    throw forbiddenError(
      'Only the person who submitted this report and the facilities team can comment.',
    );
  }

  const messageError = validateCommentMessage(input.message);
  if (messageError) {
    throw createServiceError('VALIDATION_ERROR', messageError, { message: messageError });
  }

  rememberUser(viewer);

  const nowIso = new Date().toISOString();

  const comment: StoredComment = {
    id: `cm-${current.id}-${Date.now()}`,
    reportId: current.id,
    authorId: viewer.id,
    message: input.message.trim(),
    createdAt: nowIso,
  };

  const updated: StoredReport = {
    ...current,
    comments: [...current.comments, comment],
    updatedAt: nowIso,
  };

  replaceStoredReport(updated);
  return toReport(updated, viewer);
};

/* ------------------------------------------------------------------ */
/* Service object (convenient single import for the UI)                */
/* ------------------------------------------------------------------ */

export const reportsService = {
  getReports,
  getRecentReports,
  getReportById,
  getReportStats,
  getAssignableTechnicians,
  getRecentlyResolved,
  createReport,
  createGuestReport,
  createQuickReport,
  createGuestQuickReport,
  claimGuestReport,
  triageReport,
  updateReportStatus,
  assignReport,
  addComment,
  validateCreateReportInput,
  validateQuickReportInput,
  validateCommentMessage,
  canCommentOnReport,
} as const;