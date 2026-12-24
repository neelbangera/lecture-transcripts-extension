import {
  MAX_STATUS_PAGE,
  NativeMessagingError,
  NativeProtocolError,
  type AckResponse,
  type NativeTranscriptJob,
  type SubmitAckStatus,
  isNativeTranscriptJob,
} from "./native-messaging";
import type { CourseConfig } from "./course-config";
import { loadCourseMappings } from "./course-storage";
import { GitHubConfigError } from "./github-config";
import {
  InExtensionUploader,
  type UploaderClient,
} from "./in-extension-uploader";
import {
  ExtensionStorage,
  OutboxFullError,
  OverflowNoticeFullError,
  type PendingHandoff,
} from "./extension-storage";
import { LOCAL_FOLDER, isSaveMode, type SaveMode } from "./save-mode";
import { loadAutoCapture, loadNotificationsEnabled } from "./settings-storage";
import {
  errorLabel,
  jobStatusLabel,
  statusLabel,
  type ExtensionSnapshot,
  type LastOutcome,
  type OverflowNotice,
  type UploaderStatus,
} from "./status";

export const DRAIN_ALARM_NAME = "lecture-transcripts-drain";
export const DRAIN_PERIOD_MINUTES = 1;
const INTERACTIVE_LEASE_MS = 30_000;

type MessageSender = {
  id?: string;
  url?: string;
  tab?: { id?: number; url?: string };
};

type MessageListener = (
  message: unknown,
  sender: MessageSender,
  sendResponse: (response: unknown) => void,
) => boolean | void;

interface EventLike<T extends (...args: any[]) => void> {
  addListener(listener: T): void;
}

interface RuntimeLike {
  id?: string;
  getManifest?: () => { version?: string };
  onMessage?: EventLike<MessageListener>;
  onInstalled?: EventLike<() => void>;
  onStartup?: EventLike<() => void>;
}

interface AlarmLike {
  name: string;
}

interface AlarmsLike {
  create(name: string, info: { periodInMinutes: number }): Promise<void> | void;
  onAlarm?: EventLike<(alarm: AlarmLike) => void>;
}

interface NotificationOptionsLike {
  type: "basic";
  iconUrl: string;
  title: string;
  message: string;
}

interface NotificationsLike {
  create(id: string, options: NotificationOptionsLike): Promise<string> | void;
}

interface ChromeLike {
  runtime?: RuntimeLike;
  alarms?: AlarmsLike;
  notifications?: NotificationsLike;
}

export type ExtensionMessage =
  | { type: "capture_job"; job: NativeTranscriptJob; numberSource?: "title" | "derived" }
  | { type: "popup_snapshot" }
  | { type: "popup_connect" }
  | {
      type: "popup_save_destination";
      repository: string;
      githubAppClientId?: string;
      writeTimestamped?: boolean;
      connect?: boolean;
    }
  | { type: "popup_reset" }
  | { type: "popup_reset_destination" }
  | { type: "popup_status"; beforeJobId?: number }
  | { type: "popup_retry"; jobId: number }
  | { type: "popup_discard"; jobId: number }
  | { type: "popup_dismiss_notice"; index: number }
  | { type: "popup_clear_notices" }
  | { type: "popup_set_save_mode"; mode: SaveMode; writeTimestamped?: boolean };

export interface BackgroundResponse {
  ok: boolean;
  snapshot?: ExtensionSnapshot;
  errorCategory?: string;
  status?: string;
  message?: string;
}

export interface BackgroundCoordinatorOptions {
  client?: UploaderClient;
  storage?: ExtensionStorage;
  runtime?: RuntimeLike;
  alarms?: AlarmsLike;
  notifications?: NotificationsLike;
  extensionVersion?: string;
  now?: () => number;
  /** Overrides the storage-backed `notificationsEnabled` read (tests). */
  loadNotificationsEnabled?: () => Promise<boolean>;
  /** Overrides the storage-backed `autoCapture` read (tests). */
  loadAutoCapture?: () => Promise<boolean>;
}

function chromeApi(): ChromeLike | undefined {
  return (globalThis as { chrome?: ChromeLike }).chrome;
}

function runtimeApi(): RuntimeLike | undefined {
  return chromeApi()?.runtime;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasExactKeys(value: Record<string, unknown>, required: readonly string[], optional: readonly string[] = []): boolean {
  const allowed = new Set([...required, ...optional]);
  const keys = Object.keys(value);
  return required.every((key) => Object.prototype.hasOwnProperty.call(value, key)) && keys.every((key) => allowed.has(key));
}

function isPositiveInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function isLeccapUrl(value: unknown): boolean {
  if (typeof value !== "string") return false;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.hostname === "leccap.engin.umich.edu";
  } catch {
    return false;
  }
}

function isExtensionMessage(
  value: unknown,
  courseMappings?: readonly CourseConfig[],
): value is ExtensionMessage {
  if (!isObject(value) || typeof value.type !== "string") return false;
  switch (value.type) {
    case "capture_job":
      return (
        hasExactKeys(value, ["type", "job"], ["numberSource"]) &&
        isNativeTranscriptJob(value.job, courseMappings) &&
        (value.numberSource === undefined ||
          value.numberSource === "title" ||
          value.numberSource === "derived")
      );
    case "popup_snapshot":
    case "popup_connect":
    case "popup_reset":
    case "popup_reset_destination":
    case "popup_clear_notices":
      return hasExactKeys(value, ["type"]);
    case "popup_save_destination":
      return (
        hasExactKeys(
          value,
          ["type", "repository"],
          ["githubAppClientId", "writeTimestamped", "connect"],
        ) &&
        typeof value.repository === "string" &&
        (value.githubAppClientId === undefined || typeof value.githubAppClientId === "string") &&
        (value.writeTimestamped === undefined || typeof value.writeTimestamped === "boolean") &&
        (value.connect === undefined || typeof value.connect === "boolean")
      );
    case "popup_set_save_mode":
      return (
        hasExactKeys(value, ["type", "mode"], ["writeTimestamped"]) &&
        isSaveMode(value.mode) &&
        (value.writeTimestamped === undefined || typeof value.writeTimestamped === "boolean")
      );
    case "popup_dismiss_notice":
      return hasExactKeys(value, ["type", "index"]) && Number.isInteger(value.index) && (value.index as number) >= 0;
    case "popup_status":
      return hasExactKeys(value, ["type"], ["beforeJobId"]) && (value.beforeJobId === undefined || isPositiveInteger(value.beforeJobId));
    case "popup_retry":
    case "popup_discard":
      return hasExactKeys(value, ["type", "jobId"]) && isPositiveInteger(value.jobId);
    default:
      return false;
  }
}

function isFromThisExtension(sender: MessageSender, runtime: RuntimeLike): boolean {
  return !sender.id || !runtime.id || sender.id === runtime.id;
}

function isFromAllowedContentPage(sender: MessageSender): boolean {
  return isLeccapUrl(sender.url ?? sender.tab?.url);
}

function safeErrorCategory(error: unknown): string {
  if (error instanceof NativeMessagingError) return error.category;
  if (error instanceof NativeProtocolError) return "protocol_mismatch";
  return "internal";
}

function responseError(error: unknown): BackgroundResponse {
  const category = safeErrorCategory(error);
  return { ok: false, errorCategory: category, status: category, message: errorLabel(category) };
}

function noticeFor(job: NativeTranscriptJob, reason: OverflowNotice["reason"]): OverflowNotice {
  return {
    lectureKey: job.lectureKey,
    lectureDate: job.lectureDate,
    capturedAt: job.capturedAt,
    reason,
  };
}

function isSubmitRejection(status: SubmitAckStatus): status is Exclude<SubmitAckStatus, "queued" | "already_queued"> {
  return status !== "queued" && status !== "already_queued";
}

function terminalNotificationTitle(status: string, mode: SaveMode): string | null {
  if (status === "uploaded" || status === "unchanged") return mode === "local" ? "Lecture saved" : "Lecture uploaded";
  if (status === "permanent_conflict" || status.startsWith("rejected_")) return "Upload failed";
  return null;
}

function notificationId(lectureKey: string): string {
  const safe = lectureKey.replace(/[^A-Za-z0-9._-]+/g, "-").slice(0, 96);
  return `lecture-transcripts-${safe}`;
}

export class BackgroundCoordinator {
  private started = false;
  private drainRunning: Promise<void> | null = null;
  private alarmCycleActive = false;
  private interactiveLeaseUntil = 0;
  private lastDrainState: UploaderStatus["drainState"] = "idle";
  private readonly extensionVersion: string;

  constructor(private readonly options: BackgroundCoordinatorOptions = {}) {
    this.runtime = options.runtime ?? runtimeApi();
    this.extensionVersion = options.extensionVersion ?? this.readExtensionVersion();
    this.client =
      options.client ??
      new InExtensionUploader({ version: this.extensionVersion });
    this.storage = options.storage ?? new ExtensionStorage();
    this.alarms = options.alarms ?? chromeApi()?.alarms;
    this.notifications = options.notifications ?? chromeApi()?.notifications;
    this.now = options.now ?? Date.now;
    this.readNotificationsEnabled =
      options.loadNotificationsEnabled ?? (() => loadNotificationsEnabled());
    this.readAutoCapture =
      options.loadAutoCapture ?? (() => loadAutoCapture());
    this.client.onStatus((status) => {
      void this.handleStatus(status, true);
    });
    this.client.onDisconnect(() => {
      // An interrupted port is never a definitive handoff result. The outbox
      // remains intact and the next alarm replays it.
      this.lastDrainState = "idle";
    });
  }

  private readonly client: UploaderClient;
  private readonly storage: ExtensionStorage;
  private readonly runtime: RuntimeLike | undefined;
  private readonly alarms: AlarmsLike | undefined;
  private readonly notifications: NotificationsLike | undefined;
  private readonly now: () => number;
  private readonly readNotificationsEnabled: () => Promise<boolean>;
  private readonly readAutoCapture: () => Promise<boolean>;
  private readonly notifiedTerminal = new Set<string>();

  async start(): Promise<void> {
    if (this.started) return;
    this.started = true;
    this.installListeners();
    await this.ensureAlarm();
  }

  async handleMessage(message: unknown, sender: MessageSender = {}): Promise<BackgroundResponse> {
    const courseMappings =
      isObject(message) && message.type === "capture_job"
        ? await loadCourseMappings()
        : undefined;
    if (!isExtensionMessage(message, courseMappings)) return { ok: false, errorCategory: "invalid_message", message: errorLabel("invalid_message") };
    const runtime = this.runtime;
    if (!runtime || !isFromThisExtension(sender, runtime)) {
      return { ok: false, errorCategory: "invalid_message", message: errorLabel("invalid_message") };
    }
    if (message.type === "capture_job" && !isFromAllowedContentPage(sender)) {
      return { ok: false, errorCategory: "invalid_message", message: errorLabel("invalid_message") };
    }

    switch (message.type) {
      case "capture_job":
        return this.handleCapture(message.job, message.numberSource);
      case "popup_snapshot":
        this.markInteractive();
        return { ok: true, snapshot: await this.snapshotWithDestination() };
      case "popup_connect":
        this.markInteractive();
        return this.handleConnect();
      case "popup_save_destination":
        this.markInteractive();
        return this.handleSaveDestination(message);
      case "popup_reset":
        this.markInteractive();
        return this.handleReset();
      case "popup_reset_destination":
        this.markInteractive();
        return this.handleDestinationReset();
      case "popup_status":
        this.markInteractive();
        return this.handleStatusRequest(message.beforeJobId);
      case "popup_retry":
        this.markInteractive();
        return this.handleRetry(message.jobId);
      case "popup_discard":
        this.markInteractive();
        return this.handleDiscard(message.jobId);
      case "popup_dismiss_notice": {
        this.markInteractive();
        const removed = await this.storage.removeOverflowNotice(message.index);
        return removed
          ? { ok: true, snapshot: await this.snapshotWithDestination() }
          : { ok: false, errorCategory: "invalid_message", message: errorLabel("invalid_message"), snapshot: await this.snapshotWithDestination() };
      }
      case "popup_clear_notices":
        this.markInteractive();
        await this.storage.clearOverflowNotices();
        return { ok: true, snapshot: await this.snapshotWithDestination() };
      case "popup_set_save_mode":
        this.markInteractive();
        return this.handleSetSaveMode(message);
    }
  }

  async handleAlarm(alarm: AlarmLike): Promise<void> {
    if (alarm.name !== DRAIN_ALARM_NAME) return;
    await this.runDrainCycle();
  }

  private installListeners(): void {
    this.runtime?.onMessage?.addListener((message, sender, sendResponse) => {
      void this.handleMessage(message, sender).then(sendResponse).catch((error) => sendResponse(responseError(error)));
      return true;
    });
    this.runtime?.onInstalled?.addListener(() => {
      void this.ensureAlarm();
    });
    this.runtime?.onStartup?.addListener(() => {
      void this.ensureAlarm();
      void this.runDrainCycle();
    });
    this.alarms?.onAlarm?.addListener((alarm) => {
      void this.handleAlarm(alarm);
    });
  }

  private async ensureAlarm(): Promise<void> {
    if (!this.alarms) return;
    await this.alarms.create(DRAIN_ALARM_NAME, { periodInMinutes: DRAIN_PERIOD_MINUTES });
  }

  private async handleCapture(
    job: NativeTranscriptJob,
    numberSource?: "title" | "derived",
  ): Promise<BackgroundResponse> {
    try {
      await this.reconcileIdentity(job, numberSource);
    } catch (error) {
      return responseError(error);
    }
    try {
      await this.storage.addPendingHandoff(job);
    } catch (error) {
      if (!(error instanceof OutboxFullError)) return responseError(error);
      const saved = await this.tryRecordNotice(job, "rejected_handoff_full");
      await this.recordOutcome(job, "rejected_handoff_full", "none");
      return {
        ok: false,
        status: "rejected_handoff_full",
        errorCategory: "rejected_handoff_full",
        message: saved ? statusLabel("rejected_handoff_full") : `${statusLabel("rejected_handoff_full")}; reopen the transcript`,
      };
    }

    try {
      await this.runDrainCycle();
      const snapshot = await this.storage.snapshot();
      const outcome = snapshot.lastOutcome;
      // A submit rejection removes the pending copy once its notice is saved,
      // so an empty outbox alone is not proof of acceptance. Surface the
      // rejection instead of reporting a false queued result.
      if (
        snapshot.pendingHandoffs === 0 &&
        outcome !== null &&
        outcome.lectureKey === job.lectureKey &&
        outcome.contentHash === job.contentHash &&
        outcome.status.startsWith("rejected_")
      ) {
        return {
          ok: false,
          snapshot,
          status: outcome.status,
          errorCategory: outcome.status,
          message: outcome.message,
        };
      }
      const stillPending = snapshot.pendingHandoffs > 0;
      return {
        ok: !stillPending,
        snapshot,
        status: stillPending ? "waiting_for_uploader" : "queued",
        errorCategory: stillPending ? "host_unavailable" : undefined,
        message: stillPending ? statusLabel("waiting_for_uploader") : statusLabel("queued"),
      };
    } catch (error) {
      return { ...responseError(error), snapshot: await this.storage.snapshot(), status: "waiting_for_uploader" };
    }
  }

  private async runDrainCycle(): Promise<void> {
    if (this.drainRunning) return this.drainRunning;
    this.drainRunning = this.drain().finally(() => {
      this.drainRunning = null;
    });
    return this.drainRunning;
  }

  private async drain(): Promise<void> {
    this.alarmCycleActive = true;
    try {
      await this.client.ensureConnected();
      if (this.client.pollAndDrain) {
        await this.replayPendingHandoffs();
        await this.client.pollAndDrain();
        const firstPage = await this.client.statusRequest(undefined, MAX_STATUS_PAGE);
        await this.handleStatus(firstPage, true);
      } else {
        const connected = await this.client.connect(this.extensionVersion);
        await this.handleStatus(connected, true);
        const firstPage = await this.client.statusRequest(undefined, MAX_STATUS_PAGE);
        await this.handleStatus(firstPage, true);
        await this.replayPendingHandoffs();
      }
      // The host owns retry timing. The alarm-owned port can close only after
      // a status explicitly says there is no active/due work.
      if (this.lastDrainState === "idle" || this.lastDrainState === "waiting_for_backoff") {
        this.closeAlarmPortIfIdle();
      }
    } catch (error) {
      if (!(error instanceof NativeMessagingError) || error.category !== "host_unavailable") {
        await this.storage.recordOutcome({
          status: safeErrorCategory(error),
          lectureKey: null,
          contentHash: null,
          message: errorLabel(safeErrorCategory(error)),
          action: "none",
        });
      }
      // Keep the full outbox copy. A later alarm will reconnect and replay it.
    } finally {
      this.alarmCycleActive = false;
      this.closeAlarmPortIfIdle();
    }
  }

  private async handleConnect(): Promise<BackgroundResponse> {
    try {
      if (this.client.pollAndDrain) {
        await this.client.ensureConnected();
        const connected = await this.client.connect(this.extensionVersion);
        await this.handleStatus(connected, true);
        await this.replayPendingHandoffs();
        const firstPage = await this.client.statusRequest(undefined, MAX_STATUS_PAGE);
        await this.handleStatus(firstPage, true);
      } else {
        await this.runDrainCycle();
      }
      return { ok: true, snapshot: await this.snapshotWithDestination() };
    } catch (error) {
      return { ...responseError(error), snapshot: await this.snapshotWithDestination() };
    }
  }

  private async handleSaveDestination(
    message: Extract<ExtensionMessage, { type: "popup_save_destination" }>,
  ): Promise<BackgroundResponse> {
    if (!this.client.saveDestination) {
      return {
        ok: false,
        errorCategory: "invalid_state",
        message: "Destination configuration is not supported by this backend.",
        snapshot: await this.snapshotWithDestination(),
      };
    }
    try {
      await this.client.saveDestination({
        repository: message.repository,
        githubAppClientId: message.githubAppClientId,
        writeTimestamped: message.writeTimestamped,
      });
      if (message.connect) {
        return this.handleConnect();
      }
      const status = await this.client.statusRequest(undefined, MAX_STATUS_PAGE);
      await this.handleStatus(status, true);
      return { ok: true, snapshot: await this.snapshotWithDestination() };
    } catch (error) {
      const msg =
        error instanceof GitHubConfigError || error instanceof Error
          ? error.message
          : errorLabel("invalid_state");
      return {
        ok: false,
        errorCategory: "invalid_state",
        message: msg,
        snapshot: await this.snapshotWithDestination(),
      };
    }
  }

  private async handleSetSaveMode(
    message: Extract<ExtensionMessage, { type: "popup_set_save_mode" }>,
  ): Promise<BackgroundResponse> {
    if (!this.client.setSaveSettings || !this.client.getSaveSettings) {
      return {
        ok: false,
        errorCategory: "internal",
        message: "Choosing where transcripts go is not supported by this backend.",
        snapshot: await this.snapshotWithDestination(),
      };
    }
    try {
      const current = await this.client.getSaveSettings();
      await this.client.setSaveSettings({
        mode: message.mode,
        writeTimestamped: message.writeTimestamped ?? current.writeTimestamped,
      });
      return { ok: true, snapshot: await this.snapshotWithDestination() };
    } catch (error) {
      return { ...responseError(error), snapshot: await this.snapshotWithDestination() };
    }
  }

  private async snapshotWithDestination(): Promise<ExtensionSnapshot> {
    const snapshot = await this.storage.snapshot();
    if (this.client.getDestinationSummary) {
      snapshot.destination = await this.client.getDestinationSummary();
    }
    if (this.client.getSaveSettings) {
      const settings = await this.client.getSaveSettings();
      snapshot.save = {
        mode: settings.mode,
        writeTimestamped: settings.writeTimestamped ?? snapshot.destination?.writeTimestamped ?? true,
        localFolder: LOCAL_FOLDER,
      };
    }
    return snapshot;
  }

  private async replayPendingHandoffs(): Promise<void> {
    const pending = await this.storage.pendingHandoffs();
    for (const entry of pending) {
      try {
        const ack = await this.client.submitJob(entry.job);
        await this.acceptAck(entry, ack);
      } catch (error) {
        if (error instanceof NativeMessagingError && error.category === "host_unavailable") return;
        await this.storage.recordOutcome({
          status: safeErrorCategory(error),
          lectureKey: entry.lectureKey,
          contentHash: entry.contentHash,
          message: errorLabel(safeErrorCategory(error)),
          action: "none",
        });
        return;
      }
    }
  }

  private async acceptAck(entry: PendingHandoff, ack: AckResponse): Promise<void> {
    if (ack.lectureKey !== entry.lectureKey || ack.contentHash !== entry.contentHash) {
      throw new NativeProtocolError("submit acknowledgement did not echo the submitted identity");
    }

    if (ack.status === "queued" || ack.status === "already_queued") {
      await this.storage.removePendingHandoff(entry.lectureKey, entry.contentHash);
      await this.recordOutcome(entry.job, ack.status, "none");
      return;
    }

    if (isSubmitRejection(ack.status)) {
      const reason = ack.status as OverflowNotice["reason"];
      const saved = await this.tryRecordNotice(entry.job, reason);
      if (saved) {
        await this.storage.removePendingHandoff(entry.lectureKey, entry.contentHash);
      }
      await this.recordOutcome(entry.job, ack.status, ack.action ?? "none");
    }
  }

  private async handleStatus(status: UploaderStatus, persist: boolean): Promise<void> {
    this.lastDrainState = status.drainState;
    if (persist) {
      const previous = (await this.storage.snapshot()).uploader;
      await this.storage.setUploaderStatus(status);
      await this.notifyTerminalTransitions(previous, status);
    }
    this.closeAlarmPortIfIdle();
  }

  private async handleStatusRequest(beforeJobId?: number): Promise<BackgroundResponse> {
    try {
      await this.client.ensureConnected();
      const status = await this.client.statusRequest(beforeJobId, MAX_STATUS_PAGE);
      await this.handleStatus(status, beforeJobId === undefined);
      const snapshot = await this.snapshotWithDestination();
      // Older pages are intentionally not persisted as the worker's
      // last-known live status, but the popup still needs the page it asked
      // for in this response.
      if (beforeJobId !== undefined) snapshot.uploader = status;
      return { ok: true, snapshot };
    } catch (error) {
      return { ...responseError(error), snapshot: await this.snapshotWithDestination() };
    }
  }

  private async handleReset(): Promise<BackgroundResponse> {
    try {
      await this.client.ensureConnected();
      const result = await this.client.reset();
      if (result.result === "accepted") {
        await this.storage.clearStatus();
        await this.storage.recordOutcome({
          status: "reset",
          lectureKey: null,
          contentHash: null,
          message: "GitHub connection reset; queued jobs were kept",
          action: "none",
        });
      }
      return { ok: result.result === "accepted", status: result.status ?? result.errorCategory ?? "internal", snapshot: await this.snapshotWithDestination() };
    } catch (error) {
      return { ...responseError(error), snapshot: await this.snapshotWithDestination() };
    }
  }

  /**
   * Destination-change reset. Distinct from the connection-only reset: it
   * requires Automatic capture to be off (paused), then clears pending
   * handoffs, derived identities, overflow notices, and (for the in-extension
   * uploader) the local upload queue, GitHub credentials, and destination
   * config so nothing can be replayed into a new repository.
   */
  private async handleDestinationReset(): Promise<BackgroundResponse> {
    try {
      let autoCapture = true;
      try {
        autoCapture = await this.readAutoCapture();
      } catch {
        autoCapture = true;
      }
      if (autoCapture) {
        return {
          ok: false,
          errorCategory: "capture_paused_required",
          status: "capture_paused_required",
          message: "Turn off Automatic capture in Settings first, then reset for a new repository.",
          snapshot: await this.snapshotWithDestination(),
        };
      }
      const { pendingHandoffs } = await this.storage.clearDestinationState();
      if (this.client.resetDestination) {
        const { clearedJobs } = await this.client.resetDestination();
        await this.storage.recordOutcome({
          status: "destination_reset",
          lectureKey: null,
          contentHash: null,
          message:
            clearedJobs === 0 && pendingHandoffs === 0
              ? "Repository configuration and queue cleared. Enter a new repository to connect."
              : `Cleared ${clearedJobs} queued job${clearedJobs === 1 ? "" : "s"} and ${pendingHandoffs} pending handoff${pendingHandoffs === 1 ? "" : "s"}. Enter a new repository to connect.`,
          action: "none",
        });
      } else {
        await this.storage.recordOutcome({
          status: "destination_reset",
          lectureKey: null,
          contentHash: null,
          message:
            pendingHandoffs === 0
              ? "Extension handoff state cleared for a new repository. Clear uploader state too, then run setup."
              : `Cleared ${pendingHandoffs} pending handoff${pendingHandoffs === 1 ? "" : "s"} for a new repository. Clear uploader state too, then run setup.`,
          action: "none",
        });
      }
      return { ok: true, status: "destination_reset", snapshot: await this.snapshotWithDestination() };
    } catch (error) {
      return { ...responseError(error), snapshot: await this.snapshotWithDestination() };
    }
  }

  private async handleRetry(jobId: number): Promise<BackgroundResponse> {
    try {
      await this.client.ensureConnected();
      const result = await this.client.retryJob(jobId);
      const status = result.status ?? result.errorCategory ?? "internal";
      if (result.result === "accepted") await this.handleStatusRequest();
      return { ok: result.result === "accepted", status, message: statusLabel(status), snapshot: await this.snapshotWithDestination() };
    } catch (error) {
      return { ...responseError(error), snapshot: await this.snapshotWithDestination() };
    }
  }

  private async handleDiscard(jobId: number): Promise<BackgroundResponse> {
    try {
      await this.client.ensureConnected();
      const result = await this.client.discardJob(jobId);
      const status = result.status ?? result.errorCategory ?? "internal";
      if (result.result === "accepted") await this.handleStatusRequest();
      return { ok: result.result === "accepted", status, message: statusLabel(status), snapshot: await this.snapshotWithDestination() };
    } catch (error) {
      return { ...responseError(error), snapshot: await this.snapshotWithDestination() };
    }
  }

  private async tryRecordNotice(job: NativeTranscriptJob, reason: OverflowNotice["reason"]): Promise<boolean> {
    try {
      await this.storage.addOverflowNotice(noticeFor(job, reason));
      return true;
    } catch (error) {
      if (error instanceof OverflowNoticeFullError) return false;
      throw error;
    }
  }

  /**
   * Reconcile a capture against the recorded derived identity for its source
   * URL. A lagging title ("Lecture recorded on ...") is derived and recorded;
   * a later title-explicit capture with a different number replaces any
   * still-pending local handoff for the stale key and, when that key may
   * already have been published, surfaces a `stale_derived_identity` notice.
   * The system never deletes or overwrites a remote file.
   */
  private async reconcileIdentity(
    job: NativeTranscriptJob,
    numberSource?: "title" | "derived",
  ): Promise<void> {
    const prior = await this.storage.findDerivedIdentity(job.sourceUrl);
    const changed =
      prior !== null &&
      (prior.lectureKey !== job.lectureKey ||
        prior.kind !== job.kind ||
        prior.lectureNumber !== job.lectureNumber);

    if (prior && changed) {
      const stillPending = await this.storage.removePendingHandoff(
        prior.lectureKey,
        prior.contentHash,
      );
      if (!stillPending) {
        try {
          await this.storage.addOverflowNotice({
            lectureKey: job.lectureKey,
            staleLectureKey: prior.lectureKey,
            lectureDate: job.lectureDate,
            capturedAt: job.capturedAt,
            reason: "stale_derived_identity",
          });
        } catch (error) {
          if (!(error instanceof OverflowNoticeFullError)) throw error;
        }
      }
    }

    if (numberSource === "derived") {
      await this.storage.recordDerivedIdentity({
        sourceUrl: job.sourceUrl,
        kind: job.kind,
        lectureNumber: job.lectureNumber,
        lectureKey: job.lectureKey,
        contentHash: job.contentHash,
        capturedAt: job.capturedAt,
      });
      return;
    }
    // An explicit title is authoritative: it confirms and clears any derived
    // record, and never creates one.
    await this.storage.clearDerivedIdentity(job.sourceUrl);
  }

  private async recordOutcome(job: NativeTranscriptJob, status: string, action: LastOutcome["action"]): Promise<void> {
    await this.storage.recordOutcome({
      status,
      lectureKey: job.lectureKey,
      contentHash: job.contentHash,
      message: statusLabel(status),
      action,
    });
    await this.notifyTerminal(job.lectureKey, job.contentHash, status);
  }

  private async notifyTerminalTransitions(previous: UploaderStatus | null, next: UploaderStatus): Promise<void> {
    const prior = new Map<string, string>();
    for (const job of previous?.jobs ?? []) {
      prior.set(`${job.lectureKey}|${job.contentHash}`, job.status);
    }
    for (const job of next.jobs) {
      if (prior.get(`${job.lectureKey}|${job.contentHash}`) === job.status) continue;
      await this.notifyTerminal(job.lectureKey, job.contentHash, job.status);
    }
  }

  private async notificationsAreEnabled(): Promise<boolean> {
    try {
      return await this.readNotificationsEnabled();
    } catch {
      // A settings read is best-effort: an unreadable store must not suppress
      // an otherwise valid terminal notification.
      return true;
    }
  }

  private async notifyTerminal(lectureKey: string, contentHash: string | null, status: string): Promise<void> {
    const mode = this.client.getSaveSettings
      ? (await this.client.getSaveSettings().catch(() => null))?.mode ?? "github"
      : "github";
    const title = terminalNotificationTitle(status, mode);
    const notifications = this.notifications;
    if (!title || !notifications) return;
    if (!(await this.notificationsAreEnabled())) return;
    const key = `${lectureKey}|${contentHash ?? ""}|${status}`;
    if (this.notifiedTerminal.has(key)) return;
    this.notifiedTerminal.add(key);
    try {
      const result = notifications.create(notificationId(lectureKey), {
        type: "basic",
        iconUrl: "icons/icon128.png",
        title,
        message: `${jobStatusLabel(status, mode)} · ${lectureKey}`,
      });
      if (result && typeof (result as Promise<unknown>).catch === "function") {
        void (result as Promise<unknown>).catch(() => undefined);
      }
    } catch {
      this.notifiedTerminal.delete(key);
    }
  }

  private markInteractive(): void {
    this.interactiveLeaseUntil = this.now() + INTERACTIVE_LEASE_MS;
  }

  private closeAlarmPortIfIdle(): void {
    if (this.alarmCycleActive || this.interactiveLeaseUntil > this.now()) return;
    if (this.lastDrainState !== "idle" && this.lastDrainState !== "waiting_for_backoff") return;
    this.client.disconnect();
  }

  private readExtensionVersion(): string {
    const version = this.runtime?.getManifest?.().version;
    return typeof version === "string" && version.length > 0 ? version : "0.1.0";
  }
}

const runtime = runtimeApi();
if (runtime?.onMessage && chromeApi()?.alarms) {
  const coordinator = new BackgroundCoordinator();
  void coordinator.start();
}
