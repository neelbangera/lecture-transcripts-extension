/**
 * In-extension uploader backend.
 *
 * Replaces Native Messaging (`lecture-uploader` Go binary) with a pure
 * TypeScript implementation running directly in the Manifest V3 service worker:
 * - Implements the exact same `UploaderClient` interface that
 *   `BackgroundCoordinator` speaks (`connect`, `submitJob`, `statusRequest`,
 *   `retryJob`, `discardJob`, `reset`, `onStatus`).
 * - Owns the durable `UploadQueue`, `GitHubAuthManager`, write-once
 *   `GitHubClient`, and serial drain / Device Flow polling loop.
 * - Survives MV3 service-worker suspension: persisted queue + device
 *   transaction + `chrome.alarms` 1-minute drain ticks resume everything
 *   automatically.
 */

import { GitHubAuthError, GitHubAuthManager } from "./github-auth";
import { GitHubApiError, GitHubClient } from "./github-client";
import {
  DEFAULT_GITHUB_APP_CLIENT_ID,
  DEFAULT_GITHUB_APP_INSTALL_URL,
  EXPECTED_BRANCH,
  ExtensionCredentialStore,
  clearGitHubConfig,
  defaultGitHubStorageArea,
  loadGitHubConfig,
  parseRepositoryInput,
  saveGitHubConfig,
  validateClientId,
  type GitHubDestinationConfig,
  type GitHubStorageArea,
} from "./github-config";
import { renderPlainMarkdown, renderTimestampedMarkdown } from "./markdown";
import {
  MAX_STATUS_PAGE,
  PROTOCOL_VERSION,
  createRequestId,
  type AckResponse,
  type CommandResultResponse,
  type NativeTranscriptJob,
} from "./native-messaging";
import type {
  DestinationSummary,
  DrainState,
  ErrorCategory,
  QueueStatus,
  UploaderStatus,
} from "./status";
import {
  UploadQueue,
  computeBackoffDelayMs,
  targetPathFor,
  timestampedPathFor,
  type QueuedJobRecord,
} from "./upload-queue";

export interface UploaderClient {
  onStatus(listener: (status: UploaderStatus) => void): () => void;
  onDisconnect(listener: () => void): () => void;
  ensureConnected(): Promise<unknown>;
  connect(extensionVersion: string): Promise<UploaderStatus>;
  submitJob(job: NativeTranscriptJob): Promise<AckResponse>;
  statusRequest(beforeJobId?: number, limit?: number): Promise<UploaderStatus>;
  retryJob(jobId: number): Promise<CommandResultResponse>;
  discardJob(jobId: number): Promise<CommandResultResponse>;
  reset(): Promise<CommandResultResponse>;
  disconnect(): void;
  /** Pure-extension helpers (optional so NativeMessagingClient mocks still satisfy the interface). */
  getDestination?(): Promise<GitHubDestinationConfig | null>;
  getDestinationSummary?(): Promise<DestinationSummary | null>;
  saveDestination?(input: {
    repository: string;
    githubAppClientId?: string;
    writeTimestamped?: boolean;
  }): Promise<GitHubDestinationConfig>;
  resetDestination?(): Promise<{ clearedJobs: number }>;
  pollAndDrain?(): Promise<void>;
}

export interface InExtensionUploaderOptions {
  storageArea?: GitHubStorageArea;
  queue?: UploadQueue;
  auth?: GitHubAuthManager;
  fetchFn?: typeof fetch;
  now?: () => number;
  randomSource?: () => number;
  version?: string;
  apiBaseUrl?: string;
  deviceCodeUrl?: string;
  tokenUrl?: string;
  /** Disables background setTimeout polling loop in deterministic unit tests. */
  disablePollTimer?: boolean;
}

export class InExtensionUploader implements UploaderClient {
  private readonly storageArea: GitHubStorageArea | null;
  private readonly queue: UploadQueue;
  private readonly auth: GitHubAuthManager;
  private readonly fetchFn: typeof fetch;
  private readonly now: () => number;
  private readonly randomSource: () => number;
  private readonly version: string;
  private readonly apiBaseUrl?: string;
  private readonly disablePollTimer: boolean;

  private readonly statusListeners = new Set<(status: UploaderStatus) => void>();
  private readonly disconnectListeners = new Set<() => void>();

  private extensionVersion = "0.1.0";
  private initialized = false;
  private processing = false;
  private polling = false;
  private drainPromise: Promise<void> | null = null;
  private pollTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(options: InExtensionUploaderOptions = {}) {
    this.storageArea = options.storageArea ?? defaultGitHubStorageArea();
    this.fetchFn = options.fetchFn ?? ((input, init) => globalThis.fetch(input, init));
    this.now = options.now ?? Date.now;
    this.randomSource = options.randomSource ?? Math.random;
    this.version = options.version ?? "0.1.0";
    this.apiBaseUrl = options.apiBaseUrl;
    this.disablePollTimer = options.disablePollTimer ?? false;
    this.queue =
      options.queue ??
      new UploadQueue(this.storageArea ?? undefined);
    this.auth =
      options.auth ??
      new GitHubAuthManager({
        store: new ExtensionCredentialStore(this.storageArea),
        fetchFn: this.fetchFn,
        now: this.now,
        apiBaseUrl: options.apiBaseUrl,
        deviceCodeUrl: options.deviceCodeUrl,
        tokenUrl: options.tokenUrl,
        onConfigUpdated: async (updated) => {
          await saveGitHubConfig(updated, this.storageArea);
        },
      });
  }

  onStatus(listener: (status: UploaderStatus) => void): () => void {
    this.statusListeners.add(listener);
    return () => this.statusListeners.delete(listener);
  }

  onDisconnect(listener: () => void): () => void {
    this.disconnectListeners.add(listener);
    return () => this.disconnectListeners.delete(listener);
  }

  async ensureConnected(): Promise<void> {
    await this.ensureInitialized();
  }

  disconnect(): void {
    // In-extension uploader has no external port to close.
  }

  async getDestination(): Promise<GitHubDestinationConfig | null> {
    await this.ensureInitialized();
    const fresh = await loadGitHubConfig(this.storageArea);
    this.auth.setConfig(fresh);
    return fresh;
  }

  async getDestinationSummary(): Promise<DestinationSummary | null> {
    const cfg = await this.getDestination();
    if (!cfg) return null;
    const tx = this.auth.getTransaction();
    return {
      owner: cfg.owner,
      repo: cfg.repo,
      branch: cfg.branch,
      repositoryId: cfg.repositoryId,
      writeTimestamped: cfg.writeTimestamped,
      appInstallUrl: DEFAULT_GITHUB_APP_INSTALL_URL,
      authPurpose: this.auth.getState() === "authorizing" ? (tx?.purpose ?? "publish") : null,
    };
  }

  /**
   * Configure or update the destination repository settings.
   * Refuses changing owner/repo while queued jobs exist for a different
   * repository so pending uploads can never silently land in the wrong repo.
   */
  async saveDestination(input: {
    repository: string;
    githubAppClientId?: string;
    writeTimestamped?: boolean;
  }): Promise<GitHubDestinationConfig> {
    await this.ensureInitialized();
    const { owner, repo } = parseRepositoryInput(input.repository);
    const existing = await loadGitHubConfig(this.storageArea);
    const rawClientId = (input.githubAppClientId ?? "").trim();
    const clientId = validateClientId(
      rawClientId || existing?.githubAppClientId || DEFAULT_GITHUB_APP_CLIENT_ID,
    );
    const writeTimestamped =
      typeof input.writeTimestamped === "boolean"
        ? input.writeTimestamped
        : (existing?.writeTimestamped ?? true);

    const sameRepo =
      existing !== null &&
      existing.owner.toLowerCase() === owner.toLowerCase() &&
      existing.repo.toLowerCase() === repo.toLowerCase() &&
      existing.githubAppClientId === clientId;

    if (existing && !sameRepo) {
      const counts = await this.queue.counts();
      const totalJobs = Object.values(counts).reduce((sum, n) => sum + n, 0);
      if (totalJobs > 0) {
        throw new Error(
          "Reset for a new repository before switching destinations while jobs remain in the queue.",
        );
      }
      await this.auth.reset();
    }

    const nextConfig: GitHubDestinationConfig = {
      schemaVersion: 1,
      githubAppClientId: clientId,
      owner,
      repo,
      repositoryId: sameRepo ? existing.repositoryId : null,
      branch: EXPECTED_BRANCH,
      writeTimestamped,
    };

    const saved = await saveGitHubConfig(nextConfig, this.storageArea);
    await this.auth.restore(saved);
    return saved;
  }

  /** Full destination reset: clear queue, credentials, device flow, and repo config. */
  async resetDestination(): Promise<{ clearedJobs: number }> {
    await this.ensureInitialized();
    this.stopPollTimer();
    await this.auth.reset();
    await clearGitHubConfig(this.storageArea);
    this.auth.setConfig(null);
    const clearedJobs = await this.queue.clearAll();
    return { clearedJobs };
  }

  async connect(extensionVersion: string): Promise<UploaderStatus> {
    this.extensionVersion = extensionVersion || this.extensionVersion;
    await this.ensureInitialized();
    await this.recoverAndPromote();

    const cfg = await loadGitHubConfig(this.storageArea);
    this.auth.setConfig(cfg);
    if (cfg) {
      try {
        const tx = await this.auth.begin();
        if (tx) {
          this.schedulePollTimer();
        }
      } catch (error) {
        if (!(error instanceof GitHubAuthError)) {
          // Leave state reflected in auth manager.
        }
      }
    }

    if (this.auth.getState() === "connected") {
      await this.drainQueue();
    }
    const status = await this.buildStatus(createRequestId(), undefined, MAX_STATUS_PAGE);
    this.emitStatus(status);
    return status;
  }

  async pollAndDrain(): Promise<void> {
    await this.ensureInitialized();
    const cfg = await loadGitHubConfig(this.storageArea);
    this.auth.setConfig(cfg);
    await this.recoverAndPromote();

    if (this.auth.getState() === "authorizing") {
      await this.pollIfDue();
    }
    if (this.auth.getState() === "connected") {
      await this.drainQueue();
    }
  }

  async submitJob(job: NativeTranscriptJob): Promise<AckResponse> {
    await this.ensureInitialized();
    const requestId = createRequestId();
    const result = await this.queue.enqueue(job, this.now());

    switch (result.outcome) {
      case "queued": {
        if (this.auth.getState() === "connected") {
          void this.drainQueue();
        }
        return {
          type: "ack",
          protocolVersion: PROTOCOL_VERSION,
          requestId,
          operation: "submit",
          jobId: result.jobId,
          lectureKey: job.lectureKey,
          contentHash: job.contentHash,
          status: "queued",
          existingStatus: null,
          action: null,
        };
      }
      case "duplicate":
        return {
          type: "ack",
          protocolVersion: PROTOCOL_VERSION,
          requestId,
          operation: "submit",
          jobId: result.jobId,
          lectureKey: job.lectureKey,
          contentHash: job.contentHash,
          status: "already_queued",
          existingStatus: result.existingStatus,
          action: null,
        };
      case "duplicate_terminal":
        return {
          type: "ack",
          protocolVersion: PROTOCOL_VERSION,
          requestId,
          operation: "submit",
          jobId: result.jobId,
          lectureKey: job.lectureKey,
          contentHash: job.contentHash,
          status: "rejected_duplicate_terminal",
          existingStatus: result.existingStatus,
          action: result.action,
        };
      case "rejected_queue_full":
        return {
          type: "ack",
          protocolVersion: PROTOCOL_VERSION,
          requestId,
          operation: "submit",
          jobId: null,
          lectureKey: job.lectureKey,
          contentHash: job.contentHash,
          status: "rejected_queue_full",
          existingStatus: null,
          action: null,
        };
      case "rejected_validation":
        return {
          type: "ack",
          protocolVersion: PROTOCOL_VERSION,
          requestId,
          operation: "submit",
          jobId: null,
          lectureKey: job.lectureKey,
          contentHash: job.contentHash,
          status: result.code as AckResponse["status"],
          existingStatus: null,
          action: null,
        };
    }
  }

  async statusRequest(
    beforeJobId?: number,
    limit = MAX_STATUS_PAGE,
  ): Promise<UploaderStatus> {
    await this.ensureInitialized();
    const cfg = await loadGitHubConfig(this.storageArea);
    this.auth.setConfig(cfg);
    await this.recoverAndPromote();

    if (this.auth.getState() === "authorizing") {
      await this.pollIfDue();
    }
    if (this.auth.getState() === "connected") {
      await this.drainQueue();
    }
    return this.buildStatus(createRequestId(), beforeJobId, limit);
  }

  async retryJob(jobId: number): Promise<CommandResultResponse> {
    await this.ensureInitialized();
    const requestId = createRequestId();
    const job = await this.queue.get(jobId);
    if (!job) {
      return rejectedCommand(requestId, "retry", jobId, null, "invalid_state");
    }

    if (job.status === "permanent_conflict") {
      const client = this.buildGitHubClient();
      if (!client) {
        return rejectedCommand(requestId, "retry", jobId, job.status, "not_connected");
      }
      const cfg = this.auth.getConfig();
      const paths = [targetPathFor(job.payload)];
      if (
        (cfg?.writeTimestamped ?? true) &&
        job.payload.timestampedTranscript.trim() !== ""
      ) {
        paths.push(timestampedPathFor(job.payload));
      }
      for (const path of paths) {
        try {
          const remote = await client.inspectFile(path);
          if (remote.kind === "missing") continue;
          if (remote.kind === "file" && remote.contentHash === job.payload.contentHash) {
            continue;
          }
          return rejectedCommand(requestId, "retry", jobId, job.status, "ineligible_command");
        } catch (error) {
          return rejectedCommand(
            requestId,
            "retry",
            jobId,
            job.status,
            commandErrorCategory(error),
          );
        }
      }
    }

    const retried = await this.queue.retryJob(jobId, this.now());
    if (!retried.ok) {
      return rejectedCommand(
        requestId,
        "retry",
        jobId,
        retried.currentStatus ?? null,
        retried.reason === "not_found" ? "invalid_state" : "ineligible_command",
      );
    }

    if (this.auth.getState() === "connected") {
      await this.drainQueue();
    }
    return {
      type: "command_result",
      protocolVersion: PROTOCOL_VERSION,
      requestId,
      operation: "retry",
      jobId,
      result: "accepted",
      status: "queued",
      errorCategory: null,
    };
  }

  async discardJob(jobId: number): Promise<CommandResultResponse> {
    await this.ensureInitialized();
    const requestId = createRequestId();
    const discarded = await this.queue.discardJob(jobId);
    if (!discarded.ok) {
      return rejectedCommand(
        requestId,
        "discard",
        jobId,
        discarded.currentStatus ?? null,
        discarded.reason === "not_found" ? "invalid_state" : "ineligible_command",
      );
    }
    return {
      type: "command_result",
      protocolVersion: PROTOCOL_VERSION,
      requestId,
      operation: "discard",
      jobId,
      result: "accepted",
      status: "discarded",
      errorCategory: null,
    };
  }

  async reset(): Promise<CommandResultResponse> {
    await this.ensureInitialized();
    const requestId = createRequestId();
    this.stopPollTimer();
    await this.auth.reset();
    return {
      type: "command_result",
      protocolVersion: PROTOCOL_VERSION,
      requestId,
      operation: "reset",
      jobId: null,
      result: "accepted",
      status: "reset",
      errorCategory: null,
    };
  }

  private async ensureInitialized(): Promise<void> {
    if (this.initialized) return;
    this.initialized = true;
    const cfg = await loadGitHubConfig(this.storageArea);
    await this.auth.restore(cfg);
    if (this.auth.getState() === "authorizing") {
      this.schedulePollTimer();
    }
  }

  private async recoverAndPromote(): Promise<void> {
    const nowMs = this.now();
    await this.queue.recoverStaleLeases(nowMs);
    await this.queue.promoteDueRetries(nowMs);
  }

  private async pollIfDue(): Promise<void> {
    if (this.auth.getState() !== "authorizing") return;
    if (!this.auth.isPollDue()) {
      this.schedulePollTimer();
      return;
    }
    await this.pollOnce();
  }

  private async pollOnce(): Promise<void> {
    if (this.polling) return;
    this.polling = true;
    try {
      const nextState = await this.auth.poll();
      if (nextState === "authorizing") {
        this.schedulePollTimer();
      } else {
        this.stopPollTimer();
      }
      if (nextState === "connected") {
        await this.drainQueue();
      }
      const status = await this.buildStatus(null, undefined, MAX_STATUS_PAGE);
      this.emitStatus(status);
    } finally {
      this.polling = false;
    }
  }

  private schedulePollTimer(): void {
    if (this.disablePollTimer) return;
    this.stopPollTimer();
    if (this.auth.getState() !== "authorizing") return;
    const delayMs = Math.max(100, this.auth.getNextPollDelayMs());
    this.pollTimer = setTimeout(() => {
      this.pollTimer = null;
      if (this.auth.getState() === "authorizing") {
        void this.pollIfDue();
      }
    }, delayMs);
  }

  private stopPollTimer(): void {
    if (this.pollTimer !== null) {
      clearTimeout(this.pollTimer);
      this.pollTimer = null;
    }
  }

  private async drainQueue(): Promise<void> {
    if (this.drainPromise) return this.drainPromise;
    this.drainPromise = this.runDrainLoop().finally(() => {
      this.drainPromise = null;
    });
    return this.drainPromise;
  }

  private async runDrainLoop(): Promise<void> {
    await this.recoverAndPromote();
    while (this.auth.getState() === "connected") {
      const client = this.buildGitHubClient();
      if (!client) break;
      const job = await this.queue.claimNext(this.now());
      if (!job) break;
      this.processing = true;
      try {
        await this.processJob(client, job);
      } finally {
        this.processing = false;
      }
      const status = await this.buildStatus(null, undefined, MAX_STATUS_PAGE);
      this.emitStatus(status);
    }
  }

  private async processJob(client: GitHubClient, job: QueuedJobRecord): Promise<void> {
    const cfg = this.auth.getConfig();
    const writeTimestamped = cfg?.writeTimestamped ?? true;

    let plainResult;
    try {
      plainResult = await client.publish(
        targetPathFor(job.payload),
        job.payload,
        renderPlainMarkdown(job.payload),
      );
    } catch (error) {
      await this.handlePublishError(job, error);
      return;
    }

    if (plainResult.outcome === "conflict") {
      await this.queue.markPermanentConflict(
        job.jobId,
        "internal",
        plainResult.httpStatus,
        plainResult.remote.contentHash,
        plainResult.remote.kind,
        this.now(),
      );
      return;
    }

    if (!writeTimestamped || job.payload.timestampedTranscript.trim() === "") {
      if (plainResult.outcome === "created") {
        await this.queue.markUploaded(job.jobId, this.now());
      } else {
        const remoteHash = plainResult.remote.contentHash ?? job.contentHash;
        await this.queue.markUnchanged(job.jobId, remoteHash, this.now());
      }
      return;
    }

    let timestampedResult;
    try {
      timestampedResult = await client.publish(
        timestampedPathFor(job.payload),
        job.payload,
        renderTimestampedMarkdown(job.payload),
      );
    } catch (error) {
      await this.handlePublishError(job, error);
      return;
    }

    if (timestampedResult.outcome === "conflict") {
      await this.queue.markPermanentConflict(
        job.jobId,
        "internal",
        timestampedResult.httpStatus,
        timestampedResult.remote.contentHash,
        timestampedResult.remote.kind,
        this.now(),
      );
      return;
    }

    if (plainResult.outcome === "created" || timestampedResult.outcome === "created") {
      await this.queue.markUploaded(job.jobId, this.now());
    } else {
      const remoteHash = timestampedResult.remote.contentHash ?? job.contentHash;
      await this.queue.markUnchanged(job.jobId, remoteHash, this.now());
    }
  }

  private async handlePublishError(job: QueuedJobRecord, error: unknown): Promise<void> {
    const nowMs = this.now();
    if (!(error instanceof GitHubApiError)) {
      const nextMs = nowMs + computeBackoffDelayMs(job.attemptCount, this.randomSource);
      await this.queue.markRetryableError(job.jobId, "internal", null, nextMs, nowMs);
      return;
    }

    const httpStatus = error.httpStatus >= 100 && error.httpStatus <= 599 ? error.httpStatus : null;
    if (error.category === "auth") {
      const nextMs = nowMs + computeBackoffDelayMs(job.attemptCount, this.randomSource);
      await this.queue.markRetryableError(
        job.jobId,
        "reauthorization_required",
        httpStatus,
        nextMs,
        nowMs,
      );
      return;
    }
    if (error.category === "permission") {
      await this.queue.markRejectedPermission(job.jobId, httpStatus, nowMs);
      return;
    }
    if (error.isRetryable()) {
      const nextMs = nowMs + computeBackoffDelayMs(job.attemptCount, this.randomSource);
      await this.queue.markRetryableError(
        job.jobId,
        error.protocolCategory(),
        httpStatus,
        nextMs,
        nowMs,
      );
      return;
    }

    await this.queue.markPermanentConflict(
      job.jobId,
      "internal",
      httpStatus,
      null,
      "malformed",
      nowMs,
    );
  }

  private buildGitHubClient(): GitHubClient | null {
    const cfg = this.auth.getConfig();
    if (!cfg || cfg.repositoryId === null) return null;
    return new GitHubClient({
      baseUrl: this.apiBaseUrl,
      owner: cfg.owner,
      repo: cfg.repo,
      branch: cfg.branch,
      credentials: this.auth,
      fetchFn: this.fetchFn,
    });
  }

  private async computeDrainState(): Promise<DrainState> {
    if (this.processing) return "working";
    if (this.polling || this.auth.getState() === "authorizing") return "authorizing";
    const counts = await this.queue.counts();
    if (counts.queued > 0 && this.auth.getState() === "connected") return "working";
    if (counts.retryable_error > 0) {
      if (this.auth.getState() === "connected" && (await this.queue.hasDueRetry(this.now()))) {
        return "working";
      }
      return "waiting_for_backoff";
    }
    return "idle";
  }

  private async buildStatus(
    requestId: string | null,
    beforeJobId: number | undefined,
    limit: number,
  ): Promise<UploaderStatus> {
    const counts = await this.queue.counts();
    const { jobs, nextBeforeJobId } = await this.queue.statusPage(beforeJobId, limit);
    const drainState = await this.computeDrainState();
    return {
      type: "status",
      protocolVersion: PROTOCOL_VERSION,
      requestId,
      extensionVersion: this.extensionVersion,
      uploaderVersion: this.version,
      authState: this.auth.getState(),
      authorization: this.auth.getAuthorizationStatus(),
      drainState,
      counts,
      jobs,
      nextBeforeJobId,
    };
  }

  private emitStatus(status: UploaderStatus): void {
    for (const listener of this.statusListeners) {
      listener(status);
    }
  }
}

function rejectedCommand(
  requestId: string,
  operation: "retry" | "discard" | "reset",
  jobId: number | null,
  status: QueueStatus | null,
  errorCategory: ErrorCategory,
): CommandResultResponse {
  return {
    type: "command_result",
    protocolVersion: PROTOCOL_VERSION,
    requestId,
    operation,
    jobId,
    result: "rejected",
    status,
    errorCategory,
  };
}

function commandErrorCategory(error: unknown): ErrorCategory {
  if (error instanceof GitHubApiError) {
    if (error.category === "auth") return "reauthorization_required";
    if (error.category === "permission") return "rejected_permission";
  }
  return "internal";
}
