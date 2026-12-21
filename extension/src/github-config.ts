/**
 * GitHub destination configuration, public App defaults, and credential storage
 * in `chrome.storage.local`.
 *
 * Keeps repository validation identical to the original Go config/setup rules
 * (`OWNER/REPO` or `https://github.com/OWNER/REPO`, branch fixed to `main`,
 * strict GitHub identifier checks, no credentials or traversal in URLs).
 */

export const DEFAULT_GITHUB_APP_CLIENT_ID = "Iv23lipQxAPkqLrpr2tV";
export const DEFAULT_GITHUB_APP_INSTALL_URL =
  "https://github.com/apps/lecture-transcripts-uploader/installations/new";
export const EXPECTED_BRANCH = "main" as const;

export const GITHUB_CONFIG_STORAGE_KEY = "lectureTranscriptsGitHubConfig";
export const GITHUB_CREDENTIAL_STORAGE_KEY = "lectureTranscriptsGitHubCredential";
export const GITHUB_DEVICE_TX_STORAGE_KEY = "lectureTranscriptsGitHubDeviceTx";

const CLIENT_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{7,127}$/;
const OWNER_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/;
const REPO_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
const PLACEHOLDER_MARKERS = ["replace", "placeholder", "changeme", "your_", "example"] as const;

export interface GitHubDestinationConfig {
  readonly schemaVersion: 1;
  readonly githubAppClientId: string;
  readonly owner: string;
  readonly repo: string;
  /** Numeric GitHub repository ID; null until discovered on first connect. */
  readonly repositoryId: number | null;
  readonly branch: typeof EXPECTED_BRANCH;
  readonly writeTimestamped: boolean;
}

export interface GitHubCredential {
  readonly accessToken: string;
  readonly refreshToken: string;
  readonly tokenType: string;
  /** RFC3339 UTC timestamp or null when GitHub omits expires_in. */
  readonly accessTokenExpiresAt: string | null;
  readonly refreshTokenExpiresAt: string | null;
  readonly repositoryId: number;
  readonly repositoryFullName: string;
}

export interface DeviceTransaction {
  readonly deviceCode: string;
  readonly userCode: string;
  readonly verificationUri: string;
  readonly verificationUriComplete: string;
  readonly expiresAt: string;
  readonly intervalSeconds: number;
  /**
   * `"discovery"` when resolving a private repository's numeric ID before
   * issuing the repository-scoped `"publish"` token.
   */
  readonly purpose: "discovery" | "publish";
  /** Earliest UTC ISO timestamp when the next GitHub token poll is allowed. */
  readonly nextPollAt?: string;
}

export interface GitHubStorageArea {
  get(keys?: string | string[] | null): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
  remove?(keys: string | string[]): Promise<void>;
}

export class GitHubConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GitHubConfigError";
  }
}

export function defaultGitHubStorageArea(): GitHubStorageArea | null {
  const chromeApi = (
    globalThis as { chrome?: { storage?: { local?: GitHubStorageArea } } }
  ).chrome;
  return chromeApi?.storage?.local ?? null;
}

export function validateClientId(clientId: string): string {
  const trimmed = clientId.trim();
  if (!CLIENT_ID_RE.test(trimmed)) {
    throw new GitHubConfigError("GitHub App Client ID is missing or malformed.");
  }
  const lowered = trimmed.toLowerCase();
  for (const marker of PLACEHOLDER_MARKERS) {
    if (lowered.includes(marker)) {
      throw new GitHubConfigError("GitHub App Client ID looks like a placeholder.");
    }
  }
  return trimmed;
}

export function validateRepositoryName(owner: string, repo: string): { owner: string; repo: string } {
  if (!OWNER_RE.test(owner)) {
    throw new GitHubConfigError("Repository owner is not a valid GitHub account name.");
  }
  if (!REPO_RE.test(repo) || repo === "." || repo === "..") {
    throw new GitHubConfigError("Repository name is not a valid GitHub repository name.");
  }
  return { owner, repo };
}

/**
 * Parse a GitHub repository URL (`https://github.com/OWNER/REPO[.git]`) or
 * `OWNER/REPO` shorthand. Rejects credentials, non-github.com hosts, traversal,
 * query/fragment, and extra path segments.
 */
export function parseRepositoryInput(input: string): { owner: string; repo: string } {
  const trimmed = input.trim();
  if (trimmed === "") {
    throw new GitHubConfigError("Repository is required: enter OWNER/REPO or https://github.com/OWNER/REPO.");
  }
  if (trimmed.length > 512) {
    throw new GitHubConfigError("Repository input is too long.");
  }

  if (trimmed.includes("://")) {
    let parsed: URL;
    try {
      parsed = new URL(trimmed);
    } catch {
      throw new GitHubConfigError("Repository URL is malformed.");
    }
    if (parsed.protocol.toLowerCase() !== "https:") {
      throw new GitHubConfigError("Repository URL must use https.");
    }
    if (parsed.username !== "" || parsed.password !== "") {
      throw new GitHubConfigError("Repository URL must not contain credentials.");
    }
    const host = parsed.hostname.toLowerCase();
    if (host !== "github.com" && host !== "www.github.com") {
      throw new GitHubConfigError("Repository URL must point to github.com.");
    }
    if (parsed.port !== "") {
      throw new GitHubConfigError("Repository URL must not use a custom port.");
    }
    if (parsed.search !== "" || parsed.hash !== "") {
      throw new GitHubConfigError("Repository URL must not include a query string or fragment.");
    }
    if (parsed.pathname.includes("..")) {
      throw new GitHubConfigError("Repository URL must not contain path traversal.");
    }
    const segments = parsed.pathname.replace(/^\/+|\/+$/g, "").split("/");
    if (segments.length !== 2) {
      throw new GitHubConfigError("Repository URL must be https://github.com/OWNER/REPO.");
    }
    const owner = segments[0];
    const repo = segments[1].endsWith(".git") ? segments[1].slice(0, -4) : segments[1];
    return validateRepositoryName(owner, repo);
  }

  if (trimmed.includes("?") || trimmed.includes("#") || trimmed.includes("@") || trimmed.includes("..")) {
    throw new GitHubConfigError("Use OWNER/REPO or https://github.com/OWNER/REPO.");
  }
  const normalized = trimmed.replace(/^github\.com\//i, "").replace(/^\/+|\/+$/g, "");
  const parts = normalized.split("/");
  if (parts.length !== 2) {
    throw new GitHubConfigError("Use OWNER/REPO or https://github.com/OWNER/REPO.");
  }
  const owner = parts[0];
  const repo = parts[1].endsWith(".git") ? parts[1].slice(0, -4) : parts[1];
  return validateRepositoryName(owner, repo);
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function validateStoredConfig(value: unknown): GitHubDestinationConfig | null {
  if (!isObject(value)) return null;
  if (value.schemaVersion !== 1 || value.branch !== EXPECTED_BRANCH) return null;
  if (typeof value.owner !== "string" || typeof value.repo !== "string") return null;
  if (typeof value.githubAppClientId !== "string") return null;
  try {
    const clientId = validateClientId(value.githubAppClientId);
    const { owner, repo } = validateRepositoryName(value.owner, value.repo);
    const repoId = value.repositoryId;
    if (repoId !== null && (typeof repoId !== "number" || !Number.isSafeInteger(repoId) || repoId <= 0)) {
      return null;
    }
    const writeTimestamped =
      typeof value.writeTimestamped === "boolean" ? value.writeTimestamped : true;
    return {
      schemaVersion: 1,
      githubAppClientId: clientId,
      owner,
      repo,
      repositoryId: repoId,
      branch: EXPECTED_BRANCH,
      writeTimestamped,
    };
  } catch {
    return null;
  }
}

export function validateStoredCredential(value: unknown): GitHubCredential | null {
  if (!isObject(value)) return null;
  if (
    typeof value.accessToken !== "string" ||
    value.accessToken === "" ||
    typeof value.refreshToken !== "string" ||
    typeof value.tokenType !== "string" ||
    typeof value.repositoryId !== "number" ||
    !Number.isSafeInteger(value.repositoryId) ||
    value.repositoryId <= 0 ||
    typeof value.repositoryFullName !== "string" ||
    value.repositoryFullName === ""
  ) {
    return null;
  }
  const accessTokenExpiresAt =
    typeof value.accessTokenExpiresAt === "string" ? value.accessTokenExpiresAt : null;
  const refreshTokenExpiresAt =
    typeof value.refreshTokenExpiresAt === "string" ? value.refreshTokenExpiresAt : null;
  return {
    accessToken: value.accessToken,
    refreshToken: value.refreshToken,
    tokenType: value.tokenType || "bearer",
    accessTokenExpiresAt,
    refreshTokenExpiresAt,
    repositoryId: value.repositoryId,
    repositoryFullName: value.repositoryFullName,
  };
}

export function validateStoredTransaction(value: unknown): DeviceTransaction | null {
  if (!isObject(value)) return null;
  if (
    typeof value.deviceCode !== "string" ||
    value.deviceCode === "" ||
    typeof value.userCode !== "string" ||
    value.userCode === "" ||
    typeof value.verificationUri !== "string" ||
    value.verificationUri === "" ||
    typeof value.verificationUriComplete !== "string" ||
    typeof value.expiresAt !== "string" ||
    typeof value.intervalSeconds !== "number" ||
    !Number.isFinite(value.intervalSeconds) ||
    value.intervalSeconds <= 0
  ) {
    return null;
  }
  const purpose = value.purpose === "discovery" ? "discovery" : "publish";
  const nextPollAt =
    typeof value.nextPollAt === "string" && value.nextPollAt !== ""
      ? value.nextPollAt
      : undefined;
  return {
    deviceCode: value.deviceCode,
    userCode: value.userCode,
    verificationUri: value.verificationUri,
    verificationUriComplete: value.verificationUriComplete,
    expiresAt: value.expiresAt,
    intervalSeconds: value.intervalSeconds,
    purpose,
    ...(nextPollAt ? { nextPollAt } : {}),
  };
}

export async function loadGitHubConfig(
  area?: GitHubStorageArea | null,
): Promise<GitHubDestinationConfig | null> {
  const target = area === undefined ? defaultGitHubStorageArea() : area;
  if (!target) return null;
  try {
    const result = await target.get(GITHUB_CONFIG_STORAGE_KEY);
    return validateStoredConfig(result[GITHUB_CONFIG_STORAGE_KEY]);
  } catch {
    return null;
  }
}

export async function saveGitHubConfig(
  config: GitHubDestinationConfig,
  area?: GitHubStorageArea | null,
): Promise<GitHubDestinationConfig> {
  const validated = validateStoredConfig(config);
  if (!validated) {
    throw new GitHubConfigError("GitHub destination configuration is invalid.");
  }
  const target = area === undefined ? defaultGitHubStorageArea() : area;
  if (!target) throw new Error("chrome.storage.local is unavailable");
  await target.set({ [GITHUB_CONFIG_STORAGE_KEY]: validated });
  return validated;
}

export async function clearGitHubConfig(area?: GitHubStorageArea | null): Promise<void> {
  const target = area === undefined ? defaultGitHubStorageArea() : area;
  if (!target) return;
  if (target.remove) {
    await target.remove(GITHUB_CONFIG_STORAGE_KEY);
  } else {
    await target.set({ [GITHUB_CONFIG_STORAGE_KEY]: null });
  }
}

export class ExtensionCredentialStore {
  constructor(private readonly area: GitHubStorageArea | null = defaultGitHubStorageArea()) {}

  async loadCredential(): Promise<GitHubCredential | null> {
    if (!this.area) return null;
    try {
      const result = await this.area.get(GITHUB_CREDENTIAL_STORAGE_KEY);
      return validateStoredCredential(result[GITHUB_CREDENTIAL_STORAGE_KEY]);
    } catch {
      return null;
    }
  }

  async saveCredential(credential: GitHubCredential): Promise<void> {
    if (!this.area) throw new Error("chrome.storage.local is unavailable");
    await this.area.set({ [GITHUB_CREDENTIAL_STORAGE_KEY]: credential });
  }

  async deleteCredential(): Promise<void> {
    if (!this.area) return;
    if (this.area.remove) {
      await this.area.remove(GITHUB_CREDENTIAL_STORAGE_KEY);
    } else {
      await this.area.set({ [GITHUB_CREDENTIAL_STORAGE_KEY]: null });
    }
  }

  async loadTransaction(): Promise<DeviceTransaction | null> {
    if (!this.area) return null;
    try {
      const result = await this.area.get(GITHUB_DEVICE_TX_STORAGE_KEY);
      return validateStoredTransaction(result[GITHUB_DEVICE_TX_STORAGE_KEY]);
    } catch {
      return null;
    }
  }

  async saveTransaction(transaction: DeviceTransaction): Promise<void> {
    if (!this.area) throw new Error("chrome.storage.local is unavailable");
    await this.area.set({ [GITHUB_DEVICE_TX_STORAGE_KEY]: transaction });
  }

  async deleteTransaction(): Promise<void> {
    if (!this.area) return;
    if (this.area.remove) {
      await this.area.remove(GITHUB_DEVICE_TX_STORAGE_KEY);
    } else {
      await this.area.set({ [GITHUB_DEVICE_TX_STORAGE_KEY]: null });
    }
  }
}
