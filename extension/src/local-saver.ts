/**
 * Saves transcript Markdown into the browser's Downloads folder with the
 * `chrome.downloads` API, mirroring the repository layout:
 * `Downloads/Lecture Transcripts/eecs484/001.md`.
 *
 * Write-once, like GitHub publishing:
 * - A ledger in `chrome.storage.local` remembers the content hash saved at each
 *   path, so recapturing an unchanged lecture saves nothing.
 * - Downloads use `conflictAction: "uniquify"`, so an existing file on disk is
 *   never overwritten; Chrome writes `001 (1).md` beside it instead.
 */

import { LOCAL_FOLDER } from "./save-mode";

export const LOCAL_LEDGER_STORAGE_KEY = "lectureTranscriptsLocalSaves";
/** Oldest ledger entries are dropped past this many paths. */
export const LOCAL_LEDGER_MAX_ENTRIES = 5000;
const COMPLETE_TIMEOUT_MS = 30_000;

export interface DownloadDelta {
  id: number;
  state?: { current?: string };
  error?: { current?: string };
}

export interface DownloadsApi {
  download(options: {
    url: string;
    filename: string;
    conflictAction: "uniquify";
    saveAs: boolean;
  }): Promise<number>;
  search(query: { id: number }): Promise<Array<{ id: number; state?: string; error?: string }>>;
  onChanged: {
    addListener(listener: (delta: DownloadDelta) => void): void;
    removeListener(listener: (delta: DownloadDelta) => void): void;
  };
}

export interface LedgerStorageArea {
  get(keys?: string | string[] | null): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
}

interface LedgerEntry {
  hash: string;
  at: number;
}

export class LocalSaveError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LocalSaveError";
  }
}

export function defaultDownloadsApi(): DownloadsApi | null {
  const chromeApi = (globalThis as { chrome?: { downloads?: DownloadsApi } }).chrome;
  return chromeApi?.downloads ?? null;
}

/** `Lecture Transcripts/<path>`; the path comes from a validated identity. */
export function localFilename(path: string): string {
  if (path === "" || path.startsWith("/") || path.split("/").some((part) => part === "" || part === "." || part === "..")) {
    throw new LocalSaveError("Unsafe local path.");
  }
  return `${LOCAL_FOLDER}/${path}`;
}

/** A `data:` URL for UTF-8 Markdown. Service workers have no object URLs. */
export function markdownDataUrl(markdown: string): string {
  const bytes = new TextEncoder().encode(markdown);
  let binary = "";
  for (let index = 0; index < bytes.length; index += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  }
  return `data:text/markdown;charset=utf-8;base64,${btoa(binary)}`;
}

export interface LocalSaverOptions {
  downloads?: DownloadsApi | null;
  storageArea?: LedgerStorageArea | null;
  now?: () => number;
  completeTimeoutMs?: number;
}

export class LocalSaver {
  private readonly downloads: DownloadsApi | null;
  private readonly storageArea: LedgerStorageArea | null;
  private readonly now: () => number;
  private readonly completeTimeoutMs: number;
  /** Serializes ledger read-modify-write across concurrent saves. */
  private chain: Promise<unknown> = Promise.resolve();

  constructor(options: LocalSaverOptions = {}) {
    this.downloads = options.downloads === undefined ? defaultDownloadsApi() : options.downloads;
    this.storageArea = options.storageArea ?? null;
    this.now = options.now ?? Date.now;
    this.completeTimeoutMs = options.completeTimeoutMs ?? COMPLETE_TIMEOUT_MS;
  }

  /**
   * Save `markdown` at `path` unless this exact content is already saved there.
   * Resolves `"saved"` or `"skipped"`; throws `LocalSaveError` on failure.
   */
  save(path: string, contentHash: string, markdown: string): Promise<"saved" | "skipped"> {
    const run = this.chain.then(() => this.saveNow(path, contentHash, markdown));
    this.chain = run.catch(() => undefined);
    return run;
  }

  private async saveNow(path: string, contentHash: string, markdown: string): Promise<"saved" | "skipped"> {
    const filename = localFilename(path);
    const ledger = await this.readLedger();
    if (ledger[path]?.hash === contentHash) return "skipped";

    const downloads = this.downloads;
    if (!downloads) throw new LocalSaveError("Saving to this computer is unavailable in this browser.");

    let id: number;
    try {
      id = await downloads.download({
        url: markdownDataUrl(markdown),
        filename,
        conflictAction: "uniquify",
        saveAs: false,
      });
    } catch (error) {
      throw new LocalSaveError(error instanceof Error ? error.message : "The download could not start.");
    }
    if (typeof id !== "number") throw new LocalSaveError("The download could not start.");
    await this.waitForComplete(downloads, id);

    ledger[path] = { hash: contentHash, at: this.now() };
    await this.writeLedger(ledger);
    return "saved";
  }

  /** Resolve when the download completes; throw if it is interrupted. */
  private waitForComplete(downloads: DownloadsApi, id: number): Promise<void> {
    return new Promise((resolve, reject) => {
      let settled = false;
      const finish = (error: string | null) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        downloads.onChanged.removeListener(listener);
        if (error === null) resolve();
        else reject(new LocalSaveError(`The download was interrupted (${error}).`));
      };
      const listener = (delta: DownloadDelta) => {
        if (delta.id !== id) return;
        const state = delta.state?.current;
        if (state === "complete") finish(null);
        else if (state === "interrupted") finish(delta.error?.current ?? "unknown");
      };
      // A tiny file can finish before the listener is attached, so check once.
      // A download still running at the timeout has started writing the file;
      // count it as saved rather than saving a second copy on retry.
      const timer = setTimeout(() => finish(null), this.completeTimeoutMs);
      downloads.onChanged.addListener(listener);
      void downloads.search({ id }).then(
        (items) => {
          const item = items.find((entry) => entry.id === id);
          if (item?.state === "complete") finish(null);
          else if (item?.state === "interrupted") finish(item.error ?? "unknown");
        },
        () => undefined,
      );
    });
  }

  private async readLedger(): Promise<Record<string, LedgerEntry>> {
    if (!this.storageArea) return {};
    try {
      const raw = (await this.storageArea.get(LOCAL_LEDGER_STORAGE_KEY))[LOCAL_LEDGER_STORAGE_KEY];
      if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return {};
      const ledger: Record<string, LedgerEntry> = {};
      for (const [path, entry] of Object.entries(raw as Record<string, unknown>)) {
        const value = entry as Partial<LedgerEntry> | null;
        if (value && typeof value.hash === "string" && typeof value.at === "number") {
          ledger[path] = { hash: value.hash, at: value.at };
        }
      }
      return ledger;
    } catch {
      return {};
    }
  }

  private async writeLedger(ledger: Record<string, LedgerEntry>): Promise<void> {
    if (!this.storageArea) return;
    const entries = Object.entries(ledger);
    const kept =
      entries.length > LOCAL_LEDGER_MAX_ENTRIES
        ? entries.sort((a, b) => b[1].at - a[1].at).slice(0, LOCAL_LEDGER_MAX_ENTRIES)
        : entries;
    await this.storageArea.set({ [LOCAL_LEDGER_STORAGE_KEY]: Object.fromEntries(kept) });
  }
}
