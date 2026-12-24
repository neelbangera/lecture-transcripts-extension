/**
 * Shared extension-facing status vocabulary.
 *
 * These values deliberately mirror the Native Messaging contract in
 * TECHNICAL_PLAN.md.  Keep the display text here so the popup and page-facing
 * status cannot quietly grow separate vocabularies.
 */

export const QUEUE_STATUSES = [
  "queued",
  "uploading",
  "uploaded",
  "unchanged",
  "retryable_error",
  "permanent_conflict",
  "rejected_missing_identity",
  "rejected_ambiguous_metadata",
  "rejected_oversized",
  "rejected_queue_full",
  "rejected_invalid_hash",
  "rejected_unsafe_url",
  "rejected_unknown_field",
  "rejected_invalid_schema",
  "rejected_permission",
] as const;

export type QueueStatus = (typeof QUEUE_STATUSES)[number];

export const EXTENSION_LOCAL_STATUSES = [
  "rejected_handoff_full",
  "not_ready",
  "waiting_for_uploader",
] as const;

export type ExtensionLocalStatus = (typeof EXTENSION_LOCAL_STATUSES)[number];

export const AUTH_STATES = [
  "not_connected",
  "authorizing",
  "connected",
  "reauthorization_required",
  "target_repository_unavailable",
  "protocol_mismatch",
] as const;

export type AuthState = (typeof AUTH_STATES)[number];

export const DRAIN_STATES = [
  "idle",
  "working",
  "waiting_for_backoff",
  "authorizing",
] as const;

export type DrainState = (typeof DRAIN_STATES)[number];

export const ERROR_CATEGORIES = [
  "protocol_mismatch",
  "invalid_message",
  "host_unavailable",
  "invalid_state",
  "not_connected",
  "reauthorization_required",
  "target_repository_unavailable",
  "internal",
  "ineligible_command",
  "rejected_missing_identity",
  "rejected_ambiguous_metadata",
  "rejected_oversized",
  "rejected_queue_full",
  "rejected_handoff_full",
  "rejected_invalid_hash",
  "rejected_unsafe_url",
  "rejected_unknown_field",
  "rejected_invalid_schema",
  "rejected_permission",
] as const;

export type ErrorCategory = (typeof ERROR_CATEGORIES)[number];

export type CountMap = Record<QueueStatus, number>;

export const EMPTY_COUNTS: CountMap = Object.freeze({
  queued: 0,
  uploading: 0,
  uploaded: 0,
  unchanged: 0,
  retryable_error: 0,
  permanent_conflict: 0,
  rejected_missing_identity: 0,
  rejected_ambiguous_metadata: 0,
  rejected_oversized: 0,
  rejected_queue_full: 0,
  rejected_invalid_hash: 0,
  rejected_unsafe_url: 0,
  rejected_unknown_field: 0,
  rejected_invalid_schema: 0,
  rejected_permission: 0,
});

export type RemoteFileKind =
  | "file"
  | "directory"
  | "symlink"
  | "submodule"
  | "malformed"
  | "missing";

export interface JobSummary {
  jobId: number;
  lectureKey: string;
  contentHash: string;
  status: QueueStatus;
  attemptCount: number;
  nextAttemptAt: string | null;
  updatedAt: string | null;
  targetPath: string;
  lastErrorCategory: string | null;
  lastErrorHttpStatus: number | null;
  remoteContentHash: string | null;
  remoteFileKind: RemoteFileKind | null;
  /**
   * Capture display metadata echoed so the popup can name a row for a student
   * instead of printing its `lectureKey`. Neither field is identity: they are
   * absent for older rows and the UI synthesizes `Lecture N` when `displayTitle`
   * is null.
   */
  lectureDate: string | null;
  displayTitle: string | null;
}

export interface AuthorizationStatus {
  userCode: string | null;
  verificationUri: string | null;
  verificationUriComplete: string | null;
  expiresAt: string | null;
}

export interface UploaderStatus {
  type: "status";
  protocolVersion: 1;
  requestId: string | null;
  extensionVersion: string;
  uploaderVersion: string;
  authState: AuthState;
  authorization: AuthorizationStatus;
  drainState: DrainState;
  counts: CountMap;
  jobs: JobSummary[];
  nextBeforeJobId: number | null;
}

export interface OverflowNotice {
  lectureKey: string;
  lectureDate: string;
  capturedAt: string;
  reason:
    | "rejected_handoff_full"
    | "rejected_queue_full"
    | "rejected_duplicate_terminal"
    | "rejected_invalid_schema"
    | "rejected_oversized"
    | "rejected_invalid_hash"
    | "rejected_unsafe_url"
    | "rejected_unknown_field"
    | "rejected_permission"
    | "stale_derived_identity";
  /**
   * The superseded derived identity for a lagging-title correction. Present
   * only on `stale_derived_identity` notices so the owner can delete the
   * stale remote path manually; the system never deletes a remote file.
   */
  staleLectureKey?: string;
  /**
   * The capture's human topic, or null when the title carried none. Display
   * only: never an identity field.
   */
  displayTitle?: string | null;
}

export interface DestinationSummary {
  owner: string;
  repo: string;
  branch: string;
  repositoryId: number | null;
  writeTimestamped: boolean;
  appInstallUrl: string;
  authPurpose?: "discovery" | "publish" | null;
}

export interface ExtensionSnapshot {
  uploader: UploaderStatus | null;
  pendingHandoffs: number;
  overflowNotices: OverflowNotice[];
  lastOutcome: LastOutcome | null;
  updatedAt: string;
  destination?: DestinationSummary | null;
  /** Where transcripts go. Absent from backends that only know GitHub. */
  save?: SaveSummary | null;
}

export interface SaveSummary {
  mode: "github" | "local" | "both";
  writeTimestamped: boolean;
  /** Folder inside Downloads, such as "Lecture Transcripts". */
  localFolder: string;
}

export interface LastOutcome {
  status: string;
  lectureKey: string | null;
  contentHash: string | null;
  message: string;
  action: "none" | "retry_existing" | "discard_existing_then_recapture";
  at: string;
}

const LABELS: Record<string, string> = {
  queued: "Queued for upload",
  already_queued: "Already queued for upload",
  uploading: "Uploading",
  uploaded: "Uploaded",
  unchanged: "Already uploaded; unchanged",
  discarded: "Discarded locally",
  reset: "GitHub connection reset; queued jobs kept",
  destination_reset: "Handoff state cleared for a new repository",
  capture_paused_required: "Turn off Automatic capture first",
  retryable_error: "Temporary error; will retry",
  permanent_conflict: "Conflict — manual review needed",
  rejected_duplicate_terminal: "Rejected — an existing terminal job covers this lecture",
  rejected_missing_identity: "Rejected — missing lecture identity",
  rejected_ambiguous_metadata: "Rejected — ambiguous lecture metadata",
  rejected_oversized: "Rejected — transcript is too large",
  rejected_queue_full: "Rejected — uploader queue is full",
  rejected_handoff_full: "Rejected — pending handoff is full",
  rejected_invalid_hash: "Rejected — invalid transcript hash",
  rejected_unsafe_url: "Rejected — unsafe source URL",
  rejected_unknown_field: "Rejected — unknown field",
  rejected_invalid_schema: "Rejected — invalid job schema",
  rejected_permission: "Rejected — GitHub permission denied",
  stale_derived_identity: "Stale derived identity — review the superseded path",
  not_ready: "Transcript is not ready yet",
  skipped_section: "Skipped — not the preferred discussion section",
  waiting_for_uploader: "Waiting for local uploader",
  not_connected: "GitHub is not connected",
  authorizing: "Finish GitHub authorization",
  connected: "GitHub connected",
  reauthorization_required: "Reconnect GitHub",
  target_repository_unavailable: "Target repository is unavailable",
  protocol_mismatch: "Extension and uploader versions are incompatible",
  host_unavailable: "Local uploader is unavailable",
  invalid_message: "Uploader rejected an invalid message",
  invalid_state: "Uploader is in an invalid state",
  ineligible_command: "That action is not available for this job",
  internal: "Local uploader error",
};

export function statusLabel(status: string): string {
  return LABELS[status] ?? "Unknown status";
}

/** Like `statusLabel`, but "Saved" rather than "Uploaded" when nothing goes to GitHub. */
export function jobStatusLabel(status: string, mode: SaveSummary["mode"] | undefined): string {
  if (mode === "local") {
    if (status === "uploaded") return "Saved";
    if (status === "unchanged") return "Already saved; unchanged";
    if (status === "uploading") return "Saving";
  }
  return statusLabel(status);
}

/** The three states a screen reader should hear from a device-flow countdown. */
export type ExpiryMilestone = "ready" | "under-a-minute" | "expired";

export function expiryMilestone(
  expiresAt: string | null,
  nowMs: number,
): ExpiryMilestone {
  if (!expiresAt) return "ready";
  const remainingMs = Date.parse(expiresAt) - nowMs;
  if (!Number.isFinite(remainingMs)) return "ready";
  if (remainingMs <= 0) return "expired";
  return remainingMs <= 60_000 ? "under-a-minute" : "ready";
}

export const EXPIRY_MILESTONE_ANNOUNCEMENTS: Record<ExpiryMilestone, string> = {
  ready: "Waiting for approval on GitHub.",
  "under-a-minute": "Less than one minute remaining to approve.",
  expired: "The code expired.",
};

/**
 * Compact UTC readout for overflow metadata: `2026-09-21T18:02:00Z` becomes
 * `2026-09-21 18:02`. An unparseable stamp is returned unchanged rather than
 * hidden, so a bad value stays inspectable.
 */
export function formatCapturedAt(capturedAt: string): string {
  const match = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2}):\d{2}Z$/.exec(capturedAt);
  return match ? `${match[1]} ${match[2]}` : capturedAt;
}

const MONTHS = [
  "Jan", "Feb", "Mar", "Apr", "May", "Jun",
  "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
];

/** `2026-09-08` becomes `Sep 8, 2026`; anything unparseable passes through. */
export function formatLectureDate(lectureDate: string | null): string {
  if (!lectureDate) return "";
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(lectureDate);
  if (!match) return lectureDate;
  const month = MONTHS[Number(match[2]) - 1];
  if (!month) return lectureDate;
  return `${month} ${Number(match[3])}, ${match[1]}`;
}

/** Extract `003` from a `lectureKey` or `targetPath`, else null. */
function numberFromReference(reference: string): number | null {
  const match = /(\d{3})$/.exec(reference.replace(/\.[a-z]+$/, ""));
  if (!match) return null;
  const value = Number(match[1]);
  return Number.isInteger(value) && value >= 1 && value <= 999 ? value : null;
}

/**
 * The student-facing row headline: the capture's topic when it has one, and
 * the resolved identity (`Lecture 6` / `Discussion 2`) when the title was a
 * lag form with no topic. Never prints the lectureKey.
 */
export function displayTitleFor(
  kind: "lecture" | "discussion",
  lectureNumber: number,
  displayTitle: string | null | undefined,
): string {
  const topic = (displayTitle ?? "").trim();
  const noun = kind === "discussion" ? "Discussion" : "Lecture";
  return topic === "" ? `${noun} ${lectureNumber}` : topic;
}

/**
 * Read the kind and number back out of a queue row. `targetPath` is
 * authoritative for the path (`eecs484/discussions/003.md` is a discussion)
 * and `lectureKey` is the fallback number source.
 */
export function identityFromSummary(job: JobSummary): {
  kind: "lecture" | "discussion";
  lectureNumber: number;
} {
  const kind = job.targetPath.includes("/discussions/") ? "discussion" : "lecture";
  const lectureNumber = numberFromReference(job.lectureKey) ?? numberFromReference(job.targetPath) ?? 1;
  return { kind, lectureNumber };
}

export function errorLabel(category: string): string {
  return LABELS[category] ?? statusLabel(category);
}

export function isQueueStatus(value: unknown): value is QueueStatus {
  return typeof value === "string" && (QUEUE_STATUSES as readonly string[]).includes(value);
}

export function isAuthState(value: unknown): value is AuthState {
  return typeof value === "string" && (AUTH_STATES as readonly string[]).includes(value);
}

export function isDrainState(value: unknown): value is DrainState {
  return typeof value === "string" && (DRAIN_STATES as readonly string[]).includes(value);
}

export function isErrorCategory(value: unknown): value is ErrorCategory {
  return typeof value === "string" && (ERROR_CATEGORIES as readonly string[]).includes(value);
}

export function cloneCounts(counts: CountMap | undefined): CountMap {
  return { ...EMPTY_COUNTS, ...(counts ?? {}) };
}

