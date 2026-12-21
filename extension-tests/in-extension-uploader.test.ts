import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { BackgroundCoordinator } from "../extension/src/background";
import { ExtensionStorage } from "../extension/src/extension-storage";
import { GitHubAuthManager } from "../extension/src/github-auth";
import {
  GitHubApiError,
  GitHubClient,
  commitMessage,
  decodeUtf8Base64,
  encodeUtf8Base64,
} from "../extension/src/github-client";
import {
  DEFAULT_GITHUB_APP_CLIENT_ID,
  ExtensionCredentialStore,
  GITHUB_CREDENTIAL_STORAGE_KEY,
  parseRepositoryInput,
  validateClientId,
  type GitHubStorageArea,
} from "../extension/src/github-config";
import { InExtensionUploader } from "../extension/src/in-extension-uploader";
import {
  oneLinePerTimestamp,
  parseTranscriptHash,
  publishSourceUrl,
  renderPlainMarkdown,
  renderTimestampedMarkdown,
} from "../extension/src/markdown";
import { createTranscriptJob, type TranscriptJob } from "../extension/src/transcript-job";
import {
  UploadQueue,
  computeBackoffDelayMs,
  targetPathFor,
  timestampedPathFor,
} from "../extension/src/upload-queue";

const TRANSCRIPT =
  "A sufficiently long stable transcript body for the pure browser extension uploader test.";
const TIMESTAMPED =
  "[00:00:05]\nHello everyone,\nwelcome to EECS 484.\n[00:01:12] Today we cover relational algebra.";

class MemoryStorageArea implements GitHubStorageArea {
  readonly values = new Map<string, unknown>();

  async get(keys?: string | string[] | null): Promise<Record<string, unknown>> {
    const requested =
      keys == null ? [...this.values.keys()] : Array.isArray(keys) ? keys : [keys];
    const result: Record<string, unknown> = {};
    for (const key of requested) {
      if (this.values.has(key)) {
        result[key] = structuredClone(this.values.get(key));
      }
    }
    return result;
  }

  async set(items: Record<string, unknown>): Promise<void> {
    for (const [key, value] of Object.entries(items)) {
      this.values.set(key, structuredClone(value));
    }
  }

  async remove(keys: string | string[]): Promise<void> {
    const list = Array.isArray(keys) ? keys : [keys];
    for (const key of list) {
      this.values.delete(key);
    }
  }
}

function makeJob(overrides: Partial<Parameters<typeof createTranscriptJob>[0]> = {}): TranscriptJob {
  return createTranscriptJob({
    courseName: "EECS 484",
    term: "Fall 2026",
    lectureNumber: 1,
    lectureDate: "2026-09-08",
    displayTitle: "Intro, Smith",
    sourceUrl: "https://leccap.engin.umich.edu/leccap/player/r/lecture-1",
    capturedAt: "2026-09-08T18:00:00Z",
    transcript: TRANSCRIPT,
    timestampedTranscript: TIMESTAMPED,
    ...overrides,
  });
}

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

describe("markdown rendering and hash parsing", () => {
  it("renders plain and timestamped Markdown with bottom metadata and parses hash back", () => {
    const job = makeJob();
    const plain = renderPlainMarkdown(job);
    expect(plain.startsWith("## Transcript\n\n")).toBe(true);
    expect(plain).toContain("course: 'EECS 484'\n");
    expect(plain).toContain("term: '2026-fall'\n");
    expect(plain).toContain("lecture: 1\n");
    expect(plain).toContain(`transcript_sha256: '${job.contentHash}'\n`);
    expect(parseTranscriptHash(plain)).toBe(job.contentHash);

    const ts = renderTimestampedMarkdown(job);
    expect(ts.startsWith("## Timestamped transcript\n\n")).toBe(true);
    expect(ts).toContain("[00:00:05] Hello everyone, welcome to EECS 484.\n[00:01:12] Today we cover relational algebra.");
    expect(parseTranscriptHash(ts)).toBe(job.contentHash);
  });

  it("joins multiline caption entries onto one line per timestamp", () => {
    expect(oneLinePerTimestamp("[0:01]\nFirst line\nsecond line\n\n[0:10] Next")).toBe(
      "[0:01] First line second line\n[0:10] Next",
    );
  });

  it("supports legacy top frontmatter and rejects duplicate or malformed hashes", () => {
    const hash = "a".repeat(64);
    expect(parseTranscriptHash(`---\ntranscript_sha256: '${hash}'\n---\n\n## Transcript\n`)).toBe(hash);
    expect(parseTranscriptHash(`---\ntranscript_sha256: '${hash}'\ntranscript_sha256: '${hash}'\n---\n`)).toBeNull();
    expect(parseTranscriptHash("## Transcript\n\nNo metadata block\n")).toBeNull();
    expect(parseTranscriptHash(`---\ntranscript_sha256: 'not-a-hash'\n---\n`)).toBeNull();
  });

  it("matches protocol/source-url-vectors.json publish rules", () => {
    const vectors = JSON.parse(
      readFileSync(
        fileURLToPath(new URL("../protocol/source-url-vectors.json", import.meta.url)),
        "utf8",
      ),
    ) as Array<{
      id: string;
      expectedCanonicalUrl: string | null;
      expectedPublishSourceUrl: string | null;
    }>;

    for (const vector of vectors) {
      if (vector.expectedCanonicalUrl) {
        expect(publishSourceUrl(vector.expectedCanonicalUrl), vector.id).toBe(
          vector.expectedPublishSourceUrl,
        );
      }
    }
    const sensitiveJob = makeJob({
      sourceUrl: "https://leccap.engin.umich.edu/leccap/player/token/123",
    });
    expect(renderPlainMarkdown(sensitiveJob)).not.toContain("source_url:");
  });

  it("round-trips UTF-8 text through Base64 helpers", () => {
    const sample = "Lecture 1 — α + β → ∞ (café)";
    expect(decodeUtf8Base64(encodeUtf8Base64(sample))).toBe(sample);
  });
});

describe("github-config validation", () => {
  it("parses valid OWNER/REPO and GitHub HTTPS URLs", () => {
    expect(parseRepositoryInput("octocat/lecture-transcripts")).toEqual({
      owner: "octocat",
      repo: "lecture-transcripts",
    });
    expect(parseRepositoryInput("https://github.com/octocat/lecture-transcripts.git")).toEqual({
      owner: "octocat",
      repo: "lecture-transcripts",
    });
    expect(parseRepositoryInput("https://github.com/octocat/lecture-transcripts/")).toEqual({
      owner: "octocat",
      repo: "lecture-transcripts",
    });
  });

  it("rejects unsafe repository inputs and placeholder client IDs", () => {
    for (const bad of [
      "",
      "http://github.com/octocat/repo",
      "https://user:pass@github.com/octocat/repo",
      "https://gitlab.com/octocat/repo",
      "https://github.com/octocat/repo/extra",
      "https://github.com/octocat/repo?tab=readme",
      "octocat/../evil",
      "onlyowner",
    ]) {
      expect(() => parseRepositoryInput(bad), bad).toThrow();
    }
    expect(validateClientId(DEFAULT_GITHUB_APP_CLIENT_ID)).toBe(DEFAULT_GITHUB_APP_CLIENT_ID);
    expect(() => validateClientId("REPLACE_ME_CLIENT_ID")).toThrow();
    expect(() => validateClientId("short")).toThrow();
  });
});

describe("GitHubClient write-once publishing", () => {
  it("issues preflight GET then create-only PUT without sha", async () => {
    const job = makeJob();
    const calls: Array<{ method: string; url: string; body?: string }> = [];
    const client = new GitHubClient({
      owner: "octocat",
      repo: "transcripts",
      branch: "main",
      credentials: {
        authorizationHeader: async () => "Bearer test-token",
        forceRefresh: async () => "Bearer refreshed-token",
      },
      fetchFn: async (input, init) => {
        const url = String(input);
        const method = init?.method ?? "GET";
        calls.push({ method, url, body: typeof init?.body === "string" ? init.body : undefined });
        if (method === "GET") return jsonResponse({ message: "Not Found" }, 404);
        return jsonResponse({ content: { path: "eecs484/001.md", sha: "blob123" }, commit: { sha: "commit123" } }, 201);
      },
    });

    const result = await client.publish("eecs484/001.md", job, renderPlainMarkdown(job));
    expect(result.outcome).toBe("created");
    expect(calls).toHaveLength(2);
    expect(calls[0].method).toBe("GET");
    expect(calls[1].method).toBe("PUT");
    const putBody = JSON.parse(calls[1].body!) as Record<string, unknown>;
    expect(putBody.sha).toBeUndefined();
    expect(putBody.branch).toBe("main");
    expect(putBody.message).toBe(commitMessage(job, "eecs484/001.md"));
  });

  it("treats matching remote hash as unchanged and differing or malformed remote file as conflict", async () => {
    const job = makeJob();
    const sameContent = encodeUtf8Base64(renderPlainMarkdown(job));
    const clientSame = new GitHubClient({
      owner: "octocat",
      repo: "transcripts",
      branch: "main",
      fetchFn: async () =>
        jsonResponse({ type: "file", sha: "abc", size: 100, encoding: "base64", content: sameContent }),
    });
    expect((await clientSame.publish("eecs484/001.md", job, renderPlainMarkdown(job))).outcome).toBe("unchanged");

    const differentContent = encodeUtf8Base64(`## Transcript\n\nOther\n\n---\ntranscript_sha256: '${"b".repeat(64)}'\n---\n`);
    const clientDiff = new GitHubClient({
      owner: "octocat",
      repo: "transcripts",
      branch: "main",
      fetchFn: async () =>
        jsonResponse({ type: "file", sha: "abc", size: 100, encoding: "base64", content: differentContent }),
    });
    const conflict = await clientDiff.publish("eecs484/001.md", job, renderPlainMarkdown(job));
    expect(conflict.outcome).toBe("conflict");
    expect(conflict.remote.contentHash).toBe("b".repeat(64));

    const clientMalformed = new GitHubClient({
      owner: "octocat",
      repo: "transcripts",
      branch: "main",
      fetchFn: async () =>
        jsonResponse({ type: "file", sha: "abc", size: 10, encoding: "base64", content: encodeUtf8Base64("no frontmatter") }),
    });
    const malformed = await clientMalformed.publish("eecs484/001.md", job, renderPlainMarkdown(job));
    expect(malformed.outcome).toBe("conflict");
    expect(malformed.remote.kind).toBe("malformed");
  });

  it("forces one token refresh on 401 and classifies 403 rate limits vs permission errors", async () => {
    let attempts = 0;
    let refreshed = 0;
    const client = new GitHubClient({
      owner: "octocat",
      repo: "transcripts",
      branch: "main",
      credentials: {
        authorizationHeader: async () => (refreshed > 0 ? "Bearer new-tok" : "Bearer old-tok"),
        forceRefresh: async () => {
          refreshed += 1;
          return "Bearer new-tok";
        },
      },
      fetchFn: async () => {
        attempts += 1;
        if (attempts === 1) return jsonResponse({ message: "Bad credentials" }, 401);
        return jsonResponse({ message: "Not Found" }, 404);
      },
    });
    const remote = await client.inspectFile("eecs484/001.md");
    expect(remote.kind).toBe("missing");
    expect(refreshed).toBe(1);

    const rateLimitedClient = new GitHubClient({
      owner: "octocat",
      repo: "transcripts",
      branch: "main",
      fetchFn: async () =>
        jsonResponse({ message: "API rate limit exceeded" }, 403, { "x-ratelimit-remaining": "0" }),
    });
    await expect(rateLimitedClient.inspectFile("eecs484/001.md")).rejects.toMatchObject({
      category: "rate_limit",
    } satisfies Partial<GitHubApiError>);
  });
});

describe("GitHubAuthManager Device Flow", () => {
  it("discovers a public repo ID and completes repo-scoped Device Flow", async () => {
    const storage = new MemoryStorageArea();
    const store = new ExtensionCredentialStore(storage);
    const tokenRequests: URLSearchParams[] = [];
    let nowMs = Date.parse("2026-09-20T12:00:00Z");

    const auth = new GitHubAuthManager({
      store,
      now: () => nowMs,
      fetchFn: async (input, init) => {
        const url = String(input);
        if (url === "https://api.github.com/repos/octocat/transcripts") {
          return jsonResponse({ id: 9001, full_name: "octocat/transcripts" });
        }
        if (url === "https://api.github.com/repos/octocat/transcripts/contents?ref=main") {
          return jsonResponse([]);
        }
        if (url === "https://github.com/login/device/code") {
          return jsonResponse({
            device_code: "dev-code-1",
            user_code: "ABCD-1234",
            verification_uri: "https://github.com/login/device",
            expires_in: 900,
            interval: 5,
          });
        }
        if (url === "https://github.com/login/oauth/access_token") {
          const params = new URLSearchParams(String(init?.body ?? ""));
          tokenRequests.push(params);
          if (tokenRequests.length === 1) {
            return jsonResponse({ error: "authorization_pending" });
          }
          return jsonResponse({
            access_token: "ghu_pubtoken",
            refresh_token: "ghr_pubrefresh",
            token_type: "bearer",
            expires_in: 28800,
            refresh_token_expires_in: 15897600,
          });
        }
        return jsonResponse({}, 404);
      },
    });

    await auth.restore({
      schemaVersion: 1,
      githubAppClientId: DEFAULT_GITHUB_APP_CLIENT_ID,
      owner: "octocat",
      repo: "transcripts",
      repositoryId: null,
      branch: "main",
      writeTimestamped: true,
    });

    const tx = await auth.begin();
    expect(tx?.userCode).toBe("ABCD-1234");
    expect(tx?.purpose).toBe("publish");
    expect(auth.getState()).toBe("authorizing");
    expect(auth.getConfig()?.repositoryId).toBe(9001);

    expect(await auth.poll()).toBe("authorizing");
    expect(await auth.poll()).toBe("connected");
    expect(tokenRequests[1].get("repository_id")).toBe("9001");
    expect(await auth.authorizationHeader()).toBe("Bearer ghu_pubtoken");
  });

  it("handles private repository discovery without saving the temporary token", async () => {
    const storage = new MemoryStorageArea();
    const store = new ExtensionCredentialStore(storage);
    let deviceCount = 0;

    const auth = new GitHubAuthManager({
      store,
      now: () => Date.parse("2026-09-20T12:00:00Z"),
      fetchFn: async (input, init) => {
        const url = String(input);
        const authHeader = (init?.headers as Record<string, string> | undefined)?.Authorization;
        if (url === "https://api.github.com/repos/octocat/private-notes") {
          if (!authHeader) return jsonResponse({ message: "Not Found" }, 404);
          return jsonResponse({ id: 7777, full_name: "octocat/private-notes" });
        }
        if (url === "https://api.github.com/repos/octocat/private-notes/contents?ref=main") {
          return jsonResponse([]);
        }
        if (url === "https://github.com/login/device/code") {
          deviceCount += 1;
          return jsonResponse({
            device_code: `dev-code-${deviceCount}`,
            user_code: `CODE-000${deviceCount}`,
            verification_uri: "https://github.com/login/device",
            expires_in: 900,
            interval: 5,
          });
        }
        if (url === "https://github.com/login/oauth/access_token") {
          const params = new URLSearchParams(String(init?.body ?? ""));
          if (params.get("device_code") === "dev-code-1") {
            expect(params.get("repository_id")).toBeNull();
            return jsonResponse({ access_token: "ghu_temp_discovery", token_type: "bearer" });
          }
          expect(params.get("repository_id")).toBe("7777");
          return jsonResponse({
            access_token: "ghu_scoped_publish",
            refresh_token: "ghr_scoped_refresh",
            token_type: "bearer",
            expires_in: 28800,
          });
        }
        return jsonResponse({}, 404);
      },
    });

    await auth.restore({
      schemaVersion: 1,
      githubAppClientId: DEFAULT_GITHUB_APP_CLIENT_ID,
      owner: "octocat",
      repo: "private-notes",
      repositoryId: null,
      branch: "main",
      writeTimestamped: true,
    });

    const step1 = await auth.begin();
    expect(step1?.purpose).toBe("discovery");
    expect(step1?.userCode).toBe("CODE-0001");

    // Step 1 poll discovers repo ID, discards temporary token, and opens step 2.
    expect(await auth.poll()).toBe("authorizing");
    expect(storage.values.get(GITHUB_CREDENTIAL_STORAGE_KEY)).toBeUndefined();
    expect(auth.getConfig()?.repositoryId).toBe(7777);
    expect(auth.getTransaction()?.purpose).toBe("publish");
    expect(auth.getTransaction()?.userCode).toBe("CODE-0002");

    // Step 2 poll obtains the repo-scoped publishing token and verifies contents.
    expect(await auth.poll()).toBe("connected");
    expect(await auth.authorizationHeader()).toBe("Bearer ghu_scoped_publish");
  });

  it("enforces device-flow poll intervals across statusRequest, pollAndDrain, and slow_down", async () => {
    const area = new MemoryStorageArea();
    let nowMs = Date.parse("2026-09-20T12:00:00.750Z");
    let tokenPolls = 0;

    const fetchFn: typeof fetch = async (input) => {
      const url = String(input);
      if (url === "https://api.github.com/repos/octocat/notes") {
        return jsonResponse({ id: 5555, full_name: "octocat/notes" });
      }
      if (url === "https://api.github.com/repos/octocat/notes/contents?ref=main") {
        return jsonResponse([]);
      }
      if (url === "https://github.com/login/device/code") {
        return jsonResponse({
          device_code: "dev-rate-1",
          user_code: "RATE-1234",
          verification_uri: "https://github.com/login/device",
          expires_in: 900,
          interval: 5,
        });
      }
      if (url === "https://github.com/login/oauth/access_token") {
        tokenPolls += 1;
        if (tokenPolls === 1) {
          return jsonResponse({ error: "authorization_pending" });
        }
        if (tokenPolls === 2) {
          return jsonResponse({ error: "slow_down", interval: 10 });
        }
        return jsonResponse({
          access_token: "ghu_rate_ok",
          refresh_token: "ghr_rate_ok",
          token_type: "bearer",
          expires_in: 28800,
        });
      }
      return jsonResponse({}, 404);
    };

    const uploader = new InExtensionUploader({
      storageArea: area,
      fetchFn,
      now: () => nowMs,
      disablePollTimer: true,
    });
    await uploader.saveDestination({ repository: "octocat/notes" });
    const started = await uploader.connect("0.1.0");
    expect(started.authState).toBe("authorizing");
    expect(tokenPolls).toBe(0);

    // Repeated status checks and alarm drains before the 5s interval do not poll GitHub.
    await uploader.statusRequest();
    await uploader.pollAndDrain();
    nowMs += 4_999;
    await uploader.statusRequest();
    expect(tokenPolls).toBe(0);

    // At exactly 5s, poll #1 runs and schedules nextPollAt +5s.
    nowMs += 1;
    await uploader.statusRequest();
    expect(tokenPolls).toBe(1);

    // Calling again immediately or at +4s does not double-poll.
    await uploader.pollAndDrain();
    nowMs += 4_000;
    await uploader.statusRequest();
    expect(tokenPolls).toBe(1);

    // At +5s after poll #1, poll #2 gets slow_down (interval: 10).
    nowMs += 1_000;
    await uploader.statusRequest();
    expect(tokenPolls).toBe(2);

    // Before 10s elapses, no poll fires — even after a service-worker restart restoring from storage.
    nowMs += 9_999;
    const restarted = new InExtensionUploader({
      storageArea: area,
      fetchFn,
      now: () => nowMs,
      disablePollTimer: true,
    });
    await restarted.statusRequest();
    expect(tokenPolls).toBe(2);

    // At 10s after slow_down, poll #3 succeeds.
    nowMs += 1;
    const connected = await restarted.statusRequest();
    expect(tokenPolls).toBe(3);
    expect(connected.authState).toBe("connected");
  });
});

describe("UploadQueue semantics", () => {
  it("dedupes lectures by hash and keeps first-capture-wins for discussions", async () => {
    const queue = new UploadQueue(new MemoryStorageArea());
    const lec1 = makeJob({ lectureNumber: 1 });
    const lec1Dup = makeJob({ lectureNumber: 1 });
    const disc1 = makeJob({ kind: "discussion", lectureNumber: 2, transcript: `${TRANSCRIPT} section 011` });
    const disc1OtherSection = makeJob({ kind: "discussion", lectureNumber: 2, transcript: `${TRANSCRIPT} section 012` });

    expect((await queue.enqueue(lec1)).outcome).toBe("queued");
    expect((await queue.enqueue(lec1Dup)).outcome).toBe("duplicate");
    expect((await queue.enqueue(disc1)).outcome).toBe("queued");
    expect((await queue.enqueue(disc1OtherSection)).outcome).toBe("duplicate");

    expect(targetPathFor(lec1)).toBe("eecs484/001.md");
    expect(timestampedPathFor(lec1)).toBe("eecs484/timestamped/001.md");
    expect(targetPathFor(disc1)).toBe("eecs484/discussions/002.md");
    expect(timestampedPathFor(disc1)).toBe("eecs484/discussions/timestamped/002.md");
    expect(computeBackoffDelayMs(0, () => 0.5)).toBe(5_000);
    expect(computeBackoffDelayMs(99, () => 0.5)).toBe(60 * 60_000);
  });
});

describe("InExtensionUploader + BackgroundCoordinator end-to-end", () => {
  it("configures repo, authorizes via Device Flow, uploads plain + timestamped files, and resets cleanly", async () => {
    const area = new MemoryStorageArea();
    const putPaths: string[] = [];
    const remoteFiles = new Map<string, string>();
    let nowMs = Date.parse("2026-09-20T12:00:00Z");

    const fetchFn: typeof fetch = async (input, init) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      if (url === "https://api.github.com/repos/octocat/lecture-notes") {
        return jsonResponse({ id: 4242, full_name: "octocat/lecture-notes" });
      }
      if (url === "https://api.github.com/repos/octocat/lecture-notes/contents?ref=main") {
        return jsonResponse([]);
      }
      if (url === "https://github.com/login/device/code") {
        return jsonResponse({
          device_code: "dev-e2e",
          user_code: "E2E1-2345",
          verification_uri: "https://github.com/login/device",
          expires_in: 900,
          interval: 5,
        });
      }
      if (url === "https://github.com/login/oauth/access_token") {
        return jsonResponse({
          access_token: "ghu_e2e_token",
          refresh_token: "ghr_e2e_refresh",
          token_type: "bearer",
          expires_in: 28800,
        });
      }
      const match = /^https:\/\/api\.github\.com\/repos\/octocat\/lecture-notes\/contents\/([^?]+)/.exec(url);
      if (match) {
        const path = match[1].split("/").map(decodeURIComponent).join("/");
        if (method === "GET") {
          const existing = remoteFiles.get(path);
          if (!existing) return jsonResponse({ message: "Not Found" }, 404);
          return jsonResponse({
            type: "file",
            sha: "blob-sha",
            size: existing.length,
            encoding: "base64",
            content: existing,
          });
        }
        if (method === "PUT") {
          const parsed = JSON.parse(String(init?.body ?? "{}")) as { content: string };
          putPaths.push(path);
          remoteFiles.set(path, parsed.content);
          return jsonResponse({ content: { path, sha: "blob-sha" }, commit: { sha: "commit-sha" } }, 201);
        }
      }
      return jsonResponse({ message: "Not Found" }, 404);
    };

    const uploader = new InExtensionUploader({
      storageArea: area,
      fetchFn,
      now: () => nowMs,
      randomSource: () => 0.5,
      disablePollTimer: true,
    });
    const coordinator = new BackgroundCoordinator({
      client: uploader,
      storage: new ExtensionStorage(area),
      runtime: { id: "ext-1", getManifest: () => ({ version: "0.1.0" }) },
      now: () => nowMs,
      loadAutoCapture: async () => false,
      loadNotificationsEnabled: async () => false,
    });

    const sender = { id: "ext-1" };
    const leccapSender = { id: "ext-1", url: "https://leccap.engin.umich.edu/leccap/player/r/lecture-1" };

    // 1. Save repository + start Device Flow (must not poll GitHub before interval elapses).
    const saved = await coordinator.handleMessage(
      {
        type: "popup_save_destination",
        repository: "https://github.com/octocat/lecture-notes",
        connect: true,
      },
      sender,
    );
    expect(saved.ok).toBe(true);
    expect(saved.snapshot?.destination?.owner).toBe("octocat");
    expect(saved.snapshot?.destination?.repo).toBe("lecture-notes");
    expect(saved.snapshot?.uploader?.authState).toBe("authorizing");
    expect(saved.snapshot?.uploader?.authorization.userCode).toBe("E2E1-2345");

    // Advance past the 5s device-flow poll interval to complete authorization.
    nowMs += 5_000;
    const connected = await coordinator.handleMessage({ type: "popup_status" }, sender);
    expect(connected.ok).toBe(true);
    expect(connected.snapshot?.uploader?.authState).toBe("connected");

    // 2. Capture a lecture transcript -> uploads both plain and timestamped files directly to GitHub.
    const capture = await coordinator.handleMessage(
      { type: "capture_job", job: makeJob() },
      leccapSender,
    );
    expect(capture.ok).toBe(true);
    expect(putPaths).toEqual(["eecs484/001.md", "eecs484/timestamped/001.md"]);

    const afterUpload = await coordinator.handleMessage({ type: "popup_status" }, sender);
    expect(afterUpload.snapshot?.uploader?.counts.uploaded).toBe(1);

    // 3. Reset for a new repository clears queue, credentials, and destination config cleanly.
    const reset = await coordinator.handleMessage({ type: "popup_reset_destination" }, sender);
    expect(reset.ok).toBe(true);
    expect(reset.snapshot?.destination).toBeNull();
    const afterReset = await coordinator.handleMessage({ type: "popup_status" }, sender);
    expect(afterReset.snapshot?.uploader?.counts.uploaded).toBe(0);
    expect(afterReset.snapshot?.uploader?.authState).toBe("not_connected");
  });
});
