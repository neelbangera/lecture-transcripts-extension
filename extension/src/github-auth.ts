/**
 * GitHub App Device Flow manager running directly inside the extension service
 * worker.
 *
 * Ports `uploader/internal/auth/web_flow.go` and the public/private repository
 * ID discovery flow from `uploader/internal/setup/setup.go`:
 * - Public repos: unauthenticated `GET /repos/{owner}/{repo}` resolves numeric
 *   `repositoryId`, then one repository-scoped Device Flow issues the user
 *   token restricted to that repository.
 * - Private repos: unauthenticated lookup returns 404 -> runs a temporary
 *   discovery Device Flow (no `repository_id`, token kept only in memory and
 *   discarded immediately after `GET /repos/{owner}/{repo}`) -> persists the
 *   discovered `repositoryId` -> automatically starts the repository-scoped
 *   publishing Device Flow.
 * - Verifies numeric repository ID, `owner/repo` full name, and readable
 *   Contents on `main` before reporting `connected`.
 * - Refreshes tokens within 5 minutes of expiry and handles single forced
 *   refresh on 401.
 */

import {
  DEFAULT_GITHUB_API_BASE,
  GITHUB_ACCEPT_HEADER,
  GITHUB_API_VERSION,
  type CredentialSource,
} from "./github-client";
import {
  ExtensionCredentialStore,
  type DeviceTransaction,
  type GitHubCredential,
  type GitHubDestinationConfig,
} from "./github-config";
import type { AuthState, AuthorizationStatus } from "./status";

export const DEFAULT_DEVICE_CODE_URL = "https://github.com/login/device/code";
export const DEFAULT_TOKEN_URL = "https://github.com/login/oauth/access_token";
export const DEFAULT_REFRESH_THRESHOLD_MS = 5 * 60 * 1000;
export const DEFAULT_POLL_INTERVAL_SECONDS = 5;
const SLOW_DOWN_INCREMENT_SECONDS = 5;
const AUTH_REQUEST_TIMEOUT_MS = 30_000;
const DEVICE_GRANT_TYPE = "urn:ietf:params:oauth:grant-type:device_code";
const REFRESH_GRANT_TYPE = "refresh_token";

export class GitHubAuthError extends Error {
  constructor(
    public readonly code:
      | "not_configured"
      | "not_connected"
      | "reauthorization_required"
      | "target_repository_unavailable"
      | "transport"
      | "invalid_response",
    message: string = code,
  ) {
    super(message);
    this.name = "GitHubAuthError";
  }
}

export interface GitHubAuthManagerOptions {
  store?: ExtensionCredentialStore;
  fetchFn?: typeof fetch;
  now?: () => number;
  deviceCodeUrl?: string;
  tokenUrl?: string;
  apiBaseUrl?: string;
  refreshThresholdMs?: number;
  onConfigUpdated?: (config: GitHubDestinationConfig) => Promise<void>;
}

function formatUtcSeconds(ms: number): string {
  return new Date(Math.floor(ms / 1000) * 1000)
    .toISOString()
    .replace(/\.\d{3}Z$/, "Z");
}

function formatUtcMillis(ms: number): string {
  return new Date(ms).toISOString();
}

function isSafeGitHubUrl(raw: string): boolean {
  if (!raw || raw.length > 2048) return false;
  try {
    const parsed = new URL(raw);
    return (
      parsed.protocol === "https:" &&
      parsed.hostname.toLowerCase() === "github.com" &&
      parsed.username === "" &&
      parsed.password === ""
    );
  } catch {
    return false;
  }
}

function completeVerificationUri(
  verificationUri: string,
  userCode: string,
  complete?: string,
): string {
  if (complete && isSafeGitHubUrl(complete)) return complete;
  if (!verificationUri || !userCode || !isSafeGitHubUrl(verificationUri)) return "";
  try {
    const parsed = new URL(verificationUri);
    parsed.searchParams.set("user_code", userCode);
    return parsed.toString();
  } catch {
    return "";
  }
}

function isNearExpiry(expiresAt: string | null, nowMs: number, thresholdMs: number): boolean {
  if (!expiresAt) return false;
  const expiryMs = Date.parse(expiresAt);
  if (!Number.isFinite(expiryMs)) return false;
  return nowMs >= expiryMs - thresholdMs;
}

export class GitHubAuthManager implements CredentialSource {
  private readonly store: ExtensionCredentialStore;
  private readonly fetchFn: typeof fetch;
  private readonly now: () => number;
  private readonly deviceCodeUrl: string;
  private readonly tokenUrl: string;
  private readonly apiBaseUrl: string;
  private readonly refreshThresholdMs: number;
  private readonly onConfigUpdated?: (config: GitHubDestinationConfig) => Promise<void>;

  private config: GitHubDestinationConfig | null = null;
  private state: AuthState = "not_connected";
  private credential: GitHubCredential | null = null;
  private transaction: DeviceTransaction | null = null;
  private restored = false;

  constructor(options: GitHubAuthManagerOptions = {}) {
    this.store = options.store ?? new ExtensionCredentialStore();
    this.fetchFn = options.fetchFn ?? ((input, init) => globalThis.fetch(input, init));
    this.now = options.now ?? Date.now;
    this.deviceCodeUrl = options.deviceCodeUrl ?? DEFAULT_DEVICE_CODE_URL;
    this.tokenUrl = options.tokenUrl ?? DEFAULT_TOKEN_URL;
    this.apiBaseUrl = (options.apiBaseUrl ?? DEFAULT_GITHUB_API_BASE).replace(/\/+$/, "");
    this.refreshThresholdMs = options.refreshThresholdMs ?? DEFAULT_REFRESH_THRESHOLD_MS;
    this.onConfigUpdated = options.onConfigUpdated;
  }

  getConfig(): GitHubDestinationConfig | null {
    return this.config;
  }

  getState(): AuthState {
    return this.state;
  }

  getTransaction(): DeviceTransaction | null {
    return this.transaction ? { ...this.transaction } : null;
  }

  getAuthorizationStatus(): AuthorizationStatus {
    const tx = this.transaction;
    if (!tx || this.state !== "authorizing") {
      return {
        userCode: null,
        verificationUri: null,
        verificationUriComplete: null,
        expiresAt: null,
      };
    }
    return {
      userCode: tx.userCode || null,
      verificationUri: isSafeGitHubUrl(tx.verificationUri) ? tx.verificationUri : null,
      verificationUriComplete: isSafeGitHubUrl(tx.verificationUriComplete)
        ? tx.verificationUriComplete
        : null,
      expiresAt: tx.expiresAt || null,
    };
  }

  getPollIntervalMs(): number {
    const seconds = this.transaction?.intervalSeconds ?? DEFAULT_POLL_INTERVAL_SECONDS;
    return Math.max(1, seconds) * 1000;
  }

  /**
   * Returns milliseconds until the next Device Flow token poll is allowed
   * under GitHub's `interval` / `slow_down` rules.
   */
  getNextPollDelayMs(): number {
    const tx = this.transaction;
    if (!tx) {
      return DEFAULT_POLL_INTERVAL_SECONDS * 1000;
    }
    if (tx.nextPollAt) {
      const nextMs = Date.parse(tx.nextPollAt);
      if (Number.isFinite(nextMs)) {
        return Math.max(0, nextMs - this.now());
      }
    }
    return this.getPollIntervalMs();
  }

  /** True when an active Device Flow transaction is due to be polled now. */
  isPollDue(): boolean {
    const tx = this.transaction;
    if (!tx || this.state !== "authorizing") return false;
    if (!tx.nextPollAt) return true;
    const nextMs = Date.parse(tx.nextPollAt);
    if (!Number.isFinite(nextMs)) return true;
    return this.now() >= nextMs;
  }

  /** Restore persisted credential and in-flight transaction without network I/O. */
  async restore(config: GitHubDestinationConfig | null): Promise<void> {
    this.config = config;
    this.restored = true;
    this.credential = null;
    this.transaction = null;
    this.state = "not_connected";

    if (!config) return;

    const storedCredential = await this.store.loadCredential();
    if (
      storedCredential &&
      config.repositoryId !== null &&
      storedCredential.repositoryId === config.repositoryId &&
      storedCredential.repositoryFullName.toLowerCase() ===
        `${config.owner}/${config.repo}`.toLowerCase()
    ) {
      this.credential = storedCredential;
      if (
        isNearExpiry(storedCredential.accessTokenExpiresAt, this.now(), 0) &&
        !storedCredential.refreshToken
      ) {
        this.state = "reauthorization_required";
      } else {
        this.state = "connected";
      }
    }

    const storedTx = await this.store.loadTransaction();
    if (storedTx) {
      const expiresMs = Date.parse(storedTx.expiresAt);
      if (Number.isFinite(expiresMs) && this.now() < expiresMs) {
        if (this.state === "connected") {
          await this.store.deleteTransaction();
        } else {
          this.transaction = storedTx;
          this.state = "authorizing";
        }
      } else {
        await this.store.deleteTransaction();
      }
    }
  }

  setConfig(config: GitHubDestinationConfig | null): void {
    this.config = config;
  }

  /**
   * Validate an existing credential or start/resume a GitHub Device Flow.
   * Returns the active transaction when user approval is needed, or null when
   * already connected.
   */
  async begin(): Promise<DeviceTransaction | null> {
    if (!this.restored) {
      await this.restore(this.config);
    }
    const cfg = this.config;
    if (!cfg) {
      this.state = "not_connected";
      throw new GitHubAuthError("not_configured", "Configure a GitHub repository first.");
    }

    // 1. If we already have a credential for this destination, verify it.
    if (this.credential && cfg.repositoryId !== null) {
      try {
        await this.authorizationHeader();
        await this.verifyRepository(cfg, this.credential.accessToken);
        this.state = "connected";
        this.transaction = null;
        return null;
      } catch (error) {
        if (error instanceof GitHubAuthError) {
          if (error.code === "target_repository_unavailable") {
            await this.clearCredential();
            this.state = "target_repository_unavailable";
            throw error;
          }
          if (error.code === "reauthorization_required" || error.code === "not_connected") {
            await this.clearCredential();
          } else {
            this.state = "not_connected";
            throw error;
          }
        } else {
          this.state = "not_connected";
          throw error;
        }
      }
    }

    // 2. Resume an existing unexpired device transaction if present.
    if (this.transaction) {
      const expiresMs = Date.parse(this.transaction.expiresAt);
      if (Number.isFinite(expiresMs) && this.now() < expiresMs) {
        this.state = "authorizing";
        return { ...this.transaction };
      }
      await this.discardTransaction();
    }

    // 3. Discover numeric repositoryId if we don't know it yet.
    if (cfg.repositoryId === null) {
      const discovered = await this.discoverPublicRepositoryId(cfg.owner, cfg.repo);
      if (discovered !== null) {
        const updated: GitHubDestinationConfig = { ...cfg, repositoryId: discovered };
        this.config = updated;
        await this.onConfigUpdated?.(updated);
      } else {
        // Private (or not publicly visible) repo: start temporary discovery Device Flow.
        return this.requestDeviceCode(cfg.githubAppClientId, "discovery");
      }
    }

    // 4. Start the repository-scoped publishing Device Flow.
    return this.requestDeviceCode(cfg.githubAppClientId, "publish");
  }

  /**
   * Perform one token poll for the active device transaction.
   * For a `"discovery"` transaction, resolves the private repository ID,
   * discards the temporary token immediately, and starts the `"publish"` flow.
   */
  async poll(): Promise<AuthState> {
    const cfg = this.config;
    const tx = this.transaction;
    if (!cfg || !tx || this.state !== "authorizing") {
      return this.state;
    }
    const expiresMs = Date.parse(tx.expiresAt);
    if (!Number.isFinite(expiresMs) || this.now() >= expiresMs) {
      await this.discardTransaction();
      this.state = "reauthorization_required";
      return this.state;
    }

    const form = new URLSearchParams();
    form.set("client_id", cfg.githubAppClientId);
    form.set("device_code", tx.deviceCode);
    form.set("grant_type", DEVICE_GRANT_TYPE);
    if (tx.purpose === "publish" && cfg.repositoryId !== null) {
      form.set("repository_id", String(cfg.repositoryId));
    }

    let bodyText: string;
    try {
      bodyText = await this.postForm(this.tokenUrl, form);
    } catch {
      // Transient network errors keep polling until expiry, respecting interval.
      await this.scheduleNextPoll(tx, tx.intervalSeconds);
      return "authorizing";
    }

    let parsed: {
      access_token?: string;
      token_type?: string;
      expires_in?: number;
      refresh_token?: string;
      refresh_token_expires_in?: number;
      interval?: number;
      error?: string;
    };
    try {
      parsed = JSON.parse(bodyText) as typeof parsed;
    } catch {
      await this.scheduleNextPoll(tx, tx.intervalSeconds);
      return "authorizing";
    }

    if (parsed.error) {
      if (parsed.error === "authorization_pending") {
        await this.scheduleNextPoll(tx, tx.intervalSeconds);
        return "authorizing";
      }
      if (parsed.error === "slow_down") {
        const nextInterval =
          typeof parsed.interval === "number" && parsed.interval > 0
            ? parsed.interval
            : tx.intervalSeconds + SLOW_DOWN_INCREMENT_SECONDS;
        await this.scheduleNextPoll(tx, nextInterval);
        return "authorizing";
      }
      if (parsed.error === "installation_missing_access") {
        await this.discardTransaction();
        this.state = "target_repository_unavailable";
        return this.state;
      }
      await this.discardTransaction();
      this.state = "reauthorization_required";
      return this.state;
    }

    if (!parsed.access_token) {
      await this.discardTransaction();
      this.state = "reauthorization_required";
      return this.state;
    }

    // Discovery step for private repositories: look up numeric ID with the
    // temporary token in memory, never save that token, then launch the
    // repository-scoped publishing Device Flow.
    if (tx.purpose === "discovery") {
      const tempToken = parsed.access_token;
      await this.discardTransaction();
      const repoId = await this.lookupPrivateRepositoryId(cfg.owner, cfg.repo, tempToken);
      if (repoId === null) {
        this.state = "target_repository_unavailable";
        return this.state;
      }
      const updatedCfg: GitHubDestinationConfig = { ...cfg, repositoryId: repoId };
      this.config = updatedCfg;
      await this.onConfigUpdated?.(updatedCfg);
      try {
        await this.requestDeviceCode(updatedCfg.githubAppClientId, "publish");
      } catch {
        this.state = "not_connected";
      }
      return this.state;
    }

    if (cfg.repositoryId === null) {
      await this.discardTransaction();
      this.state = "target_repository_unavailable";
      return this.state;
    }

    const nowMs = this.now();
    const credential: GitHubCredential = {
      accessToken: parsed.access_token,
      refreshToken: parsed.refresh_token ?? "",
      tokenType: parsed.token_type ?? "bearer",
      accessTokenExpiresAt:
        typeof parsed.expires_in === "number" && parsed.expires_in > 0
          ? formatUtcSeconds(nowMs + parsed.expires_in * 1000)
          : null,
      refreshTokenExpiresAt:
        typeof parsed.refresh_token_expires_in === "number" && parsed.refresh_token_expires_in > 0
          ? formatUtcSeconds(nowMs + parsed.refresh_token_expires_in * 1000)
          : null,
      repositoryId: cfg.repositoryId,
      repositoryFullName: `${cfg.owner}/${cfg.repo}`,
    };

    await this.store.saveCredential(credential);
    this.credential = credential;
    await this.discardTransaction();

    try {
      await this.verifyRepository(cfg, credential.accessToken);
      this.state = "connected";
      return this.state;
    } catch (error) {
      if (error instanceof GitHubAuthError) {
        if (error.code === "target_repository_unavailable") {
          await this.clearCredential();
          this.state = "target_repository_unavailable";
          return this.state;
        }
        if (error.code === "reauthorization_required") {
          await this.clearCredential();
          this.state = "reauthorization_required";
          return this.state;
        }
      }
      this.state = "not_connected";
      return this.state;
    }
  }

  async authorizationHeader(): Promise<string> {
    return this.resolveAuthHeader(false);
  }

  async forceRefresh(): Promise<string> {
    return this.resolveAuthHeader(true);
  }

  /** Clear stored credential and active device transaction; keep queue and config. */
  async reset(): Promise<void> {
    await this.clearCredential();
    await this.discardTransaction();
    this.state = "not_connected";
  }

  private async resolveAuthHeader(force: boolean): Promise<string> {
    const cfg = this.config;
    const cred = this.credential;
    if (!cfg || !cred || !cred.accessToken) {
      this.state = "not_connected";
      throw new GitHubAuthError("not_connected");
    }

    const nowMs = this.now();
    const expiring = isNearExpiry(cred.accessTokenExpiresAt, nowMs, this.refreshThresholdMs);
    const noUsableExpiry = cred.accessTokenExpiresAt === null;

    if (force || ((expiring || noUsableExpiry) && cred.refreshToken !== "")) {
      if (!cred.refreshToken) {
        this.state = "reauthorization_required";
        throw new GitHubAuthError("reauthorization_required");
      }
      const updated = await this.refreshToken(cfg.githubAppClientId, cred);
      this.credential = updated;
      this.state = "connected";
      return `Bearer ${updated.accessToken}`;
    }

    if (expiring) {
      this.state = "reauthorization_required";
      throw new GitHubAuthError("reauthorization_required");
    }
    return `Bearer ${cred.accessToken}`;
  }

  private async refreshToken(
    clientId: string,
    current: GitHubCredential,
  ): Promise<GitHubCredential> {
    const form = new URLSearchParams();
    form.set("client_id", clientId);
    form.set("grant_type", REFRESH_GRANT_TYPE);
    form.set("refresh_token", current.refreshToken);

    const bodyText = await this.postForm(this.tokenUrl, form);
    let parsed: {
      access_token?: string;
      token_type?: string;
      expires_in?: number;
      refresh_token?: string;
      refresh_token_expires_in?: number;
      error?: string;
    };
    try {
      parsed = JSON.parse(bodyText) as typeof parsed;
    } catch {
      this.state = "reauthorization_required";
      throw new GitHubAuthError("reauthorization_required");
    }
    if (parsed.error || !parsed.access_token) {
      this.state = "reauthorization_required";
      throw new GitHubAuthError("reauthorization_required");
    }

    const nowMs = this.now();
    const updated: GitHubCredential = {
      accessToken: parsed.access_token,
      refreshToken: parsed.refresh_token || current.refreshToken,
      tokenType: parsed.token_type || current.tokenType,
      accessTokenExpiresAt:
        typeof parsed.expires_in === "number" && parsed.expires_in > 0
          ? formatUtcSeconds(nowMs + parsed.expires_in * 1000)
          : null,
      refreshTokenExpiresAt:
        typeof parsed.refresh_token_expires_in === "number" && parsed.refresh_token_expires_in > 0
          ? formatUtcSeconds(nowMs + parsed.refresh_token_expires_in * 1000)
          : current.refreshTokenExpiresAt,
      repositoryId: current.repositoryId,
      repositoryFullName: current.repositoryFullName,
    };
    await this.store.saveCredential(updated);
    return updated;
  }

  private async requestDeviceCode(
    clientId: string,
    purpose: "discovery" | "publish",
  ): Promise<DeviceTransaction> {
    const form = new URLSearchParams();
    form.set("client_id", clientId);
    let bodyText: string;
    try {
      bodyText = await this.postForm(this.deviceCodeUrl, form);
    } catch (error) {
      this.state = "not_connected";
      throw error;
    }

    let parsed: {
      device_code?: string;
      user_code?: string;
      verification_uri?: string;
      verification_uri_complete?: string;
      expires_in?: number;
      interval?: number;
      error?: string;
    };
    try {
      parsed = JSON.parse(bodyText) as typeof parsed;
    } catch {
      this.state = "not_connected";
      throw new GitHubAuthError("invalid_response");
    }

    if (parsed.error) {
      this.state = "reauthorization_required";
      throw new GitHubAuthError("reauthorization_required");
    }
    if (
      !parsed.device_code ||
      !parsed.user_code ||
      !parsed.verification_uri ||
      typeof parsed.expires_in !== "number" ||
      parsed.expires_in <= 0
    ) {
      this.state = "not_connected";
      throw new GitHubAuthError("invalid_response");
    }

    const intervalSeconds =
      typeof parsed.interval === "number" && parsed.interval > 0
        ? parsed.interval
        : DEFAULT_POLL_INTERVAL_SECONDS;
    const nowMs = this.now();
    const transaction: DeviceTransaction = {
      deviceCode: parsed.device_code,
      userCode: parsed.user_code,
      verificationUri: parsed.verification_uri,
      verificationUriComplete: completeVerificationUri(
        parsed.verification_uri,
        parsed.user_code,
        parsed.verification_uri_complete,
      ),
      expiresAt: formatUtcSeconds(nowMs + parsed.expires_in * 1000),
      intervalSeconds,
      purpose,
      nextPollAt: formatUtcMillis(nowMs + intervalSeconds * 1000),
    };
    await this.store.saveTransaction(transaction);
    this.transaction = transaction;
    this.state = "authorizing";
    return { ...transaction };
  }

  private async discoverPublicRepositoryId(owner: string, repo: string): Promise<number | null> {
    const endpoint = `${this.apiBaseUrl}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
    const { status, bodyText } = await this.apiGet(endpoint);
    if (status === 404 || status === 403 || status === 401) {
      return null;
    }
    if (status !== 200) {
      throw new GitHubAuthError("transport", "Failed to look up GitHub repository.");
    }
    try {
      const parsed = JSON.parse(bodyText) as { id?: unknown; full_name?: unknown };
      if (
        typeof parsed.id === "number" &&
        Number.isSafeInteger(parsed.id) &&
        parsed.id > 0 &&
        typeof parsed.full_name === "string" &&
        parsed.full_name.toLowerCase() === `${owner}/${repo}`.toLowerCase()
      ) {
        return parsed.id;
      }
    } catch {
      // Fall through to null.
    }
    return null;
  }

  private async lookupPrivateRepositoryId(
    owner: string,
    repo: string,
    accessToken: string,
  ): Promise<number | null> {
    const endpoint = `${this.apiBaseUrl}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
    try {
      const { status, bodyText } = await this.apiGet(endpoint, accessToken);
      if (status !== 200) return null;
      const parsed = JSON.parse(bodyText) as { id?: unknown; full_name?: unknown };
      if (
        typeof parsed.id === "number" &&
        Number.isSafeInteger(parsed.id) &&
        parsed.id > 0 &&
        typeof parsed.full_name === "string" &&
        parsed.full_name.toLowerCase() === `${owner}/${repo}`.toLowerCase()
      ) {
        return parsed.id;
      }
    } catch {
      // Never leak token or network detail.
    }
    return null;
  }

  private async verifyRepository(
    cfg: GitHubDestinationConfig,
    accessToken: string,
  ): Promise<void> {
    if (!accessToken.trim()) {
      throw new GitHubAuthError("reauthorization_required");
    }
    const repoEndpoint = `${this.apiBaseUrl}/repos/${encodeURIComponent(cfg.owner)}/${encodeURIComponent(cfg.repo)}`;
    const repoResp = await this.apiGet(repoEndpoint, accessToken);
    if (repoResp.status === 401) throw new GitHubAuthError("reauthorization_required");
    if (repoResp.status === 403 || repoResp.status === 404) {
      throw new GitHubAuthError("target_repository_unavailable");
    }
    if (repoResp.status !== 200) throw new GitHubAuthError("transport");

    try {
      const parsed = JSON.parse(repoResp.bodyText) as { id?: unknown; full_name?: unknown };
      if (
        parsed.id !== cfg.repositoryId ||
        typeof parsed.full_name !== "string" ||
        parsed.full_name.toLowerCase() !== `${cfg.owner}/${cfg.repo}`.toLowerCase()
      ) {
        throw new GitHubAuthError("target_repository_unavailable");
      }
    } catch (error) {
      if (error instanceof GitHubAuthError) throw error;
      throw new GitHubAuthError("invalid_response");
    }

    const contentsEndpoint = `${repoEndpoint}/contents?ref=${encodeURIComponent(cfg.branch)}`;
    const contentsResp = await this.apiGet(contentsEndpoint, accessToken);
    if (contentsResp.status === 401) throw new GitHubAuthError("reauthorization_required");
    if (contentsResp.status === 403 || contentsResp.status === 404) {
      throw new GitHubAuthError("target_repository_unavailable");
    }
    if (contentsResp.status !== 200) throw new GitHubAuthError("transport");
  }

  private async apiGet(
    url: string,
    accessToken?: string,
  ): Promise<{ status: number; bodyText: string }> {
    const headers: Record<string, string> = {
      Accept: GITHUB_ACCEPT_HEADER,
      "X-GitHub-Api-Version": GITHUB_API_VERSION,
    };
    if (accessToken) {
      headers.Authorization = `Bearer ${accessToken}`;
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), AUTH_REQUEST_TIMEOUT_MS);
    try {
      const response = await this.fetchFn(url, {
        method: "GET",
        headers,
        signal: controller.signal,
      });
      const bodyText = await response.text();
      return { status: response.status, bodyText };
    } catch {
      throw new GitHubAuthError("transport");
    } finally {
      clearTimeout(timer);
    }
  }

  private async postForm(url: string, form: URLSearchParams): Promise<string> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), AUTH_REQUEST_TIMEOUT_MS);
    try {
      const response = await this.fetchFn(url, {
        method: "POST",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/x-www-form-urlencoded",
        },
        body: form.toString(),
        signal: controller.signal,
      });
      if (response.status >= 500) {
        throw new GitHubAuthError("transport");
      }
      return await response.text();
    } catch (error) {
      if (error instanceof GitHubAuthError) throw error;
      throw new GitHubAuthError("transport");
    } finally {
      clearTimeout(timer);
    }
  }

  private async clearCredential(): Promise<void> {
    this.credential = null;
    await this.store.deleteCredential();
  }

  private async scheduleNextPoll(tx: DeviceTransaction, intervalSeconds: number): Promise<void> {
    const safeInterval = Math.max(1, intervalSeconds);
    const updated: DeviceTransaction = {
      ...tx,
      intervalSeconds: safeInterval,
      nextPollAt: formatUtcMillis(this.now() + safeInterval * 1000),
    };
    this.transaction = updated;
    await this.store.saveTransaction(updated);
  }

  private async discardTransaction(): Promise<void> {
    this.transaction = null;
    await this.store.deleteTransaction();
  }
}
