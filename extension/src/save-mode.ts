/**
 * Where transcripts are saved: a GitHub repository, this computer's Downloads
 * folder, or both.
 *
 * Stored in `chrome.storage.local` under one key. A missing or corrupt record
 * means `"github"`, which is how the extension behaved before local saving, so
 * existing installs keep uploading exactly as before.
 *
 * `writeTimestamped` lives here so local-only installs, which have no GitHub
 * config, can turn the timestamped copy off too. `null` means "never set": the
 * GitHub config's own value (or true) still applies.
 */

export const SAVE_MODES = ["github", "local", "both"] as const;
export type SaveMode = (typeof SAVE_MODES)[number];

export const SAVE_SETTINGS_STORAGE_KEY = "lectureTranscriptsSaveSettings";

/** Folder inside the browser's Downloads folder. */
export const LOCAL_FOLDER = "Lecture Transcripts";

export interface SaveSettings {
  mode: SaveMode;
  writeTimestamped: boolean | null;
}

export const DEFAULT_SAVE_SETTINGS: Readonly<SaveSettings> = Object.freeze({
  mode: "github",
  writeTimestamped: null,
});

export interface SaveSettingsStorageArea {
  get(keys?: string | string[] | null): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
}

export function isSaveMode(value: unknown): value is SaveMode {
  return typeof value === "string" && (SAVE_MODES as readonly string[]).includes(value);
}

export function usesGitHub(mode: SaveMode): boolean {
  return mode === "github" || mode === "both";
}

export function usesLocal(mode: SaveMode): boolean {
  return mode === "local" || mode === "both";
}

/** Pure: coerce an untrusted stored value into complete settings. */
export function validateSaveSettings(value: unknown): SaveSettings {
  const record =
    typeof value === "object" && value !== null && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  return {
    mode: isSaveMode(record.mode) ? record.mode : DEFAULT_SAVE_SETTINGS.mode,
    writeTimestamped:
      typeof record.writeTimestamped === "boolean" ? record.writeTimestamped : null,
  };
}

/** The timestamped setting that applies: ours, then the GitHub config's, then on. */
export function effectiveWriteTimestamped(
  settings: SaveSettings,
  githubConfig: { writeTimestamped: boolean } | null | undefined,
): boolean {
  return settings.writeTimestamped ?? githubConfig?.writeTimestamped ?? true;
}

function defaultArea(): SaveSettingsStorageArea | null {
  const chromeApi = (
    globalThis as { chrome?: { storage?: { local?: SaveSettingsStorageArea } } }
  ).chrome;
  return chromeApi?.storage?.local ?? null;
}

export async function loadSaveSettings(
  area?: SaveSettingsStorageArea | null,
): Promise<SaveSettings> {
  const target = area === undefined ? defaultArea() : area;
  if (!target) return { ...DEFAULT_SAVE_SETTINGS };
  try {
    const result = await target.get(SAVE_SETTINGS_STORAGE_KEY);
    return validateSaveSettings(result[SAVE_SETTINGS_STORAGE_KEY]);
  } catch {
    return { ...DEFAULT_SAVE_SETTINGS };
  }
}

export async function saveSaveSettings(
  settings: SaveSettings,
  area?: SaveSettingsStorageArea | null,
): Promise<SaveSettings> {
  if (!isSaveMode(settings.mode)) throw new Error("Unknown save mode.");
  const validated = validateSaveSettings(settings);
  const target = area === undefined ? defaultArea() : area;
  if (!target) throw new Error("chrome.storage.local is unavailable");
  await target.set({ [SAVE_SETTINGS_STORAGE_KEY]: validated });
  return validated;
}
