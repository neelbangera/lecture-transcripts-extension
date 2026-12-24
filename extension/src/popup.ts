import type { BackgroundResponse, ExtensionMessage } from "./background";
import { DEFAULT_GITHUB_APP_INSTALL_URL } from "./github-config";
import {
  canDiscardJob,
  canRetryJob,
  clearableJobs,
  clearConflictsConfirmText,
  clearNoticesConfirmText,
  clearUploadedConfirmText,
  conflictJobs,
  discardConfirmText,
} from "./job-actions";
import {
  EXPIRY_MILESTONE_ANNOUNCEMENTS,
  displayTitleFor,
  expiryMilestone,
  formatCapturedAt,
  formatLectureDate,
  identityFromSummary,
  jobStatusLabel,
  statusLabel,
  type DestinationSummary,
  type SaveSummary,
  type ExpiryMilestone,
  type ExtensionSnapshot,
  type JobSummary,
  type OverflowNotice,
  type UploaderStatus,
} from "./status";
import { isSaveMode, usesGitHub, type SaveMode } from "./save-mode";
import { canOpenOptionsPage, openOptionsPage } from "./settings-actions";

interface TabsApi {
  create(createProperties: { url: string }): void;
}

interface RuntimeMessageApi {
  id?: string;
  getURL?(path: string): string;
  sendMessage(message: ExtensionMessage, callback: (response: BackgroundResponse) => void): void;
  openOptionsPage?(callback?: () => void): void | Promise<void>;
}

interface ChromeApi {
  runtime?: RuntimeMessageApi;
  tabs?: TabsApi;
}

const chromeApi = (globalThis as { chrome?: ChromeApi }).chrome;

function element<T extends HTMLElement>(id: string): T {
  const value = document.getElementById(id);
  if (!value) throw new Error(`missing popup element: ${id}`);
  return value as T;
}

const connectionSummary = element<HTMLParagraphElement>("connection-summary");
const drainState = element<HTMLSpanElement>("drain-state");
const destinationSetup = element<HTMLElement>("destination-setup");
const destinationSetupHeading = element<HTMLHeadingElement>("destination-setup-heading");
const destinationSetupCopy = element<HTMLParagraphElement>("destination-setup-copy");
const destinationRepoInput = element<HTMLInputElement>("destination-repo-input");
const saveDestinationButton = element<HTMLButtonElement>("save-destination-button");
const installAppLink = element<HTMLAnchorElement>("install-app-link");
const authorization = element<HTMLElement>("authorization");
const authorizationCopy = element<HTMLParagraphElement>("authorization-copy");
const authorizationCodeRow = element<HTMLElement>("authorization-code-row");
const authorizationCode = element<HTMLElement>("authorization-code");
const copyCodeButton = element<HTMLButtonElement>("copy-code-button");
const authorizationExpiry = element<HTMLParagraphElement>("authorization-expiry");
const authorizationAnnounce = element<HTMLParagraphElement>("authorization-announce");
const authorizationLink = element<HTMLAnchorElement>("authorization-link");
const connectButton = element<HTMLButtonElement>("connect-button");
const resetButton = element<HTMLButtonElement>("reset-button");
const resetDestinationButton = element<HTMLButtonElement>("reset-destination-button");
const refreshButton = element<HTMLButtonElement>("refresh-button");
const settingsButton = element<HTMLButtonElement>("settings-button");
const lastOutcome = element<HTMLParagraphElement>("last-outcome");
const pendingSection = element<HTMLElement>("pending-section");
const pendingCount = element<HTMLSpanElement>("pending-count");
const pendingCopy = element<HTMLParagraphElement>("pending-copy");
const overflowSection = element<HTMLElement>("overflow-section");
const overflowCount = element<HTMLSpanElement>("overflow-count");
const overflowList = element<HTMLUListElement>("overflow-list");
const clearNoticesButton = element<HTMLButtonElement>("clear-notices-button");
const connectPrompt = element<HTMLElement>("connect-prompt");
const connectPromptButton = element<HTMLButtonElement>("connect-prompt-button");
const attentionSection = element<HTMLElement>("attention-section");
const attentionCount = element<HTMLSpanElement>("attention-count");
const attentionList = element<HTMLUListElement>("attention-list");
const queueSection = element<HTMLElement>("queue-section");
const queueCount = element<HTMLSpanElement>("queue-count");
const queueCopy = element<HTMLParagraphElement>("queue-copy");
const jobList = element<HTMLUListElement>("job-list");
const clearUploadedButton = element<HTMLButtonElement>("clear-uploaded-button");
const clearConflictsButton = element<HTMLButtonElement>("clear-conflicts-button");
const loadMoreButton = element<HTMLButtonElement>("load-more-button");
const versions = element<HTMLSpanElement>("versions");
const destinationBadge = element<HTMLSpanElement>("destination-badge");
const saveModeChoices = element<HTMLElement>("save-mode-choices");
const githubSetup = element<HTMLElement>("github-setup");
const localSetup = element<HTMLElement>("local-setup");
const useLocalButton = element<HTMLButtonElement>("use-local-button");
const saveModeButton = element<HTMLButtonElement>("save-mode-button");
const queueHeading = element<HTMLHeadingElement>("queue-heading");
const saveModeRadios = Array.from(
  saveModeChoices.querySelectorAll<HTMLInputElement>('input[name="save-mode"]'),
);

let loadedJobs: JobSummary[] = [];
let nextBeforeJobId: number | null = null;
let loading = false;
let currentDestination: DestinationSummary | null | undefined = undefined;
let currentSave: SaveSummary | null | undefined = undefined;
/** Once the person picks a mode in setup, renders stop resetting the choice. */
let modeTouched = false;
/** Challenges whose auth page has already been opened this popup session. */
const openedChallenges = new Set<string>();
let expiryTimer: ReturnType<typeof setInterval> | null = null;
let currentExpiresAt: string | null = null;
let announcedMilestone: ExpiryMilestone | null = null;

type NoticeVariant = "info" | "success" | "warn" | "error";

const OUTCOME_SUCCESS = new Set(["uploaded", "unchanged", "discarded", "reset", "destination_reset"]);
const OUTCOME_WARN = new Set([
  "retryable_error",
  "not_ready",
  "waiting_for_uploader",
  "skipped_section",
]);

function outcomeVariant(status: string): NoticeVariant {
  if (OUTCOME_SUCCESS.has(status)) return "success";
  if (status === "permanent_conflict" || status.startsWith("rejected_")) {
    return "error";
  }
  if (OUTCOME_WARN.has(status)) return "warn";
  return "info";
}

type JobChipVariant = "info" | "success" | "warn" | "error";

const JOB_SUCCESS = new Set(["uploaded", "unchanged"]);
const JOB_WARN = new Set(["retryable_error", "not_ready", "waiting_for_uploader"]);

function jobChipVariant(status: string): JobChipVariant {
  if (JOB_SUCCESS.has(status)) return "success";
  if (status === "permanent_conflict" || status.startsWith("rejected_")) return "error";
  if (JOB_WARN.has(status)) return "warn";
  return "info";
}

function setOutcome(message: string, variant: NoticeVariant = "info"): void {
  lastOutcome.textContent = message;
  lastOutcome.classList.remove(
    "notice-info",
    "notice-success",
    "notice-warn",
    "notice-error",
  );
  lastOutcome.classList.add(`notice-${variant}`);
}

function send(message: ExtensionMessage): Promise<BackgroundResponse> {
  return new Promise((resolve) => {
    if (!chromeApi?.runtime?.sendMessage) {
      resolve({ ok: false, errorCategory: "host_unavailable", message: "Extension runtime is unavailable" });
      return;
    }
    chromeApi.runtime.sendMessage(message, (response) => {
      resolve(response ?? { ok: false, errorCategory: "internal", message: "No response from extension" });
    });
  });
}

function setBusy(value: boolean): void {
  loading = value;
  connectButton.disabled = value;
  connectPromptButton.disabled = value;
  resetButton.disabled = value;
  resetDestinationButton.disabled = value;
  refreshButton.disabled = value;
  saveDestinationButton.disabled = value;
  useLocalButton.disabled = value;
  for (const radio of saveModeRadios) radio.disabled = value;
  destinationRepoInput.disabled = value;
  clearUploadedButton.disabled = value;
  clearConflictsButton.disabled = value;
  clearNoticesButton.disabled = value;
  loadMoreButton.disabled = value;
}

function isSafeGitHubUrl(value: string | null): value is string {
  if (!value) return false;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && (url.hostname === "github.com" || url.hostname === "www.github.com");
  } catch {
    return false;
  }
}

function openExternal(url: string): void {
  try {
    chromeApi?.tabs?.create({ url });
    return;
  } catch {
    // Fall through to window.open when the tabs bridge is unavailable.
  }
  try {
    window.open(url, "_blank", "noopener,noreferrer");
  } catch {
    // The visible link remains as the fallback.
  }
}

function authPageUrl(
  auth: UploaderStatus["authorization"],
  link: string | null,
  step: "discovery" | "publish" | null,
): string | null {
  const base =
    chromeApi?.runtime?.getURL?.("auth.html") ??
    (() => {
      try {
        return new URL("auth.html", globalThis.location?.href ?? "").toString();
      } catch {
        return null;
      }
    })();
  if (!base) return null;
  const params = new URLSearchParams();
  if (auth.userCode) params.set("code", auth.userCode);
  if (link) params.set("url", link);
  if (auth.expiresAt) params.set("expires", auth.expiresAt);
  if (step === "discovery") params.set("step", "discovery");
  const query = params.toString();
  return query === "" ? base : `${base}?${query}`;
}

async function copyText(text: string): Promise<boolean> {
  try {
    const clipboard = (globalThis as { navigator?: { clipboard?: { writeText(value: string): Promise<void> } } }).navigator?.clipboard;
    if (clipboard?.writeText) {
      await clipboard.writeText(text);
      return true;
    }
  } catch {
    // Clipboard access can be denied; report failure instead of throwing.
  }
  return false;
}

function flashButton(button: HTMLButtonElement, label: string): void {
  const original = button.textContent;
  button.textContent = label;
  setTimeout(() => {
    button.textContent = original;
  }, 1500);
}

function stopExpiryCountdown(): void {
  if (expiryTimer !== null) {
    clearInterval(expiryTimer);
    expiryTimer = null;
  }
  currentExpiresAt = null;
  announcedMilestone = null;
  authorizationExpiry.textContent = "";
  authorizationExpiry.classList.add("hidden");
  authorizationAnnounce.textContent = "";
}

function renderExpiry(expiresAt: string | null): void {
  stopExpiryCountdown();
  currentExpiresAt = expiresAt;
  const update = () => {
    if (!currentExpiresAt) {
      authorizationExpiry.textContent = "Waiting for approval on GitHub…";
      authorizationExpiry.classList.remove("hidden");
      return;
    }
    const remainingMs = Date.parse(currentExpiresAt) - Date.now();
    if (!Number.isFinite(remainingMs)) {
      authorizationExpiry.textContent = "Waiting for approval on GitHub…";
      authorizationExpiry.classList.remove("hidden");
      return;
    }
    if (remainingMs <= 0) {
      stopExpiryCountdown();
      authorizationExpiry.textContent = "This code expired. Press Connect GitHub for a new one.";
      authorizationExpiry.classList.remove("hidden");
      return;
    }
    const totalSeconds = Math.ceil(remainingMs / 1000);
    const minutes = Math.floor(totalSeconds / 60);
    const seconds = totalSeconds % 60;
    authorizationExpiry.textContent = `Waiting for approval on GitHub… expires in ${minutes}:${String(seconds).padStart(2, "0")}`;
    authorizationExpiry.classList.remove("hidden");
    // The visual tick stays out of the live region; only the three
    // milestones are announced to assistive technology.
    const milestone = expiryMilestone(currentExpiresAt, Date.now());
    if (milestone !== announcedMilestone) {
      announcedMilestone = milestone;
      authorizationAnnounce.textContent = EXPIRY_MILESTONE_ANNOUNCEMENTS[milestone];
    }
  };
  update();
  if (currentExpiresAt) {
    expiryTimer = setInterval(update, 1000);
  }
}

function currentMode(): SaveMode {
  return currentSave?.mode ?? "github";
}

function selectedMode(): SaveMode {
  const value = saveModeRadios.find((radio) => radio.checked)?.value;
  return isSaveMode(value) ? value : currentMode();
}

/** Show the repository field for GitHub modes, the local button otherwise. */
function renderSetupParts(): void {
  const local = !saveModeChoices.classList.contains("hidden") && selectedMode() === "local";
  githubSetup.classList.toggle("hidden", local);
  localSetup.classList.toggle("hidden", !local);
}

function renderDestinationSetup(
  status: UploaderStatus | null,
  destination: DestinationSummary | null | undefined,
): void {
  const mode = currentMode();
  const needsSetup = destination === null && mode !== "local";
  const unavailable = usesGitHub(mode) && status?.authState === "target_repository_unavailable";
  const show = needsSetup || unavailable;
  destinationSetup.classList.toggle("hidden", !show);
  if (!show) return;

  const installUrl = destination?.appInstallUrl ?? DEFAULT_GITHUB_APP_INSTALL_URL;
  if (isSafeGitHubUrl(installUrl)) {
    installAppLink.href = installUrl;
  }

  if (unavailable && destination) {
    saveModeChoices.classList.add("hidden");
    destinationSetupHeading.textContent = "Check repository access";
    destinationSetupCopy.textContent =
      `Install the Lecture Transcripts GitHub App on ${destination.owner}/${destination.repo}, confirm main has at least one commit, then click Save & Connect GitHub.`;
    if (destinationRepoInput.value.trim() === "") {
      destinationRepoInput.value = `${destination.owner}/${destination.repo}`;
    }
  } else {
    saveModeChoices.classList.remove("hidden");
    destinationSetupHeading.textContent = "Where should transcripts go?";
    if (!modeTouched) {
      for (const radio of saveModeRadios) radio.checked = radio.value === mode;
    }
    destinationSetupCopy.textContent =
      "Install the GitHub App on your transcripts repository (main needs at least one commit), then enter OWNER/REPO.";
  }
  renderSetupParts();
}

function renderAuthorization(
  status: UploaderStatus | null,
  destination: DestinationSummary | null | undefined,
): void {
  const auth = status?.authorization;
  if (!status || status.authState !== "authorizing" || !auth) {
    authorization.classList.add("hidden");
    authorizationCopy.textContent = "";
    authorizationCodeRow.classList.add("hidden");
    authorizationCode.textContent = "";
    authorizationLink.classList.add("hidden");
    authorizationLink.removeAttribute("href");
    stopExpiryCountdown();
    return;
  }

  authorization.classList.remove("hidden");
  const isDiscovery = destination?.authPurpose === "discovery";
  authorizationCopy.textContent = auth.userCode
    ? isDiscovery
      ? "Step 1 of 2 (private repository): Approve on GitHub to look up your repository, then approve once more for publishing access."
      : "Your code page is open in a new tab. Approve the Lecture Transcripts app on GitHub when you are ready."
    : "Finish the GitHub authorization in your browser.";

  if (auth.userCode) {
    authorizationCode.textContent = auth.userCode;
    authorizationCodeRow.classList.remove("hidden");
    copyCodeButton.hidden = false;
    copyCodeButton.textContent = "Copy code";
  } else {
    authorizationCodeRow.classList.add("hidden");
    authorizationCode.textContent = "";
  }

  const link = auth.verificationUriComplete ?? auth.verificationUri;
  const safeLink = isSafeGitHubUrl(link) ? link : null;
  if (safeLink) {
    authorizationLink.href = safeLink;
    authorizationLink.classList.remove("hidden");
  } else {
    authorizationLink.classList.add("hidden");
    authorizationLink.removeAttribute("href");
  }

  // The popup closes as soon as another tab opens, so the durable code lives
  // on the auth page and in the clipboard rather than only in this card.
  const challengeKey = auth.userCode ?? safeLink ?? "";
  if (challengeKey !== "" && !openedChallenges.has(challengeKey)) {
    openedChallenges.add(challengeKey);
    if (auth.userCode) {
      void copyText(auth.userCode).then((copied) => {
        if (copied) flashButton(copyCodeButton, "Copied");
      });
    }
    const target = authPageUrl(auth, safeLink, destination?.authPurpose ?? null);
    if (target) {
      openExternal(target);
    } else if (safeLink) {
      openExternal(safeLink);
    }
  }

  renderExpiry(auth.expiresAt);
}

interface RowParts {
  id: string;
  title: string;
  sub: string;
  status: string;
  variant: JobChipVariant;
  meta: string;
}

/**
 * One selectable row. `ui/rows.js` shows `[data-detail]` and the buttons in the
 * action bar for the selected row, so they stay in the row as plain markup.
 */
function buildRow(parts: RowParts): { item: HTMLLIElement; actions: HTMLDivElement } {
  const item = document.createElement("li");
  item.className = "row job";
  item.dataset.rowId = parts.id;

  const mark = document.createElement("span");
  mark.className = `mark mark-${parts.variant}`;
  mark.setAttribute("aria-hidden", "true");
  const title = document.createElement("span");
  title.className = "row-title job-title";
  title.textContent = parts.title;
  title.title = parts.title;
  const sub = document.createElement("span");
  sub.className = "row-sub";
  sub.textContent = parts.sub;
  const state = document.createElement("span");
  state.className = `row-state row-state-${parts.variant}`;
  // "Conflict — manual review needed" shows as "Conflict"; the bar has it all.
  state.textContent = parts.status.split(/ — |; /)[0];

  const more = document.createElement("div");
  more.className = "row-more";
  const detail = document.createElement("div");
  detail.dataset.detail = "";
  const full = document.createElement("strong");
  full.textContent = parts.status;
  const meta = document.createElement("span");
  meta.className = "job-meta";
  meta.textContent = parts.meta;
  detail.append(full, meta);
  const actions = document.createElement("div");
  actions.className = "button-row job-actions";
  more.append(detail, actions);

  item.append(mark, title, sub, state, more);
  return { item, actions };
}

function renderOverflow(notices: OverflowNotice[]): void {
  overflowCount.textContent = String(notices.length);
  overflowList.replaceChildren();
  overflowSection.classList.toggle("hidden", notices.length === 0);
  for (const [index, notice] of notices.entries()) {
    const noticeNumber = identityFromSummary({
      jobId: 0,
      lectureKey: notice.lectureKey,
      contentHash: "",
      status: "rejected_queue_full",
      attemptCount: 0,
      nextAttemptAt: null,
      updatedAt: null,
      targetPath: notice.lectureKey,
      lastErrorCategory: null,
      lastErrorHttpStatus: null,
      remoteContentHash: null,
      remoteFileKind: null,
      lectureDate: notice.lectureDate,
      displayTitle: notice.displayTitle ?? null,
    });
    const date = formatLectureDate(notice.lectureDate);
    const { item, actions } = buildRow({
      id: `notice-${notice.lectureKey}-${notice.capturedAt}-${index}`,
      title: displayTitleFor(noticeNumber.kind, noticeNumber.lectureNumber, notice.displayTitle),
      sub: date,
      status: statusLabel(notice.reason),
      variant: notice.reason === "stale_derived_identity" ? "warn" : "error",
      meta: notice.staleLectureKey
        ? `was ${notice.staleLectureKey}${date ? ` · ${date}` : ""}`
        : [date, `captured ${formatCapturedAt(notice.capturedAt)}`].filter(Boolean).join(" · "),
    });
    const dismiss = document.createElement("button");
    dismiss.className = "button secondary small";
    dismiss.type = "button";
    dismiss.textContent = "Dismiss";
    dismiss.addEventListener("click", () => {
      void dismissNotice(index);
    });
    actions.append(dismiss);
    overflowList.append(item);
  }
}

function renderJob(job: JobSummary): HTMLLIElement {
  const identity = identityFromSummary(job);
  const date = formatLectureDate(job.lectureDate);
  const remote = job.remoteFileKind === "malformed"
    ? "remote file is malformed"
    : job.remoteContentHash
      ? `remote hash ${job.remoteContentHash.slice(0, 8)}…`
      : job.remoteFileKind
        ? `remote ${job.remoteFileKind}`
        : "";
  const { item, actions } = buildRow({
    id: `job-${job.jobId}`,
    title: displayTitleFor(identity.kind, identity.lectureNumber, job.displayTitle),
    sub: job.targetPath.replace(/\.md$/, ""),
    status: jobStatusLabel(job.status, currentSave?.mode),
    variant: jobChipVariant(job.status),
    meta: [date, job.targetPath, remote].filter(Boolean).join(" · "),
  });

  const canRetry = canRetryJob(job.status);
  const canDiscard = canDiscardJob(job.status);
  if (canRetry) {
    const retry = document.createElement("button");
    retry.className = "button secondary small";
    retry.type = "button";
    retry.textContent = "Retry";
    retry.addEventListener("click", () => {
      void retryJob(job);
    });
    actions.append(retry);
  }
  if (canDiscard) {
    const discard = document.createElement("button");
    discard.className = "button danger small";
    discard.type = "button";
    discard.textContent = "Discard local row";
    discard.addEventListener("click", () => {
      void discardJob(job);
    });
    actions.append(discard);
  }
  if (job.remoteContentHash) {
    const copyHash = document.createElement("button");
    copyHash.className = "button secondary small";
    copyHash.type = "button";
    copyHash.textContent = "Copy hash";
    copyHash.addEventListener("click", () => {
      void copyText(job.remoteContentHash as string).then((copied) => {
        setOutcome(copied ? "Hash copied" : "Copy failed", copied ? "success" : "error");
      });
    });
    actions.append(copyHash);
  }
  if (actions.childElementCount === 0) actions.remove();
  return item;
}

function renderJobs(status: UploaderStatus | null, append = false): void {
  if (!append) {
    loadedJobs = [];
    jobList.replaceChildren();
    attentionList.replaceChildren();
  }
  const previousLength = loadedJobs.length;
  if (status) {
    const seen = new Set(loadedJobs.map((job) => job.jobId));
    for (const job of status.jobs) {
      if (!seen.has(job.jobId)) loadedJobs.push(job);
    }
    nextBeforeJobId = status.nextBeforeJobId;
  }
  const jobsToRender = append ? loadedJobs.slice(previousLength) : loadedJobs;
  for (const job of jobsToRender) {
    (jobChipVariant(job.status) === "error" ? attentionList : jobList).append(renderJob(job));
  }
  const total = status ? Object.values(status.counts).reduce((sum, count) => sum + count, 0) : loadedJobs.length;
  queueCount.textContent = String(Math.max(0, total - attentionList.childElementCount));
  queueCopy.classList.toggle("hidden", total > 0);
  attentionCount.textContent = String(attentionList.childElementCount);
  attentionSection.classList.toggle("hidden", attentionList.childElementCount === 0);
  queueSection.classList.toggle(
    "hidden",
    attentionList.childElementCount > 0 && jobList.childElementCount === 0 && nextBeforeJobId === null,
  );
  clearUploadedButton.classList.toggle("hidden", clearableJobs(loadedJobs).length === 0);
  clearConflictsButton.classList.toggle("hidden", conflictJobs(loadedJobs).length === 0);
  loadMoreButton.classList.toggle("hidden", nextBeforeJobId === null);
}

function render(snapshot: ExtensionSnapshot, append = false): void {
  const status = snapshot.uploader;
  currentDestination = snapshot.destination;
  currentSave = snapshot.save;
  const mode = currentMode();
  const github = usesGitHub(mode);
  const localFolder = `Downloads/${currentSave?.localFolder ?? "Lecture Transcripts"}`;
  const repoLabel = currentDestination
    ? `${currentDestination.owner}/${currentDestination.repo}`
    : null;

  if (mode === "local") {
    connectionSummary.textContent = `Saving to ${localFolder}`;
  } else if (currentDestination === null) {
    connectionSummary.textContent = "Choose where transcripts go to start";
  } else if (status) {
    connectionSummary.textContent = repoLabel
      ? `${statusLabel(status.authState)} · ${repoLabel}`
      : statusLabel(status.authState);
  } else {
    connectionSummary.textContent = "GitHub is not connected";
  }
  if (mode === "both" && repoLabel && status?.authState === "connected") {
    // Lead with both places so truncating a long repository name never hides the local copy.
    connectionSummary.textContent = `This computer + ${repoLabel}`;
  }
  queueHeading.textContent = mode === "local" ? "Lectures" : "Upload queue";
  queueCopy.textContent = mode === "local" ? "Nothing saved yet." : "No uploads queued.";

  drainState.textContent = status?.drainState ?? "idle";
  drainState.classList.toggle("hidden", drainState.textContent === "idle");
  const needsConnection = github && status !== null && currentDestination != null
    && (status.authState === "not_connected" || status.authState === "reauthorization_required");
  connectPrompt.classList.toggle("hidden", !needsConnection);
  connectPromptButton.textContent = status?.authState === "reauthorization_required"
    ? "Reconnect GitHub"
    : "Connect GitHub";
  versions.textContent = `Extension ${status?.extensionVersion ?? "—"}`;
  const badge = [
    github && repoLabel && currentDestination ? `${repoLabel} (${currentDestination.branch})` : null,
    mode !== "github" ? localFolder : null,
  ].filter(Boolean).join(" · ");
  if (badge) {
    destinationBadge.textContent = badge;
    destinationBadge.classList.remove("hidden");
  } else {
    destinationBadge.textContent = "";
    destinationBadge.classList.add("hidden");
  }

  pendingSection.classList.toggle("hidden", snapshot.pendingHandoffs === 0);
  pendingCount.textContent = String(snapshot.pendingHandoffs);
  pendingCopy.textContent = snapshot.pendingHandoffs > 0
    ? "Captured and waiting to enter the upload queue."
    : "No pending captures.";

  setOutcome(
    snapshot.lastOutcome
      ? `${jobStatusLabel(snapshot.lastOutcome.status, mode)}${snapshot.lastOutcome.lectureKey ? ` · ${snapshot.lastOutcome.lectureKey}` : ""}`
      : "",
    snapshot.lastOutcome ? outcomeVariant(snapshot.lastOutcome.status) : "info",
  );
  connectButton.textContent = status?.authState === "connected" ? "Reconnect GitHub" : "Connect GitHub";
  const githubControls = !github || currentDestination === null;
  connectButton.classList.toggle("hidden", githubControls);
  resetButton.classList.toggle("hidden", githubControls);
  resetDestinationButton.classList.toggle("hidden", githubControls);

  renderDestinationSetup(status, currentDestination);
  renderAuthorization(status, currentDestination);
  renderOverflow(snapshot.overflowNotices);
  renderJobs(status, append);
}

async function refresh(): Promise<void> {
  if (loading) return;
  setBusy(true);
  try {
    loadedJobs = [];
    nextBeforeJobId = null;
    const current = await send({ type: "popup_snapshot" });
    if (current.snapshot) render(current.snapshot);
    const response = await send({ type: "popup_status" });
    if (response.snapshot) render(response.snapshot);
  } finally {
    setBusy(false);
  }
}

async function loadMore(): Promise<void> {
  if (loading || nextBeforeJobId === null) return;
  setBusy(true);
  try {
    const response = await send({ type: "popup_status", beforeJobId: nextBeforeJobId });
    if (response.snapshot) render(response.snapshot, true);
  } finally {
    setBusy(false);
  }
}

async function saveAndConnectDestination(): Promise<void> {
  if (loading) return;
  const repository = destinationRepoInput.value.trim();
  if (!repository) {
    setOutcome("Enter a repository like owner/lecture-transcripts.", "error");
    destinationRepoInput.focus();
    return;
  }
  setBusy(true);
  try {
    const mode = saveModeChoices.classList.contains("hidden") ? currentMode() : selectedMode();
    if (mode !== currentMode()) {
      const switched = await send({ type: "popup_set_save_mode", mode });
      if (!switched.ok) {
        if (switched.snapshot) render(switched.snapshot);
        setOutcome(switched.message ?? "Could not change where transcripts go.", "error");
        return;
      }
    }
    const response = await send({
      type: "popup_save_destination",
      repository,
      connect: true,
    });
    if (response.snapshot) render(response.snapshot);
    if (!response.ok && response.message) setOutcome(response.message, "error");
  } finally {
    setBusy(false);
  }
}

async function useLocal(): Promise<void> {
  if (loading) return;
  setBusy(true);
  try {
    const response = await send({ type: "popup_set_save_mode", mode: "local" });
    if (response.snapshot) render(response.snapshot);
    if (!response.ok) setOutcome(response.message ?? "Could not change where transcripts go.", "error");
    else setOutcome(`Transcripts will save to Downloads/${response.snapshot?.save?.localFolder ?? "Lecture Transcripts"}.`, "success");
  } finally {
    setBusy(false);
  }
}

async function connect(): Promise<void> {
  if (loading) return;
  if (currentDestination === null) {
    destinationRepoInput.focus();
    setOutcome("Enter a GitHub repository first.", "warn");
    return;
  }
  setBusy(true);
  try {
    const response = await send({ type: "popup_connect" });
    if (response.snapshot) render(response.snapshot);
    if (!response.ok && response.message) setOutcome(response.message, "error");
  } finally {
    setBusy(false);
  }
}

async function resetDestination(): Promise<void> {
  if (loading) return;
  const queued = loadedJobs.length;
  const pending = pendingCount.textContent ?? "0";
  const message =
    `Switch to a new GitHub repository?\n\n` +
    `Pending captures: ${pending}. Queued/history rows loaded: ${queued}.\n` +
    `Turn OFF Automatic capture in Settings first.\n` +
    `This clears the local queue, saved GitHub connection, and repository setting so old captures cannot land in a new repository. It never deletes GitHub files.`;
  if (!window.confirm(message)) return;
  setBusy(true);
  try {
    const response = await send({ type: "popup_reset_destination" });
    if (response.snapshot) render(response.snapshot);
    if (!response.ok && response.message) setOutcome(response.message, "error");
    else if (response.ok) setOutcome("Repository cleared. Enter your new repository above.", "success");
  } finally {
    setBusy(false);
  }
}

async function reset(): Promise<void> {
  if (loading || !window.confirm("Reset the GitHub connection? Queued transcripts will be kept.")) return;
  setBusy(true);
  try {
    const response = await send({ type: "popup_reset" });
    if (response.snapshot) render(response.snapshot);
    if (!response.ok && response.message) setOutcome(response.message, "error");
  } finally {
    setBusy(false);
  }
}

async function retryJob(job: JobSummary): Promise<void> {
  if (loading) return;
  if (job.status === "permanent_conflict" && !window.confirm("Only retry after deleting or correcting the remote file in GitHub. Continue?")) return;
  setBusy(true);
  try {
    const response = await send({ type: "popup_retry", jobId: job.jobId });
    if (response.snapshot) render(response.snapshot);
    if (!response.ok && response.message) setOutcome(response.message, "error");
  } finally {
    setBusy(false);
  }
}

async function discardJob(job: JobSummary): Promise<void> {
  if (loading || !window.confirm(discardConfirmText(job))) return;
  setBusy(true);
  try {
    const response = await send({ type: "popup_discard", jobId: job.jobId });
    if (response.snapshot) render(response.snapshot);
    if (!response.ok && response.message) setOutcome(response.message, "error");
  } finally {
    setBusy(false);
  }
}

async function discardRows(targets: JobSummary[], confirmText: string, noun: string): Promise<void> {
  if (loading || targets.length === 0) return;
  if (!window.confirm(confirmText)) return;
  setBusy(true);
  let failures = 0;
  try {
    for (const job of targets) {
      const response = await send({ type: "popup_discard", jobId: job.jobId });
      if (!response.ok) failures += 1;
    }
  } finally {
    setBusy(false);
  }
  await refresh();
  if (failures > 0) {
    setOutcome(`${failures} ${noun} ${failures === 1 ? "row was" : "rows were"} not cleared.`, "error");
  }
}

async function clearUploaded(): Promise<void> {
  const targets = clearableJobs(loadedJobs);
  await discardRows(targets, clearUploadedConfirmText(targets.length), "uploaded");
}

async function clearConflicts(): Promise<void> {
  const targets = conflictJobs(loadedJobs);
  await discardRows(targets, clearConflictsConfirmText(targets.length), "conflict");
}

async function dismissNotice(index: number): Promise<void> {
  if (loading) return;
  setBusy(true);
  try {
    const response = await send({ type: "popup_dismiss_notice", index });
    if (response.snapshot) render(response.snapshot);
    if (!response.ok && response.message) setOutcome(response.message, "error");
  } finally {
    setBusy(false);
  }
}

async function clearNotices(count: number): Promise<void> {
  if (loading || count === 0 || !window.confirm(clearNoticesConfirmText(count))) return;
  setBusy(true);
  try {
    const response = await send({ type: "popup_clear_notices" });
    if (response.snapshot) render(response.snapshot);
    if (!response.ok && response.message) setOutcome(response.message, "error");
  } finally {
    setBusy(false);
  }
}

connectButton.addEventListener("click", () => void connect());
connectPromptButton.addEventListener("click", () => void connect());
saveDestinationButton.addEventListener("click", () => void saveAndConnectDestination());
useLocalButton.addEventListener("click", () => void useLocal());
for (const radio of saveModeRadios) {
  radio.addEventListener("change", () => {
    modeTouched = true;
    renderSetupParts();
  });
}
destinationRepoInput.addEventListener("keydown", (event) => {
  if (event.key === "Enter") {
    event.preventDefault();
    void saveAndConnectDestination();
  }
});
resetButton.addEventListener("click", () => void reset());
resetDestinationButton.addEventListener("click", () => void resetDestination());
refreshButton.addEventListener("click", () => void refresh());
clearUploadedButton.addEventListener("click", () => void clearUploaded());
clearConflictsButton.addEventListener("click", () => void clearConflicts());
clearNoticesButton.addEventListener("click", () => void clearNotices(overflowList.childElementCount));
loadMoreButton.addEventListener("click", () => void loadMore());
copyCodeButton.addEventListener("click", () => {
  const code = authorizationCode.textContent?.trim();
  if (!code) return;
  void copyText(code).then((copied) => {
    flashButton(copyCodeButton, copied ? "Copied" : "Copy failed");
  });
});

if (canOpenOptionsPage(chromeApi?.runtime)) {
  settingsButton.addEventListener("click", () => {
    if (!openOptionsPage(chromeApi?.runtime)) settingsButton.classList.add("hidden");
  });
  saveModeButton.addEventListener("click", () => {
    if (!openOptionsPage(chromeApi?.runtime)) saveModeButton.classList.add("hidden");
  });
} else {
  settingsButton.classList.add("hidden");
  saveModeButton.classList.add("hidden");
}

void refresh();
