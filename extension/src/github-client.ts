/**
 * Write-once GitHub Contents API client for the browser extension.
 *
 * Ports `uploader/internal/github/{client,contents,errors}.go`:
 * - Preflight GET before create-only PUT (never sends a `sha`, never updates)
 * - Strict remote `transcript_sha256` verification
 * - Single forced refresh on 401
 * - Sanitized error classification (never wraps tokens or response bodies)
 */

import { parseTranscriptHash } from "./markdown";
import type { ErrorCategory, RemoteFileKind } from "./status";
import type { TranscriptJob } from "./transcript-job";

export const DEFAULT_GITHUB_API_BASE = "https://api.github.com";
export const GITHUB_API_VERSION = "2026-03-10";
export const GITHUB_ACCEPT_HEADER = "application/vnd.github+json";
export const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;
export const DEFAULT_MAX_RESPONSE_BYTES = 1024 * 1024;

export type GitHubErrorCategory =
  | "retryable"
  | "rate_limit"
  | "auth"
  | "permission"
  | "permanent";

export class GitHubApiError extends Error {
  constructor(
    public readonly op: string,
    public readonly category: GitHubErrorCategory,
    public readonly httpStatus: number = 0,
  ) {
    super(
      httpStatus > 0
        ? `github ${op} failed: ${category} (http ${httpStatus})`
        : `github ${op} failed: ${category}`,
    );
    this.name = "GitHubApiError";
  }

  isRetryable(): boolean {
    return this.category === "retryable" || this.category === "rate_limit";
  }

  protocolCategory(): ErrorCategory {
    switch (this.category) {
      case "auth":
        return "reauthorization_required";
      case "permission":
        return "rejected_permission";
      default:
        return "internal";
    }
  }
}

export interface CredentialSource {
  authorizationHeader(): Promise<string>;
  forceRefresh(): Promise<string>;
}

export interface RemoteFile {
  path: string;
  kind: RemoteFileKind;
  blobSha: string;
  contentHash: string | null;
  size: number;
}

export type PublishOutcome = "created" | "unchanged" | "conflict";

export interface PublishResult {
  outcome: PublishOutcome;
  remote: RemoteFile;
  httpStatus: number | null;
}

export interface CreateResult {
  path: string;
  blobSha: string;
  commitSha: string;
}

export interface RepositoryInfo {
  id: number;
  fullName: string;
  defaultBranch: string;
}

export interface GitHubClientConfig {
  baseUrl?: string;
  owner: string;
  repo: string;
  branch: string;
  credentials?: CredentialSource;
  fetchFn?: typeof fetch;
  requestTimeoutMs?: number;
  maxResponseBytes?: number;
}

/** Exact create-commit message matching `github.CommitMessage` in Go. */
export function commitMessage(job: TranscriptJob, path: string): string {
  return `Add ${job.courseName} ${job.kind} ${job.lectureNumber} (${path})`;
}

/** Encode a UTF-8 string to standard Base64 without depending on Node Buffer. */
export function encodeUtf8Base64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  const chunkSize = 0x8000;
  let binary = "";
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

/** Decode standard Base64 (ignoring whitespace/newlines) into a UTF-8 string. */
export function decodeUtf8Base64(encoded: string): string | null {
  try {
    const clean = encoded.replace(/\s+/g, "");
    const binary = atob(clean);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new TextDecoder("utf-8", { fatal: false }).decode(bytes);
  } catch {
    return null;
  }
}

function messageContains(bodyText: string, needle: string): boolean {
  if (!bodyText) return false;
  try {
    const truncated = bodyText.slice(0, 4096).trim();
    const parsed = JSON.parse(truncated) as { message?: unknown };
    if (typeof parsed.message !== "string") return false;
    return parsed.message.slice(0, 120).toLowerCase().includes(needle.toLowerCase());
  } catch {
    return false;
  }
}

function isRateLimited(headers: Headers, bodyText: string): boolean {
  if ((headers.get("x-ratelimit-remaining") ?? "").trim() === "0") return true;
  if ((headers.get("retry-after") ?? "").trim() !== "") return true;
  return messageContains(bodyText, "rate limit");
}

export function classifyHttpStatus(
  status: number,
  headers: Headers,
  bodyText: string,
): GitHubErrorCategory {
  if (status === 401) return "auth";
  if (status === 403) {
    if (isRateLimited(headers, bodyText)) return "rate_limit";
    if (messageContains(bodyText, "bad credentials")) return "auth";
    return "permission";
  }
  if (status === 404) return "permission";
  if (status === 409) return "permanent";
  if (status === 429) return "rate_limit";
  if (status >= 500) return "retryable";
  return "permanent";
}

function opName(method: string, path: string): string {
  if (method === "GET" && path.includes("/contents")) return "contents.get";
  if (method === "PUT" && path.includes("/contents")) return "contents.put";
  if (method === "GET" && path.includes("/repos/")) return "repos.get";
  return "request";
}

function isLoopbackHost(hostname: string): boolean {
  const lowered = hostname.toLowerCase();
  return lowered === "localhost" || lowered === "127.0.0.1" || lowered === "::1" || lowered === "[::1]";
}

interface ApiResponse {
  status: number;
  headers: Headers;
  bodyText: string;
}

export class GitHubClient {
  private readonly baseUrl: string;
  private readonly owner: string;
  private readonly repo: string;
  private readonly branch: string;
  private readonly credentials?: CredentialSource;
  private readonly fetchFn: typeof fetch;
  private readonly requestTimeoutMs: number;
  private readonly maxResponseBytes: number;

  constructor(cfg: GitHubClientConfig) {
    const rawBase = (cfg.baseUrl ?? DEFAULT_GITHUB_API_BASE).trim() || DEFAULT_GITHUB_API_BASE;
    let parsed: URL;
    try {
      parsed = new URL(rawBase);
    } catch {
      throw new Error("github: invalid API base URL");
    }
    if (parsed.protocol !== "https:" && !isLoopbackHost(parsed.hostname)) {
      throw new Error("github: API base URL must use https");
    }
    if (!cfg.owner.trim() || !cfg.repo.trim() || !cfg.branch.trim()) {
      throw new Error("github: owner, repo, and branch are required");
    }
    this.baseUrl = rawBase.replace(/\/+$/, "");
    this.owner = cfg.owner;
    this.repo = cfg.repo;
    this.branch = cfg.branch;
    this.credentials = cfg.credentials;
    this.fetchFn = cfg.fetchFn ?? ((input, init) => globalThis.fetch(input, init));
    this.requestTimeoutMs = cfg.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
    this.maxResponseBytes = cfg.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES;
  }

  getBranch(): string {
    return this.branch;
  }

  async getRepository(): Promise<RepositoryInfo> {
    const response = await this.doRequest("GET", this.repoPath());
    if (response.status !== 200) {
      throw new GitHubApiError(
        "repos.get",
        classifyHttpStatus(response.status, response.headers, response.bodyText),
        response.status,
      );
    }
    try {
      const parsed = JSON.parse(response.bodyText) as {
        id?: unknown;
        full_name?: unknown;
        default_branch?: unknown;
      };
      if (
        typeof parsed.id !== "number" ||
        !Number.isSafeInteger(parsed.id) ||
        parsed.id <= 0 ||
        typeof parsed.full_name !== "string" ||
        parsed.full_name === ""
      ) {
        throw new GitHubApiError("repos.get", "permanent", response.status);
      }
      return {
        id: parsed.id,
        fullName: parsed.full_name,
        defaultBranch: typeof parsed.default_branch === "string" ? parsed.default_branch : "",
      };
    } catch (error) {
      if (error instanceof GitHubApiError) throw error;
      throw new GitHubApiError("repos.get", "permanent", response.status);
    }
  }

  async inspectFile(path: string): Promise<RemoteFile> {
    const query = new URLSearchParams({ ref: this.branch });
    const response = await this.doRequest("GET", this.contentsPath(path), query);
    if (response.status === 200) {
      return parseContentsResponse(path, response.bodyText);
    }
    if (response.status === 404) {
      return { path, kind: "missing", blobSha: "", contentHash: null, size: 0 };
    }
    throw new GitHubApiError(
      "contents.get",
      classifyHttpStatus(response.status, response.headers, response.bodyText),
      response.status,
    );
  }

  async createFile(path: string, content: string, message: string): Promise<CreateResult> {
    const payload = {
      message,
      content: encodeUtf8Base64(content),
      branch: this.branch,
    };
    const response = await this.doRequest("PUT", this.contentsPath(path), undefined, payload);
    if (response.status !== 201) {
      throw new GitHubApiError(
        "contents.put",
        classifyHttpStatus(response.status, response.headers, response.bodyText),
        response.status,
      );
    }
    try {
      const parsed = JSON.parse(response.bodyText) as {
        content?: { path?: string; sha?: string } | null;
        commit?: { sha?: string } | null;
      };
      if (!parsed.content || typeof parsed.content.sha !== "string" || parsed.content.sha === "") {
        throw new GitHubApiError("contents.put", "retryable", 201);
      }
      return {
        path,
        blobSha: parsed.content.sha,
        commitSha: typeof parsed.commit?.sha === "string" ? parsed.commit.sha : "",
      };
    } catch (error) {
      if (error instanceof GitHubApiError) throw error;
      throw new GitHubApiError("contents.put", "retryable", 201);
    }
  }

  async publish(path: string, job: TranscriptJob, content: string): Promise<PublishResult> {
    const remote = await this.inspectFile(path);
    if (remote.kind === "missing") {
      try {
        await this.createFile(path, content, commitMessage(job, path));
        return { outcome: "created", remote, httpStatus: 201 };
      } catch (createError) {
        return this.resolveCreateFailure(path, job, createError);
      }
    }
    if (remote.kind === "file") {
      if (remote.contentHash !== null && remote.contentHash === job.contentHash) {
        return { outcome: "unchanged", remote, httpStatus: 200 };
      }
      return { outcome: "conflict", remote, httpStatus: null };
    }
    return { outcome: "conflict", remote, httpStatus: null };
  }

  private async resolveCreateFailure(
    path: string,
    job: TranscriptJob,
    createError: unknown,
  ): Promise<PublishResult> {
    if (createError instanceof GitHubApiError && createError.category === "auth") {
      throw createError;
    }
    const recheck = await this.inspectFile(path);
    if (recheck.kind === "missing") {
      throw createError;
    }
    if (recheck.kind === "file") {
      if (recheck.contentHash !== null && recheck.contentHash === job.contentHash) {
        return { outcome: "unchanged", remote: recheck, httpStatus: 200 };
      }
      return { outcome: "conflict", remote: recheck, httpStatus: null };
    }
    return { outcome: "conflict", remote: recheck, httpStatus: null };
  }

  private async doRequest(
    method: string,
    rawPath: string,
    query?: URLSearchParams,
    payload?: unknown,
  ): Promise<ApiResponse> {
    const response = await this.once(method, rawPath, query, payload);
    if (response.status === 401 && this.credentials) {
      try {
        await this.credentials.forceRefresh();
      } catch {
        throw new GitHubApiError(opName(method, rawPath), "auth", 401);
      }
      return this.once(method, rawPath, query, payload);
    }
    return response;
  }

  private async once(
    method: string,
    rawPath: string,
    query?: URLSearchParams,
    payload?: unknown,
  ): Promise<ApiResponse> {
    const op = opName(method, rawPath);
    const querySuffix = query && query.toString() ? `?${query.toString()}` : "";
    const url = `${this.baseUrl}${rawPath}${querySuffix}`;

    const headers: Record<string, string> = {
      Accept: GITHUB_ACCEPT_HEADER,
      "X-GitHub-Api-Version": GITHUB_API_VERSION,
    };
    let body: string | undefined;
    if (payload !== undefined) {
      headers["Content-Type"] = "application/json";
      body = JSON.stringify(payload);
    }
    if (this.credentials) {
      try {
        headers.Authorization = await this.credentials.authorizationHeader();
      } catch {
        throw new GitHubApiError(op, "auth", 0);
      }
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.requestTimeoutMs);
    let response: Response;
    try {
      response = await this.fetchFn(url, {
        method,
        headers,
        body,
        signal: controller.signal,
      });
    } catch {
      throw new GitHubApiError(op, "retryable", 0);
    } finally {
      clearTimeout(timer);
    }

    let bodyText: string;
    try {
      bodyText = await response.text();
    } catch {
      throw new GitHubApiError(op, "retryable", response.status);
    }
    if (new TextEncoder().encode(bodyText).byteLength > this.maxResponseBytes) {
      throw new GitHubApiError(op, "permanent", response.status);
    }
    return { status: response.status, headers: response.headers, bodyText };
  }

  private repoPath(): string {
    return `/repos/${encodeURIComponent(this.owner)}/${encodeURIComponent(this.repo)}`;
  }

  private contentsPath(path: string): string {
    const trimmed = path.replace(/^\/+|\/+$/g, "");
    if (!trimmed) return `${this.repoPath()}/contents`;
    const encoded = trimmed
      .split("/")
      .map((segment) => encodeURIComponent(segment))
      .join("/");
    return `${this.repoPath()}/contents/${encoded}`;
  }
}

function parseContentsResponse(path: string, bodyText: string): RemoteFile {
  const trimmed = bodyText.trim();
  if (trimmed.startsWith("[")) {
    return { path, kind: "directory", blobSha: "", contentHash: null, size: 0 };
  }
  let parsed: {
    type?: unknown;
    sha?: unknown;
    size?: unknown;
    encoding?: unknown;
    content?: unknown;
  };
  try {
    parsed = JSON.parse(trimmed) as typeof parsed;
  } catch {
    throw new GitHubApiError("contents.get", "permanent", 200);
  }
  const blobSha = typeof parsed.sha === "string" ? parsed.sha : "";
  const size = typeof parsed.size === "number" ? parsed.size : 0;
  switch (parsed.type) {
    case "file": {
      if (parsed.encoding !== "base64" || typeof parsed.content !== "string" || parsed.content === "") {
        return { path, kind: "malformed", blobSha, contentHash: null, size };
      }
      const decoded = decodeUtf8Base64(parsed.content);
      if (decoded === null) {
        return { path, kind: "malformed", blobSha, contentHash: null, size };
      }
      const hash = parseTranscriptHash(decoded);
      if (hash === null) {
        return { path, kind: "malformed", blobSha, contentHash: null, size };
      }
      return { path, kind: "file", blobSha, contentHash: hash, size };
    }
    case "dir":
      return { path, kind: "directory", blobSha, contentHash: null, size: 0 };
    case "symlink":
      return { path, kind: "symlink", blobSha, contentHash: null, size: 0 };
    case "submodule":
      return { path, kind: "submodule", blobSha, contentHash: null, size: 0 };
    default:
      return { path, kind: "malformed", blobSha, contentHash: null, size: 0 };
  }
}
