/**
 * Durable GitHub-authorization code page.
 *
 * The popup closes as soon as it opens another tab, so the device-flow
 * user_code must live on a page that survives focus loss. This page is opened
 * by the popup with `?code=&url=&expires=&step=` and shows the code alongside
 * the GitHub approval link, with a manual-entry fallback for environments where
 * the prefilled `?user_code=` query is stripped. GitHub is never opened
 * automatically: this page is the landing surface and the user clicks through
 * to the approval page when ready.
 *
 * While open, the page also watches extension state so private-repository
 * Step 1 -> Step 2 transitions immediately replace the consumed discovery code
 * with the new publishing code, and completion replaces the card with a
 * connected confirmation.
 */

import type { BackgroundResponse, ExtensionMessage } from "./background";
import { STORAGE_KEY } from "./extension-storage";
import { GITHUB_DEVICE_TX_STORAGE_KEY } from "./github-config";
import {
  EXPIRY_MILESTONE_ANNOUNCEMENTS,
  expiryMilestone,
  type ExpiryMilestone,
  type ExtensionSnapshot,
} from "./status";

interface RuntimeMessageApi {
  sendMessage?(
    message: ExtensionMessage,
    callback: (response: BackgroundResponse) => void,
  ): void;
}

type StorageChangeListener = (
  changes: Record<string, { oldValue?: unknown; newValue?: unknown }>,
  areaName: string,
) => void;

interface StorageOnChangedApi {
  addListener(listener: StorageChangeListener): void;
  removeListener?(listener: StorageChangeListener): void;
}

interface AuthChromeApi {
  runtime?: RuntimeMessageApi;
  storage?: {
    onChanged?: StorageOnChangedApi;
  };
}

const DEFAULT_STATUS_POLL_MS = 5_000;

function element<T extends HTMLElement>(id: string): T {
  const value = document.getElementById(id);
  if (!value) throw new Error(`missing auth element: ${id}`);
  return value as T;
}

const authStatus = element<HTMLParagraphElement>("auth-status");
const authCopy = element<HTMLParagraphElement>("auth-copy");
const authCodeRow = element<HTMLElement>("auth-code-row");
const authCode = element<HTMLElement>("auth-code");
const authCopyCode = element<HTMLButtonElement>("auth-copy-code");
const authExpiry = element<HTMLParagraphElement>("auth-expiry");
const authAnnounce = element<HTMLParagraphElement>("auth-announce");
const authGitHubLink = element<HTMLAnchorElement>("auth-github-link");
const authFallback = element<HTMLParagraphElement>("auth-fallback");

let expiryTimer: ReturnType<typeof setInterval> | null = null;
let statusPollTimer: ReturnType<typeof setInterval> | null = null;
let storageListener: StorageChangeListener | null = null;
let storageOnChangedRef: StorageOnChangedApi | null = null;
let announcedMilestone: ExpiryMilestone | null = null;
let activeCode: string | null = null;
let activeStep: string | null = null;
let sawDiscoveryStep = false;
let copyListenerInstalled = false;

function authChromeApi(): AuthChromeApi | undefined {
  return (globalThis as { chrome?: AuthChromeApi }).chrome;
}

export function isSafeGitHubUrl(value: string | null): value is string {
  if (!value) return false;
  try {
    const url = new URL(value);
    return (
      url.protocol === "https:" &&
      (url.hostname === "github.com" || url.hostname === "www.github.com")
    );
  } catch {
    return false;
  }
}

export function authPageParams(search: string): {
  code: string | null;
  url: string | null;
  expires: string | null;
  step: string | null;
} {
  const params = new URLSearchParams(search);
  const code = params.get("code");
  const url = params.get("url");
  const expires = params.get("expires");
  const step = params.get("step");
  return {
    code: code && code.trim() !== "" ? code.trim() : null,
    url: url && url.trim() !== "" ? url.trim() : null,
    expires: expires && expires.trim() !== "" ? expires.trim() : null,
    step: step && step.trim() !== "" ? step.trim() : null,
  };
}

export function formatExpiry(expiresAt: string | null, nowMs: number): string {
  if (!expiresAt) return "Waiting for approval on GitHub…";
  const remainingMs = Date.parse(expiresAt) - nowMs;
  if (!Number.isFinite(remainingMs)) return "Waiting for approval on GitHub…";
  if (remainingMs <= 0) return "This code expired. Press Connect GitHub for a new one.";
  const totalSeconds = Math.ceil(remainingMs / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `Waiting for approval on GitHub… expires in ${minutes}:${String(seconds).padStart(2, "0")}`;
}

async function copyText(text: string): Promise<boolean> {
  try {
    const clipboard = (
      globalThis as {
        navigator?: { clipboard?: { writeText(value: string): Promise<void> } };
      }
    ).navigator?.clipboard;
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

function stopExpiryTimer(): void {
  if (expiryTimer !== null) {
    clearInterval(expiryTimer);
    expiryTimer = null;
  }
}

function stopStatusPollTimer(): void {
  if (statusPollTimer !== null) {
    clearInterval(statusPollTimer);
    statusPollTimer = null;
  }
}

function detachStorageListener(): void {
  if (storageListener && storageOnChangedRef?.removeListener) {
    storageOnChangedRef.removeListener(storageListener);
  }
  storageListener = null;
  storageOnChangedRef = null;
}

function syncLocationQuery(params: {
  code: string;
  url: string | null;
  expires: string | null;
  step: string | null;
}): void {
  try {
    const history = (globalThis as { history?: History }).history;
    const loc = globalThis.location;
    if (!history?.replaceState || !loc) return;
    const next = new URLSearchParams();
    next.set("code", params.code);
    if (params.url) next.set("url", params.url);
    if (params.expires) next.set("expires", params.expires);
    if (params.step === "discovery") next.set("step", "discovery");
    const target = `${loc.pathname}?${next.toString()}`;
    history.replaceState(null, "", target);
  } catch {
    // History updates are best-effort only.
  }
}

function renderChallenge(
  params: {
    code: string | null;
    url: string | null;
    expires: string | null;
    step: string | null;
  },
  now: () => number,
  fromLiveUpdate: boolean,
): void {
  const { code, url, expires, step } = params;
  const previousCode = activeCode;
  const codeChanged = code !== null && previousCode !== null && code !== previousCode;
  const enteredStepTwo =
    code !== null && step !== "discovery" && (sawDiscoveryStep || activeStep === "discovery");

  if (step === "discovery") {
    sawDiscoveryStep = true;
  }
  activeCode = code;
  activeStep = step;

  if (code) {
    authCode.textContent = code;
    authCodeRow.classList.remove("hidden");
    authStatus.textContent =
      enteredStepTwo && (codeChanged || fromLiveUpdate)
        ? "Step 1 complete! Now approve Step 2 with this new code."
        : "This is your code. Open the GitHub approval page when you are ready.";
  } else {
    authCodeRow.classList.add("hidden");
    authCode.textContent = "";
    authStatus.textContent = "No code was supplied. Press Connect GitHub in the popup.";
  }

  if (!code) {
    authCopy.textContent = "Start the connection from the extension popup to get a code.";
  } else if (step === "discovery") {
    authCopy.textContent =
      "Step 1 of 2 (private repository): Approve on GitHub to look up your repository ID. This page will automatically update with your Step 2 code once approved.";
  } else if (enteredStepTwo) {
    authCopy.textContent =
      "Step 2 of 2 (private repository): Open the GitHub approval page and enter this new code to grant repository-scoped publishing access.";
  } else {
    authCopy.textContent =
      "Approve the Lecture Transcripts app on GitHub when you are ready. Access stays limited to your selected repository.";
  }
  authFallback.classList.toggle("hidden", !code);

  const safeUrl = isSafeGitHubUrl(url) ? url : null;
  if (safeUrl) {
    authGitHubLink.href = safeUrl;
    authGitHubLink.classList.remove("hidden");
  } else {
    authGitHubLink.classList.add("hidden");
    authGitHubLink.removeAttribute("href");
    if (code) authFallback.classList.remove("hidden");
  }

  if (fromLiveUpdate && code) {
    syncLocationQuery({ code, url: safeUrl, expires, step });
  }

  const update = () => {
    authExpiry.textContent = code ? formatExpiry(expires, now()) : "";
    authExpiry.classList.toggle("hidden", !code);
    if (code) {
      const milestone = expiryMilestone(expires, now());
      if (milestone !== announcedMilestone) {
        announcedMilestone = milestone;
        authAnnounce.textContent =
          enteredStepTwo && codeChanged && milestone === "ready"
            ? "Step 1 complete. A new Step 2 authorization code is ready."
            : EXPIRY_MILESTONE_ANNOUNCEMENTS[milestone];
      }
    }
  };
  stopExpiryTimer();
  announcedMilestone = null;
  update();
  if (code && expires) {
    expiryTimer = setInterval(update, 1000);
  }
}

function renderTerminal(statusText: string, copyTextValue: string, announcement: string): void {
  stopExpiryTimer();
  stopStatusPollTimer();
  activeCode = null;
  activeStep = null;
  announcedMilestone = null;
  authCode.textContent = "";
  authCodeRow.classList.add("hidden");
  authGitHubLink.classList.add("hidden");
  authGitHubLink.removeAttribute("href");
  authFallback.classList.add("hidden");
  authExpiry.textContent = "";
  authExpiry.classList.add("hidden");
  authStatus.textContent = statusText;
  authCopy.textContent = copyTextValue;
  authAnnounce.textContent = announcement;
}

function sendBackgroundMessage(message: ExtensionMessage): Promise<BackgroundResponse | null> {
  return new Promise((resolve) => {
    const sendMessage = authChromeApi()?.runtime?.sendMessage;
    if (!sendMessage) {
      resolve(null);
      return;
    }
    try {
      sendMessage(message, (response) => {
        resolve(response ?? null);
      });
    } catch {
      resolve(null);
    }
  });
}

export function applyAuthSnapshot(
  snapshot: ExtensionSnapshot | null | undefined,
  options: { now?: () => number } = {},
): void {
  const status = snapshot?.uploader;
  if (!status) return;
  const now = options.now ?? (() => Date.now());
  const destination = snapshot.destination;

  if (status.authState === "authorizing" && status.authorization.userCode) {
    const step = destination?.authPurpose === "discovery" ? "discovery" : "publish";
    const link =
      status.authorization.verificationUriComplete ?? status.authorization.verificationUri;
    const isSame =
      activeCode === status.authorization.userCode &&
      activeStep === step &&
      authGitHubLink.getAttribute("href") === (isSafeGitHubUrl(link) ? link : null);
    if (!isSame) {
      renderChallenge(
        {
          code: status.authorization.userCode,
          url: link,
          expires: status.authorization.expiresAt,
          step,
        },
        now,
        true,
      );
    }
    return;
  }

  if (status.authState === "connected") {
    const repoLabel = destination ? `${destination.owner}/${destination.repo}` : null;
    renderTerminal(
      "GitHub is connected.",
      repoLabel
        ? `Authorization complete for ${repoLabel}. You can close this tab.`
        : "Authorization complete. You can close this tab.",
      "GitHub is connected.",
    );
    return;
  }

  if (status.authState === "target_repository_unavailable") {
    renderTerminal(
      "Repository access could not be verified.",
      "Install the Lecture Transcripts GitHub App on your repository, confirm main has at least one commit, then reopen the popup to try again.",
      "Repository access could not be verified.",
    );
    return;
  }

  renderTerminal(
    "This code is no longer active.",
    "Reopen the extension popup and click Connect GitHub to get a new code.",
    "This code is no longer active.",
  );
}

export function installAuthPage(
  search: string,
  options: { now?: () => number; pollIntervalMs?: number } = {},
): void {
  const now = options.now ?? (() => Date.now());
  const pollIntervalMs = options.pollIntervalMs ?? DEFAULT_STATUS_POLL_MS;

  stopExpiryTimer();
  stopStatusPollTimer();
  detachStorageListener();
  activeCode = null;
  activeStep = null;
  sawDiscoveryStep = false;

  const initial = authPageParams(search);
  renderChallenge(initial, now, false);

  if (!copyListenerInstalled) {
    copyListenerInstalled = true;
    authCopyCode.addEventListener("click", () => {
      const value = authCode.textContent?.trim();
      if (!value) return;
      void copyText(value).then((copied) => {
        flashButton(authCopyCode, copied ? "Copied" : "Copy failed");
      });
    });
  }

  const chrome = authChromeApi();
  if (!chrome?.runtime?.sendMessage) return;

  let inFlight = false;
  let queuedSnapshot = false;
  const syncFromBackground = (type: "popup_snapshot" | "popup_status") => {
    if (inFlight) {
      if (type === "popup_snapshot") queuedSnapshot = true;
      return;
    }
    inFlight = true;
    void sendBackgroundMessage({ type })
      .then((response) => {
        if (response?.snapshot) {
          applyAuthSnapshot(response.snapshot, { now });
        }
      })
      .finally(() => {
        inFlight = false;
        if (queuedSnapshot) {
          queuedSnapshot = false;
          syncFromBackground("popup_snapshot");
        }
      });
  };

  // Reconcile immediately on open/reload in case Step 1 already moved to Step 2
  // or completed before this tab was focused/reloaded.
  syncFromBackground("popup_snapshot");

  // Keep polling through the background service worker while a code is active
  // (rate-limited by GitHubAuthManager.isPollDue) so MV3 suspension never
  // delays Step 1 -> Step 2 or connected updates.
  if (pollIntervalMs > 0) {
    statusPollTimer = setInterval(() => {
      if (!activeCode) {
        stopStatusPollTimer();
        return;
      }
      syncFromBackground("popup_status");
    }, pollIntervalMs);
  }

  const onChanged = chrome.storage?.onChanged;
  if (onChanged?.addListener) {
    storageListener = (changes, areaName) => {
      if (areaName !== "local") return;
      if (STORAGE_KEY in changes || GITHUB_DEVICE_TX_STORAGE_KEY in changes) {
        syncFromBackground("popup_snapshot");
      }
    };
    storageOnChangedRef = onChanged;
    onChanged.addListener(storageListener);
  }
}

const isTest = typeof (globalThis as { __AUTH_PAGE_TEST__?: boolean }).__AUTH_PAGE_TEST__ === "boolean";
if (!isTest) {
  installAuthPage(globalThis.location?.search ?? "");
}
