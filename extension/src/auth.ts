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
 */

import {
  EXPIRY_MILESTONE_ANNOUNCEMENTS,
  expiryMilestone,
  type ExpiryMilestone,
} from "./status";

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
let announcedMilestone: ExpiryMilestone | null = null;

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

export function installAuthPage(search: string, options: { now?: () => number } = {}): void {
  const now = options.now ?? (() => Date.now());
  const { code, url, expires, step } = authPageParams(search);

  if (code) {
    authCode.textContent = code;
    authCodeRow.classList.remove("hidden");
    authStatus.textContent = "This is your code. Open the GitHub approval page when you are ready.";
  } else {
    authCodeRow.classList.add("hidden");
    authCode.textContent = "";
    authStatus.textContent = "No code was supplied. Press Connect GitHub in the popup.";
  }

  if (!code) {
    authCopy.textContent = "Start the connection from the extension popup to get a code.";
  } else if (step === "discovery") {
    authCopy.textContent =
      "Step 1 of 2 (private repository): Approve on GitHub to look up your repository ID, then reopen the popup to finish connecting.";
  } else {
    authCopy.textContent =
      "Approve the Lecture Transcripts app on GitHub when you are ready. Access stays limited to your selected repository.";
  }
  authFallback.classList.toggle("hidden", !code);

  if (isSafeGitHubUrl(url)) {
    authGitHubLink.href = url;
    authGitHubLink.classList.remove("hidden");
  } else {
    authGitHubLink.classList.add("hidden");
    authGitHubLink.removeAttribute("href");
    authFallback.classList.remove("hidden");
  }

  const update = () => {
    authExpiry.textContent = code
      ? formatExpiry(expires, now())
      : "";
    authExpiry.classList.toggle("hidden", !code);
    if (code) {
      const milestone = expiryMilestone(expires, now());
      if (milestone !== announcedMilestone) {
        announcedMilestone = milestone;
        authAnnounce.textContent = EXPIRY_MILESTONE_ANNOUNCEMENTS[milestone];
      }
    }
  };
  if (expiryTimer !== null) clearInterval(expiryTimer);
  announcedMilestone = null;
  update();
  if (code && expires) {
    expiryTimer = setInterval(update, 1000);
  }

  authCopyCode.addEventListener("click", () => {
    const value = authCode.textContent?.trim();
    if (!value) return;
    void copyText(value).then((copied) => {
      flashButton(authCopyCode, copied ? "Copied" : "Copy failed");
    });
  });
}

const isTest = typeof (globalThis as { __AUTH_PAGE_TEST__?: boolean }).__AUTH_PAGE_TEST__ === "boolean";
if (!isTest) {
  installAuthPage(globalThis.location?.search ?? "");
}
