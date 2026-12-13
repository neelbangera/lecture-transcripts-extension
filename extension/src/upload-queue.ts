/**
 * Durable upload queue persisted in `chrome.storage.local`.
 *
 * Ports `uploader/internal/queue/store.go` and `uploader/internal/retry/backoff.go`
 * so the pure browser extension preserves the exact queue semantics:
 * - Lectures dedupe on `(kind, lectureKey, contentHash)`.
 * - Discussions dedupe on `(kind, lectureKey)` (first capture wins).
 * - Duplicate against a rejected row returns `duplicate_terminal` with
 *   `retry_existing` (for `rejected_permission`) or `discard_existing_then_recapture`.
 * - Bounded to 500 jobs and 100 MiB serialized job JSON; 7-day pruning of
 *   `uploaded`/`unchanged` rows when limits are exceeded.
 * - 10-minute stale lease recovery and capped jittered retry backoff
 *   (`5s, 30s, 2m, 10m, 1h` ±20%).
 */

import type { CourseConfig } from "./course-config";
import { loadCourseMappings } from "./course-storage";
import {
  EMPTY_COUNTS,
  type CountMap,
  type JobSummary,
  type QueueStatus,
  type RemoteFileKind,
} from "./status";
import {
  deriveStableLecturePath,
  deriveTimestampedLecturePath,
  validateTranscriptJob,
  type TranscriptJob,
} from "./transcript-job";

export const UPLOAD_QUEUE_STORAGE_KEY = "lectureTranscriptsUploadQueue";
export const QUEUE_MAX_JOBS = 500;
export const QUEUE_MAX_BYTES = 100 * 1024 * 1024;
export const QUEUE_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
export const UPLOAD_LEASE_MS = 10 * 60 * 1000;
export const BACKOFF_SCHEDULE_MS = [
  5_000,
  30_000,
  2 * 60_000,
  10 * 60_000,
  60 * 60_000,
] as const;
export const BACKOFF_JITTER_FRACTION = 0.2;

export interface QueueStorageArea {
  get(keys?: string | string[] | null): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
}

export interface QueuedJobRecord {
  jobId: number;
  kind: "lecture" | "discussion";
  lectureKey: string;
  contentHash: string;
  payload: TranscriptJob;
  payloadBytes: number;
  status: QueueStatus;
  attemptCount: number;
  nextAttemptAt: string | null;
  leaseStartedAt: string | null;
  createdAt: string;
  updatedAt: string;
  lastErrorCategory: string | null;
  lastErrorHttpStatus: number | null;
  remoteContentHash: string | null;
  remoteFileKind: RemoteFileKind | null;
}

interface PersistedQueue {
  nextId: number;
  jobs: QueuedJobRecord[];
}

export type EnqueueResult =
  | { outcome: "queued"; jobId: number; existingStatus: "queued" }
  | { outcome: "duplicate"; jobId: number; existingStatus: QueueStatus }
  | {
      outcome: "duplicate_terminal";
      jobId: number;
      existingStatus: QueueStatus;
      action: "retry_existing" | "discard_existing_then_recapture";
    }
  | { outcome: "rejected_queue_full" }
  | { outcome: "rejected_validation"; code: QueueStatus };

function defaultQueueStorageArea(): QueueStorageArea {
  const chromeApi = (
    globalThis as { chrome?: { storage?: { local?: QueueStorageArea } } }
  ).chrome;
  if (!chromeApi?.storage?.local) {
    throw new Error("chrome.storage.local is unavailable");
  }
  return chromeApi.storage.local;
}

function formatUtcSeconds(ms: number): string {
  return new Date(Math.floor(ms / 1000) * 1000)
    .toISOString()
    .replace(/\.\d{3}Z$/, "Z");
}

function utf8Bytes(value: string): number {
  return new TextEncoder().encode(value).byteLength;
}

function isRejectionStatus(status: QueueStatus): boolean {
  return status.startsWith("rejected_");
}

export function computeBackoffDelayMs(
  attemptCount: number,
  randomSource: () => number = Math.random,
): number {
  const index = Math.min(Math.max(0, attemptCount), BACKOFF_SCHEDULE_MS.length - 1);
  const base = BACKOFF_SCHEDULE_MS[index];
  const factor = 1 - BACKOFF_JITTER_FRACTION + 2 * BACKOFF_JITTER_FRACTION * randomSource();
  return Math.max(1_000, Math.round(base * factor));
}

export function targetPathFor(job: TranscriptJob): string {
  return deriveStableLecturePath(job.kind, job.courseSlug, job.lectureNumber);
}

export function timestampedPathFor(job: TranscriptJob): string {
  return deriveTimestampedLecturePath(job.kind, job.courseSlug, job.lectureNumber);
}

export function toJobSummary(record: QueuedJobRecord): JobSummary {
  return {
    jobId: record.jobId,
    lectureKey: record.lectureKey,
    contentHash: record.contentHash,
    status: record.status,
    attemptCount: record.attemptCount,
    nextAttemptAt: record.nextAttemptAt,
    updatedAt: record.updatedAt,
    targetPath: targetPathFor(record.payload),
    lastErrorCategory: record.lastErrorCategory,
    lastErrorHttpStatus: record.lastErrorHttpStatus,
    remoteContentHash: record.remoteContentHash,
    remoteFileKind: record.remoteFileKind,
    lectureDate: record.payload.lectureDate || null,
    displayTitle: record.payload.displayTitle || null,
  };
}

function readPersistedQueue(value: unknown): PersistedQueue {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return { nextId: 1, jobs: [] };
  }
  const obj = value as Record<string, unknown>;
  const jobs = Array.isArray(obj.jobs) ? (obj.jobs as QueuedJobRecord[]) : [];
  const maxId = jobs.reduce((max, row) => (row.jobId > max ? row.jobId : max), 0);
  const nextId =
    typeof obj.nextId === "number" && Number.isSafeInteger(obj.nextId) && obj.nextId > maxId
      ? obj.nextId
      : maxId + 1;
  return { nextId, jobs };
}

export class UploadQueue {
  private operation: Promise<unknown> = Promise.resolve();

  constructor(private readonly area: QueueStorageArea = defaultQueueStorageArea()) {}

  async enqueue(
    job: TranscriptJob,
    nowMs: number = Date.now(),
    courseMappings?: readonly CourseConfig[],
  ): Promise<EnqueueResult> {
    const mappings = courseMappings ?? (await loadCourseMappings(this.area));
    const validated = validateTranscriptJob(job, mappings);
    if (!validated.valid) {
      return { outcome: "rejected_validation", code: validated.error.code };
    }
    const canonical = validated.job;
    const payloadBytes = utf8Bytes(JSON.stringify(canonical));

    return this.serial(async () => {
      const state = await this.read();
      const existing =
        canonical.kind === "discussion"
          ? state.jobs.find(
              (row) => row.kind === "discussion" && row.lectureKey === canonical.lectureKey,
            )
          : state.jobs.find(
              (row) =>
                row.kind === canonical.kind &&
                row.lectureKey === canonical.lectureKey &&
                row.contentHash === canonical.contentHash,
            );

      if (existing) {
        if (isRejectionStatus(existing.status)) {
          return {
            outcome: "duplicate_terminal",
            jobId: existing.jobId,
            existingStatus: existing.status,
            action:
              existing.status === "rejected_permission"
                ? "retry_existing"
                : "discard_existing_then_recapture",
          };
        }
        return {
          outcome: "duplicate",
          jobId: existing.jobId,
          existingStatus: existing.status,
        };
      }

      const totalBytes = state.jobs.reduce((sum, row) => sum + row.payloadBytes, 0);
      if (state.jobs.length + 1 > QUEUE_MAX_JOBS || totalBytes + payloadBytes > QUEUE_MAX_BYTES) {
        return { outcome: "rejected_queue_full" };
      }

      const nowIso = formatUtcSeconds(nowMs);
      const jobId = state.nextId;
      state.nextId += 1;
      state.jobs.push({
        jobId,
        kind: canonical.kind,
        lectureKey: canonical.lectureKey,
        contentHash: canonical.contentHash,
        payload: structuredClone(canonical),
        payloadBytes,
        status: "queued",
        attemptCount: 0,
        nextAttemptAt: null,
        leaseStartedAt: null,
        createdAt: nowIso,
        updatedAt: nowIso,
        lastErrorCategory: null,
        lastErrorHttpStatus: null,
        remoteContentHash: null,
        remoteFileKind: null,
      });
      await this.write(state);
      return { outcome: "queued", jobId, existingStatus: "queued" };
    });
  }

  async get(jobId: number): Promise<QueuedJobRecord | null> {
    const state = await this.read();
    const found = state.jobs.find((row) => row.jobId === jobId);
    return found ? structuredClone(found) : null;
  }

  async claimNext(nowMs: number = Date.now()): Promise<QueuedJobRecord | null> {
    return this.serial(async () => {
      const state = await this.read();
      const nowIso = formatUtcSeconds(nowMs);
      const candidates = state.jobs
        .filter(
          (row) =>
            row.status === "queued" &&
            (row.nextAttemptAt === null || row.nextAttemptAt <= nowIso),
        )
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.jobId - b.jobId);
      const next = candidates[0];
      if (!next) return null;
      next.status = "uploading";
      next.leaseStartedAt = nowIso;
      next.updatedAt = nowIso;
      await this.write(state);
      return structuredClone(next);
    });
  }

  async markUploaded(jobId: number, nowMs: number = Date.now()): Promise<void> {
    return this.serial(async () => {
      const state = await this.read();
      const row = state.jobs.find((item) => item.jobId === jobId && item.status === "uploading");
      if (!row) return;
      row.status = "uploaded";
      row.nextAttemptAt = null;
      row.leaseStartedAt = null;
      row.lastErrorCategory = null;
      row.lastErrorHttpStatus = null;
      row.updatedAt = formatUtcSeconds(nowMs);
      this.pruneInPlace(state, nowMs);
      await this.write(state);
    });
  }

  async markUnchanged(
    jobId: number,
    remoteHash: string,
    nowMs: number = Date.now(),
  ): Promise<void> {
    return this.serial(async () => {
      const state = await this.read();
      const row = state.jobs.find((item) => item.jobId === jobId && item.status === "uploading");
      if (!row) return;
      row.status = "unchanged";
      row.nextAttemptAt = null;
      row.leaseStartedAt = null;
      row.lastErrorCategory = null;
      row.lastErrorHttpStatus = null;
      row.remoteContentHash = remoteHash;
      row.remoteFileKind = "file";
      row.updatedAt = formatUtcSeconds(nowMs);
      this.pruneInPlace(state, nowMs);
      await this.write(state);
    });
  }

  async markRetryableError(
    jobId: number,
    category: string,
    httpStatus: number | null,
    nextAttemptAtMs: number,
    nowMs: number = Date.now(),
  ): Promise<void> {
    return this.serial(async () => {
      const state = await this.read();
      const row = state.jobs.find((item) => item.jobId === jobId && item.status === "uploading");
      if (!row) return;
      row.status = "retryable_error";
      row.attemptCount += 1;
      row.nextAttemptAt = formatUtcSeconds(nextAttemptAtMs);
      row.leaseStartedAt = null;
      row.lastErrorCategory = category;
      row.lastErrorHttpStatus = httpStatus;
      row.updatedAt = formatUtcSeconds(nowMs);
      await this.write(state);
    });
  }

  async markPermanentConflict(
    jobId: number,
    category: string,
    httpStatus: number | null,
    remoteHash: string | null,
    remoteKind: RemoteFileKind,
    nowMs: number = Date.now(),
  ): Promise<void> {
    return this.serial(async () => {
      const state = await this.read();
      const row = state.jobs.find((item) => item.jobId === jobId && item.status === "uploading");
      if (!row) return;
      row.status = "permanent_conflict";
      row.attemptCount += 1;
      row.nextAttemptAt = null;
      row.leaseStartedAt = null;
      row.lastErrorCategory = category;
      row.lastErrorHttpStatus = httpStatus;
      row.remoteContentHash = remoteHash;
      row.remoteFileKind = remoteKind;
      row.updatedAt = formatUtcSeconds(nowMs);
      await this.write(state);
    });
  }

  async markRejectedPermission(
    jobId: number,
    httpStatus: number | null,
    nowMs: number = Date.now(),
  ): Promise<void> {
    return this.serial(async () => {
      const state = await this.read();
      const row = state.jobs.find((item) => item.jobId === jobId && item.status === "uploading");
      if (!row) return;
      row.status = "rejected_permission";
      row.attemptCount += 1;
      row.nextAttemptAt = null;
      row.leaseStartedAt = null;
      row.lastErrorCategory = "rejected_permission";
      row.lastErrorHttpStatus = httpStatus;
      row.updatedAt = formatUtcSeconds(nowMs);
      await this.write(state);
    });
  }

  async promoteDueRetries(nowMs: number = Date.now()): Promise<number> {
    return this.serial(async () => {
      const state = await this.read();
      const nowIso = formatUtcSeconds(nowMs);
      let promoted = 0;
      for (const row of state.jobs) {
        if (
          row.status === "retryable_error" &&
          row.nextAttemptAt !== null &&
          row.nextAttemptAt <= nowIso
        ) {
          row.status = "queued";
          row.nextAttemptAt = null;
          row.updatedAt = nowIso;
          promoted += 1;
        }
      }
      if (promoted > 0) await this.write(state);
      return promoted;
    });
  }

  async recoverStaleLeases(
    nowMs: number = Date.now(),
    leaseMs: number = UPLOAD_LEASE_MS,
  ): Promise<number> {
    return this.serial(async () => {
      const state = await this.read();
      const cutoffIso = formatUtcSeconds(nowMs - leaseMs);
      const nowIso = formatUtcSeconds(nowMs);
      let recovered = 0;
      for (const row of state.jobs) {
        if (
          row.status === "uploading" &&
          (row.leaseStartedAt === null || row.leaseStartedAt <= cutoffIso)
        ) {
          row.status = "queued";
          row.leaseStartedAt = null;
          row.attemptCount += 1;
          row.updatedAt = nowIso;
          recovered += 1;
        }
      }
      if (recovered > 0) await this.write(state);
      return recovered;
    });
  }

  async retryJob(
    jobId: number,
    nowMs: number = Date.now(),
  ): Promise<{ ok: true; status: "queued" } | { ok: false; reason: "not_found" | "not_eligible"; currentStatus?: QueueStatus }> {
    return this.serial(async () => {
      const state = await this.read();
      const row = state.jobs.find((item) => item.jobId === jobId);
      if (!row) return { ok: false, reason: "not_found" };
      if (
        row.status !== "retryable_error" &&
        row.status !== "permanent_conflict" &&
        row.status !== "rejected_permission"
      ) {
        return { ok: false, reason: "not_eligible", currentStatus: row.status };
      }
      row.status = "queued";
      row.nextAttemptAt = null;
      row.leaseStartedAt = null;
      row.updatedAt = formatUtcSeconds(nowMs);
      await this.write(state);
      return { ok: true, status: "queued" };
    });
  }

  async discardJob(
    jobId: number,
  ): Promise<{ ok: true } | { ok: false; reason: "not_found" | "not_eligible"; currentStatus?: QueueStatus }> {
    return this.serial(async () => {
      const state = await this.read();
      const index = state.jobs.findIndex((item) => item.jobId === jobId);
      if (index < 0) return { ok: false, reason: "not_found" };
      const current = state.jobs[index].status;
      if (
        current !== "permanent_conflict" &&
        current !== "uploaded" &&
        current !== "unchanged" &&
        !isRejectionStatus(current)
      ) {
        return { ok: false, reason: "not_eligible", currentStatus: current };
      }
      state.jobs.splice(index, 1);
      await this.write(state);
      return { ok: true };
    });
  }

  async clearAll(): Promise<number> {
    return this.serial(async () => {
      const state = await this.read();
      const count = state.jobs.length;
      if (count === 0) return 0;
      state.jobs = [];
      await this.write(state);
      return count;
    });
  }

  async counts(): Promise<CountMap> {
    const state = await this.read();
    const counts: CountMap = { ...EMPTY_COUNTS };
    for (const row of state.jobs) {
      counts[row.status] = (counts[row.status] ?? 0) + 1;
    }
    return counts;
  }

  async hasDueRetry(nowMs: number = Date.now()): Promise<boolean> {
    const state = await this.read();
    const nowIso = formatUtcSeconds(nowMs);
    return state.jobs.some(
      (row) =>
        row.status === "retryable_error" &&
        row.nextAttemptAt !== null &&
        row.nextAttemptAt <= nowIso,
    );
  }

  async statusPage(
    beforeJobId?: number,
    limit = 50,
  ): Promise<{ jobs: JobSummary[]; nextBeforeJobId: number | null }> {
    const state = await this.read();
    const sorted = [...state.jobs]
      .filter((row) => beforeJobId === undefined || row.jobId < beforeJobId)
      .sort((a, b) => b.jobId - a.jobId);
    const slice = sorted.slice(0, limit);
    const hasMore = sorted.length > limit;
    const nextBeforeJobId = hasMore && slice.length > 0 ? slice[slice.length - 1].jobId : null;
    return {
      jobs: slice.map(toJobSummary),
      nextBeforeJobId,
    };
  }

  private pruneInPlace(state: PersistedQueue, nowMs: number): void {
    const cutoffIso = formatUtcSeconds(nowMs - QUEUE_RETENTION_MS);
    const overLimits = () => {
      const totalBytes = state.jobs.reduce((sum, row) => sum + row.payloadBytes, 0);
      return state.jobs.length > QUEUE_MAX_JOBS || totalBytes > QUEUE_MAX_BYTES;
    };
    if (!overLimits()) return;

    const candidates = state.jobs
      .filter(
        (row) =>
          (row.status === "uploaded" || row.status === "unchanged") &&
          row.updatedAt < cutoffIso,
      )
      .sort((a, b) => a.updatedAt.localeCompare(b.updatedAt) || a.jobId - b.jobId);

    for (const candidate of candidates) {
      if (!overLimits()) break;
      const idx = state.jobs.findIndex((row) => row.jobId === candidate.jobId);
      if (idx >= 0) state.jobs.splice(idx, 1);
    }
  }

  private async read(): Promise<PersistedQueue> {
    const result = await this.area.get(UPLOAD_QUEUE_STORAGE_KEY);
    return readPersistedQueue(result[UPLOAD_QUEUE_STORAGE_KEY]);
  }

  private async write(state: PersistedQueue): Promise<void> {
    await this.area.set({ [UPLOAD_QUEUE_STORAGE_KEY]: state });
  }

  private async serial<T>(fn: () => Promise<T>): Promise<T> {
    const prev = this.operation;
    let release!: () => void;
    this.operation = new Promise<void>((resolve) => {
      release = resolve;
    });
    await prev;
    try {
      return await fn();
    } finally {
      release();
    }
  }
}
