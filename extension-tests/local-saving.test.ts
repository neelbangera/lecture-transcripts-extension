/**
 * Local saving: the `chrome.downloads` saver on its own, and the uploader's
 * "local" and "both" save modes end to end through the background coordinator.
 */

import { describe, expect, it } from "vitest";

import { BackgroundCoordinator } from "../extension/src/background";
import { ExtensionStorage } from "../extension/src/extension-storage";
import type { GitHubStorageArea } from "../extension/src/github-config";
import { InExtensionUploader } from "../extension/src/in-extension-uploader";
import {
  LOCAL_LEDGER_STORAGE_KEY,
  LocalSaveError,
  LocalSaver,
  localFilename,
  markdownDataUrl,
  type DownloadDelta,
  type DownloadsApi,
} from "../extension/src/local-saver";
import {
  SAVE_SETTINGS_STORAGE_KEY,
  effectiveWriteTimestamped,
  validateSaveSettings,
} from "../extension/src/save-mode";
import { createTranscriptJob, type TranscriptJob } from "../extension/src/transcript-job";

class MemoryStorageArea implements GitHubStorageArea {
  readonly values = new Map<string, unknown>();
  async get(keys?: string | string[] | null): Promise<Record<string, unknown>> {
    const requested = keys == null ? [...this.values.keys()] : Array.isArray(keys) ? keys : [keys];
    const result: Record<string, unknown> = {};
    for (const key of requested) if (this.values.has(key)) result[key] = structuredClone(this.values.get(key));
    return result;
  }
  async set(items: Record<string, unknown>): Promise<void> {
    for (const [key, value] of Object.entries(items)) this.values.set(key, structuredClone(value));
  }
  async remove(keys: string | string[]): Promise<void> {
    for (const key of Array.isArray(keys) ? keys : [keys]) this.values.delete(key);
  }
}

/** Records downloads and finishes each one (or interrupts it) on the next tick. */
class FakeDownloads implements DownloadsApi {
  readonly saved: Array<{ filename: string; text: string }> = [];
  interruptNext = false;
  private nextId = 1;
  private readonly listeners = new Set<(delta: DownloadDelta) => void>();
  onChanged = {
    addListener: (listener: (delta: DownloadDelta) => void) => void this.listeners.add(listener),
    removeListener: (listener: (delta: DownloadDelta) => void) => void this.listeners.delete(listener),
  };
  async download(options: { url: string; filename: string }): Promise<number> {
    const id = this.nextId++;
    const interrupted = this.interruptNext;
    this.interruptNext = false;
    const base64 = options.url.slice(options.url.indexOf(",") + 1);
    const text = new TextDecoder().decode(Uint8Array.from(atob(base64), (c) => c.charCodeAt(0)));
    if (!interrupted) this.saved.push({ filename: options.filename, text });
    setTimeout(() => {
      for (const listener of [...this.listeners]) {
        listener(interrupted
          ? { id, state: { current: "interrupted" }, error: { current: "FILE_FAILED" } }
          : { id, state: { current: "complete" } });
      }
    }, 0);
    return id;
  }
  async search(): Promise<Array<{ id: number; state?: string }>> {
    return [];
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
    transcript: "A sufficiently long stable transcript body for the local saving test, café ✓.",
    timestampedTranscript: "[00:00:05] Hello everyone.\n[00:01:12] Today we cover relational algebra.",
    ...overrides,
  });
}

function setup(fetchFn: typeof fetch = async () => new Response("{}", { status: 404 })) {
  const area = new MemoryStorageArea();
  const downloads = new FakeDownloads();
  const nowMs = Date.parse("2026-09-20T12:00:00Z");
  const uploader = new InExtensionUploader({
    storageArea: area,
    fetchFn,
    downloads,
    now: () => nowMs,
    randomSource: () => 0.5,
    disablePollTimer: true,
  });
  const coordinator = new BackgroundCoordinator({
    client: uploader,
    storage: new ExtensionStorage(area),
    runtime: { id: "ext-1", getManifest: () => ({ version: "0.3.0" }) },
    now: () => nowMs,
    loadAutoCapture: async () => false,
    loadNotificationsEnabled: async () => false,
  });
  return { area, downloads, coordinator };
}

const popup = { id: "ext-1" };
const leccap = { id: "ext-1", url: "https://leccap.engin.umich.edu/leccap/player/r/lecture-1" };

describe("save settings", () => {
  it("defaults to GitHub and falls back to the GitHub config's timestamped choice", () => {
    expect(validateSaveSettings(undefined)).toEqual({ mode: "github", writeTimestamped: null });
    expect(validateSaveSettings({ mode: "nope", writeTimestamped: "yes" })).toEqual({ mode: "github", writeTimestamped: null });
    expect(effectiveWriteTimestamped({ mode: "local", writeTimestamped: null }, { writeTimestamped: false })).toBe(false);
    expect(effectiveWriteTimestamped({ mode: "local", writeTimestamped: true }, { writeTimestamped: false })).toBe(true);
    expect(effectiveWriteTimestamped({ mode: "local", writeTimestamped: null }, null)).toBe(true);
  });
});

describe("LocalSaver", () => {
  it("saves UTF-8 Markdown under Lecture Transcripts/ and skips unchanged content", async () => {
    const area = new MemoryStorageArea();
    const downloads = new FakeDownloads();
    const saver = new LocalSaver({ downloads, storageArea: area });

    expect(await saver.save("eecs484/001.md", "hash-a", "# Café ✓\n")).toBe("saved");
    expect(downloads.saved).toEqual([{ filename: "Lecture Transcripts/eecs484/001.md", text: "# Café ✓\n" }]);
    expect(await saver.save("eecs484/001.md", "hash-a", "# Café ✓\n")).toBe("skipped");
    expect(downloads.saved).toHaveLength(1);

    // New content at the same path is saved again; Chrome's "uniquify" keeps the old file.
    expect(await saver.save("eecs484/001.md", "hash-b", "# Changed\n")).toBe("saved");
    expect(downloads.saved).toHaveLength(2);
    expect(Object.keys((await area.get(LOCAL_LEDGER_STORAGE_KEY))[LOCAL_LEDGER_STORAGE_KEY] as object)).toEqual(["eecs484/001.md"]);
  });

  it("reports interrupted downloads and does not record them", async () => {
    const area = new MemoryStorageArea();
    const downloads = new FakeDownloads();
    const saver = new LocalSaver({ downloads, storageArea: area });
    downloads.interruptNext = true;
    await expect(saver.save("eecs484/001.md", "hash-a", "x")).rejects.toBeInstanceOf(LocalSaveError);
    expect(await saver.save("eecs484/001.md", "hash-a", "x")).toBe("saved");
  });

  it("fails clearly without the downloads API and rejects unsafe paths", async () => {
    const saver = new LocalSaver({ downloads: null, storageArea: new MemoryStorageArea() });
    await expect(saver.save("eecs484/001.md", "h", "x")).rejects.toThrow(/unavailable/);
    expect(() => localFilename("../etc/passwd")).toThrow(LocalSaveError);
    expect(() => localFilename("/abs.md")).toThrow(LocalSaveError);
    expect(markdownDataUrl("é")).toBe("data:text/markdown;charset=utf-8;base64,w6k=");
  });
});

describe("save modes end to end", () => {
  it("local-only mode saves without GitHub and never calls the network", async () => {
    let fetches = 0;
    const { area, downloads, coordinator } = setup(async () => {
      fetches += 1;
      return new Response("{}", { status: 500 });
    });

    const switched = await coordinator.handleMessage({ type: "popup_set_save_mode", mode: "local" }, popup);
    expect(switched.ok).toBe(true);
    expect(switched.snapshot?.save).toEqual({ mode: "local", writeTimestamped: true, localFolder: "Lecture Transcripts" });
    expect((await area.get(SAVE_SETTINGS_STORAGE_KEY))[SAVE_SETTINGS_STORAGE_KEY]).toEqual({ mode: "local", writeTimestamped: null });

    const capture = await coordinator.handleMessage({ type: "capture_job", job: makeJob() }, leccap);
    expect(capture.ok).toBe(true);
    const status = await coordinator.handleMessage({ type: "popup_status" }, popup);
    expect(status.snapshot?.uploader?.counts.uploaded).toBe(1);
    expect(downloads.saved.map((file) => file.filename)).toEqual([
      "Lecture Transcripts/eecs484/001.md",
      "Lecture Transcripts/eecs484/timestamped/001.md",
    ]);
    expect(downloads.saved[0].text).toContain("café ✓");
    expect(fetches).toBe(0);

    // Recapturing the same lecture saves nothing new.
    await coordinator.handleMessage({ type: "capture_job", job: makeJob() }, leccap);
    expect(downloads.saved).toHaveLength(2);
  });

  it("local-only mode honors the timestamped switch", async () => {
    const { downloads, coordinator } = setup();
    await coordinator.handleMessage({ type: "popup_set_save_mode", mode: "local", writeTimestamped: false }, popup);
    await coordinator.handleMessage({ type: "capture_job", job: makeJob() }, leccap);
    await coordinator.handleMessage({ type: "popup_status" }, popup);
    expect(downloads.saved.map((file) => file.filename)).toEqual(["Lecture Transcripts/eecs484/001.md"]);
  });

  it("both mode saves the local copy at once while GitHub is not connected, and keeps the job queued", async () => {
    const { downloads, coordinator } = setup();
    await coordinator.handleMessage({ type: "popup_set_save_mode", mode: "both" }, popup);
    await coordinator.handleMessage({ type: "capture_job", job: makeJob() }, leccap);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(downloads.saved).toHaveLength(2);
    const status = await coordinator.handleMessage({ type: "popup_status" }, popup);
    expect(status.snapshot?.uploader?.counts.queued).toBe(1);
    expect(status.snapshot?.uploader?.counts.uploaded).toBe(0);
  });

  it("switching a waiting job from GitHub to local saves it", async () => {
    const { downloads, coordinator } = setup();
    await coordinator.handleMessage({ type: "capture_job", job: makeJob() }, leccap);
    expect(downloads.saved).toHaveLength(0);
    const switched = await coordinator.handleMessage({ type: "popup_set_save_mode", mode: "local" }, popup);
    expect(switched.snapshot?.uploader?.counts.uploaded).toBe(1);
    expect(downloads.saved).toHaveLength(2);
  });

  it("rejects unknown modes", async () => {
    const { coordinator } = setup();
    const response = await coordinator.handleMessage({ type: "popup_set_save_mode", mode: "dropbox" }, popup);
    expect(response.ok).toBe(false);
    expect(response.errorCategory).toBe("invalid_message");
  });
});
