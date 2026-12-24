/**
 * Options page: edit the GitHub destination, persisted course allowlist, and
 * behavior settings.
 *
 * Every save is validated with the same rules the runtime applies, so an
 * invalid configuration can never reach `chrome.storage.local`.
 */

import type { BackgroundResponse, ExtensionMessage } from "./background";
import type { CourseConfig } from "./course-config";
import {
  loadCourseMappings,
  saveCourseMappings,
  validateCourseMappings,
  type CourseMappingIssue,
} from "./course-storage";
import {
  DEFAULT_GITHUB_APP_CLIENT_ID,
  EXPECTED_BRANCH,
  loadGitHubConfig,
  parseRepositoryInput,
  saveGitHubConfig,
  validateClientId,
} from "./github-config";
import {
  isSaveMode,
  loadSaveSettings,
  saveSaveSettings,
  effectiveWriteTimestamped,
  type SaveMode,
} from "./save-mode";
import { loadSettings, saveSettings } from "./settings-storage";

function element<T extends HTMLElement>(id: string): T {
  const value = document.getElementById(id);
  if (!value) throw new Error(`missing options element: ${id}`);
  return value as T;
}

const githubRepoInput = element<HTMLInputElement>("github-repo-input");
const writeTimestampedToggle = element<HTMLInputElement>("write-timestamped-toggle");
const githubClientIdInput = element<HTMLInputElement>("github-client-id-input");
const saveGitHubButton = element<HTMLButtonElement>("save-github-config");
const githubStatus = element<HTMLParagraphElement>("github-status");
const githubSection = element<HTMLElement>("github-section");
const saveStatus = element<HTMLParagraphElement>("save-status");
const saveModeRadios = (["github", "local", "both"] as const).map((mode) =>
  element<HTMLInputElement>(`save-mode-${mode}`),
);

const statusLine = element<HTMLParagraphElement>("options-status");
const errorList = element<HTMLUListElement>("options-errors");
const courseList = element<HTMLElement>("course-list");
const emptyState = element<HTMLParagraphElement>("course-list-empty");
const addButton = element<HTMLButtonElement>("add-course");
const saveButton = element<HTMLButtonElement>("save-courses");
const reloadButton = element<HTMLButtonElement>("reload-courses");
const autoCaptureToggle = element<HTMLInputElement>("auto-capture-toggle");
const notificationsToggle = element<HTMLInputElement>("notifications-toggle");
const settingsStatus = element<HTMLParagraphElement>("settings-status");

const SEASONS = ["winter", "spring", "summer", "fall"] as const;
const SUCCESS_MESSAGE_MS = 3000;

let dirty = false;
let busy = false;
let statusTimer: number | null = null;
let githubStatusTimer: number | null = null;

function runtimeSendMessage(message: ExtensionMessage): Promise<BackgroundResponse | null> {
  const sendMessage = (
    globalThis as {
      chrome?: {
        runtime?: {
          sendMessage?: (
            msg: ExtensionMessage,
            cb: (response: BackgroundResponse) => void,
          ) => void;
        };
      };
    }
  ).chrome?.runtime?.sendMessage;
  if (!sendMessage) return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      sendMessage(message, (response) => resolve(response ?? null));
    } catch {
      resolve(null);
    }
  });
}

function setGitHubStatus(message: string, success = false): void {
  if (githubStatusTimer !== null) {
    window.clearTimeout(githubStatusTimer);
    githubStatusTimer = null;
  }
  githubStatus.textContent = message;
  githubStatus.classList.toggle("notice-success", success);
  githubStatus.classList.toggle("notice-error", !success && message !== "");
  if (success) {
    githubStatusTimer = window.setTimeout(() => {
      githubStatusTimer = null;
      githubStatus.textContent = "";
      githubStatus.classList.remove("notice-success");
    }, SUCCESS_MESSAGE_MS);
  }
}

let saveStatusTimer: number | null = null;

function setSaveStatus(message: string, success = false): void {
  if (saveStatusTimer !== null) {
    window.clearTimeout(saveStatusTimer);
    saveStatusTimer = null;
  }
  saveStatus.textContent = message;
  saveStatus.classList.toggle("notice-success", success);
  saveStatus.classList.toggle("notice-error", !success && message !== "");
  if (success) {
    saveStatusTimer = window.setTimeout(() => {
      saveStatusTimer = null;
      saveStatus.textContent = "";
      saveStatus.classList.remove("notice-success");
    }, SUCCESS_MESSAGE_MS);
  }
}

function selectedSaveMode(): SaveMode {
  const value = saveModeRadios.find((radio) => radio.checked)?.value;
  return isSaveMode(value) ? value : "github";
}

function renderSaveMode(mode: SaveMode): void {
  for (const radio of saveModeRadios) radio.checked = radio.value === mode;
  // Local-only needs no repository; keep the GitHub section out of the way.
  githubSection.classList.toggle("hidden", mode === "local");
}

async function loadSaveMode(): Promise<void> {
  const [settings, cfg] = await Promise.all([loadSaveSettings(), loadGitHubConfig()]);
  renderSaveMode(settings.mode);
  writeTimestampedToggle.checked = effectiveWriteTimestamped(settings, cfg);
}

const SAVE_MODE_MESSAGES: Record<SaveMode, string> = {
  github: "Saved ✓ Transcripts upload to GitHub.",
  local: "Saved ✓ Transcripts save to Downloads/Lecture Transcripts.",
  both: "Saved ✓ Transcripts upload to GitHub and save to Downloads/Lecture Transcripts.",
};

/** Persist the mode and timestamped choice through the service worker. */
async function persistSaveMode(): Promise<void> {
  const mode = selectedSaveMode();
  const writeTimestamped = writeTimestampedToggle.checked;
  renderSaveMode(mode);
  for (const radio of saveModeRadios) radio.disabled = true;
  writeTimestampedToggle.disabled = true;
  try {
    const viaWorker = await runtimeSendMessage({ type: "popup_set_save_mode", mode, writeTimestamped });
    if (viaWorker === null) {
      await saveSaveSettings({ mode, writeTimestamped });
    } else if (!viaWorker.ok) {
      setSaveStatus(`Not saved: ${viaWorker.message ?? "Unable to save."}`);
      return;
    }
    setSaveStatus(SAVE_MODE_MESSAGES[mode], true);
  } catch (error) {
    setSaveStatus(error instanceof Error ? `Not saved: ${error.message}` : "Not saved.");
  } finally {
    for (const radio of saveModeRadios) radio.disabled = false;
    writeTimestampedToggle.disabled = false;
  }
}

async function loadGitHubDestination(): Promise<void> {
  const cfg = await loadGitHubConfig();
  if (!cfg) {
    githubRepoInput.value = "";
    githubClientIdInput.value = "";
    return;
  }
  githubRepoInput.value = `${cfg.owner}/${cfg.repo}`;
  githubClientIdInput.value =
    cfg.githubAppClientId === DEFAULT_GITHUB_APP_CLIENT_ID ? "" : cfg.githubAppClientId;
}

async function saveGitHubDestination(): Promise<void> {
  const rawRepo = githubRepoInput.value.trim();
  const rawClientId = githubClientIdInput.value.trim();
  const writeTimestamped = writeTimestampedToggle.checked;

  saveGitHubButton.disabled = true;
  githubRepoInput.disabled = true;
  writeTimestampedToggle.disabled = true;
  githubClientIdInput.disabled = true;
  try {
    const { owner, repo } = parseRepositoryInput(rawRepo);
    const clientId = validateClientId(rawClientId || DEFAULT_GITHUB_APP_CLIENT_ID);

    const viaWorker = await runtimeSendMessage({
      type: "popup_save_destination",
      repository: `${owner}/${repo}`,
      githubAppClientId: clientId,
      writeTimestamped,
      connect: false,
    });
    if (viaWorker !== null) {
      if (!viaWorker.ok) {
        setGitHubStatus(`Not saved: ${viaWorker.message ?? "Unable to save repository."}`);
        return;
      }
      setGitHubStatus(`Saved ✓ (${owner}/${repo})`, true);
      return;
    }

    const existing = await loadGitHubConfig();
    const sameRepo =
      existing !== null &&
      existing.owner.toLowerCase() === owner.toLowerCase() &&
      existing.repo.toLowerCase() === repo.toLowerCase() &&
      existing.githubAppClientId === clientId;

    await saveGitHubConfig({
      schemaVersion: 1,
      githubAppClientId: clientId,
      owner,
      repo,
      repositoryId: sameRepo ? existing.repositoryId : null,
      branch: EXPECTED_BRANCH,
      writeTimestamped,
    });
    setGitHubStatus(`Saved ✓ (${owner}/${repo})`, true);
  } catch (error) {
    setGitHubStatus(
      error instanceof Error
        ? `Not saved: ${error.message}`
        : "Not saved: repository configuration is invalid.",
    );
  } finally {
    saveGitHubButton.disabled = false;
    githubRepoInput.disabled = false;
    writeTimestampedToggle.disabled = false;
    githubClientIdInput.disabled = false;
  }
}

function termOptions(existing: readonly string[] = []): string[] {
  const currentYear = new Date().getFullYear();
  const options: string[] = [];
  for (let year = currentYear; year <= currentYear + 1; year += 1) {
    for (const season of SEASONS) {
      options.push(`${year}-${season}`);
    }
  }
  for (const term of existing) {
    if (!options.includes(term)) options.push(term);
  }
  return options.sort();
}

const COURSE_TEMPLATE = `
  <legend>Course</legend>
  <div class="field-grid">
    <label class="field">Page course text
      <input class="input" data-field="pageCourseText" type="text" autocomplete="off" spellcheck="false" placeholder="EECS 484" />
    </label>
    <label class="field">Course name
      <input class="input" data-field="courseName" type="text" autocomplete="off" spellcheck="false" placeholder="EECS 484" />
    </label>
    <label class="field">Course slug
      <input class="input" data-field="courseSlug" type="text" autocomplete="off" spellcheck="false" placeholder="eecs484" />
    </label>
    <label class="field">Preferred discussion section (optional)
      <input class="input" data-field="preferredDiscussionSection" type="text" inputmode="numeric" autocomplete="off" spellcheck="false" placeholder="012" />
    </label>
  </div>
  <div class="field field-terms">
    <span class="field-label">Supported terms</span>
    <div class="term-row">
      <select class="input" data-term-select aria-label="Choose a supported term"></select>
      <button class="button secondary add-term" type="button">Add term</button>
    </div>
    <ul class="term-chips" data-term-chips aria-label="Selected terms"></ul>
  </div>
  <button class="button danger remove-course" type="button">Remove course</button>
`;

function termChips(card: ParentNode): HTMLUListElement | null {
  return card.querySelector<HTMLUListElement>("[data-term-chips]");
}

function selectedTerms(card: ParentNode): string[] {
  const chips = termChips(card);
  if (!chips) return [];
  return Array.from(chips.querySelectorAll<HTMLLIElement>("[data-term]"))
    .map((chip) => chip.dataset.term ?? "")
    .filter(Boolean);
}

function renderTerms(card: ParentNode, terms: readonly string[]): void {
  const chips = termChips(card);
  if (!chips) return;
  chips.replaceChildren();
  for (const term of terms) {
    const chip = document.createElement("li");
    chip.className = "term-chip";
    chip.dataset.term = term;
    chip.append(document.createTextNode(term));

    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "chip-remove";
    remove.setAttribute("aria-label", `Remove term ${term}`);
    remove.textContent = "×";
    remove.addEventListener("click", () => {
      chip.remove();
      markDirty();
    });
    chip.append(remove);
    chips.append(chip);
  }
}

function addTerm(card: ParentNode): void {
  const select = card.querySelector<HTMLSelectElement>("[data-term-select]");
  const term = select?.value ?? "";
  if (!term || selectedTerms(card).includes(term)) return;
  renderTerms(card, [...selectedTerms(card), term].sort());
  if (select) select.value = "";
  markDirty();
}

function createCourseCard(course?: CourseConfig): HTMLFieldSetElement {
  const card = document.createElement("fieldset");
  card.className = "course group";
  card.dataset.course = "";
  card.innerHTML = COURSE_TEMPLATE;

  const select = card.querySelector<HTMLSelectElement>("[data-term-select]");
  if (select) {
    const placeholder = document.createElement("option");
    placeholder.value = "";
    placeholder.textContent = "Select a term…";
    placeholder.selected = true;
    select.replaceChildren(
      placeholder,
      ...termOptions(course?.supportedTerms).map((term) => {
        const option = document.createElement("option");
        option.value = term;
        option.textContent = term;
        return option;
      }),
    );
  }
  renderTerms(card, course?.supportedTerms ?? []);

  if (course) {
    setFieldValue(card, "pageCourseText", course.pageCourseText);
    setFieldValue(card, "courseName", course.courseName);
    setFieldValue(card, "courseSlug", course.courseSlug);
    setFieldValue(
      card,
      "preferredDiscussionSection",
      course.preferredDiscussionSection ?? "",
    );
  }

  card.querySelector(".add-term")?.addEventListener("click", () => {
    addTerm(card);
  });
  card.querySelector(".remove-course")?.addEventListener("click", () => {
    card.remove();
    refreshEmptyState();
    markDirty();
  });
  for (const input of card.querySelectorAll<HTMLInputElement>("input[data-field]")) {
    input.addEventListener("input", () => markDirty());
  }
  return card;
}

function fieldInput(
  card: ParentNode,
  field: string,
): HTMLInputElement | null {
  return card.querySelector<HTMLInputElement>(`[data-field="${field}"]`);
}

function setFieldValue(card: ParentNode, field: string, value: string): void {
  const input = fieldInput(card, field);
  if (input) input.value = value;
}

function renderCourses(courses: readonly CourseConfig[]): void {
  courseList.replaceChildren(...courses.map((course) => createCourseCard(course)));
  refreshEmptyState();
}

function refreshEmptyState(): void {
  emptyState.classList.toggle(
    "hidden",
    courseList.querySelector("fieldset[data-course]") !== null,
  );
}

function readCourses(): unknown[] {
  return Array.from(
    courseList.querySelectorAll<HTMLFieldSetElement>("fieldset[data-course]"),
  ).map((card) => ({
    pageCourseText: fieldInput(card, "pageCourseText")?.value ?? "",
    courseName: fieldInput(card, "courseName")?.value ?? "",
    courseSlug: fieldInput(card, "courseSlug")?.value ?? "",
    supportedTerms: selectedTerms(card),
    preferredDiscussionSection:
      (fieldInput(card, "preferredDiscussionSection")?.value ?? "").trim() || null,
  }));
}

type StatusVariant = "info" | "success" | "warn" | "error";

function setStatus(message: string, variant: StatusVariant = "info"): void {
  if (statusTimer !== null) {
    window.clearTimeout(statusTimer);
    statusTimer = null;
  }
  statusLine.textContent = message;
  statusLine.classList.remove(
    "notice-info",
    "notice-success",
    "notice-warn",
    "notice-error",
  );
  statusLine.classList.add(`notice-${variant}`);
  if (variant === "success") {
    statusTimer = window.setTimeout(() => {
      statusTimer = null;
      statusLine.textContent = "";
      statusLine.classList.remove("notice-success");
    }, SUCCESS_MESSAGE_MS);
  }
}

function refreshSaveState(): void {
  saveButton.disabled = busy || !dirty;
}

function markDirty(): void {
  dirty = true;
  refreshSaveState();
  setStatus("Unsaved changes. Select Save to persist them.", "warn");
}

function setBusy(value: boolean): void {
  busy = value;
  addButton.disabled = value;
  reloadButton.disabled = value;
  for (const control of courseList.querySelectorAll<
    HTMLButtonElement | HTMLInputElement | HTMLSelectElement
  >("button, input, select")) {
    control.disabled = value;
  }
  refreshSaveState();
}

function invalidControl(
  card: ParentNode,
  field: string,
): HTMLElement | null {
  if (field === "supportedTerms") {
    return card.querySelector<HTMLElement>("[data-term-select]");
  }
  return fieldInput(card, field);
}

function renderIssues(issues: readonly CourseMappingIssue[]): void {
  errorList.replaceChildren();
  errorList.classList.toggle("hidden", issues.length === 0);

  for (const card of courseList.querySelectorAll<HTMLFieldSetElement>(
    "fieldset[data-course]",
  )) {
    for (const control of card.querySelectorAll<HTMLElement>(
      "[data-field], [data-term-select]",
    )) {
      control.removeAttribute("aria-invalid");
    }
  }

  for (const issue of issues) {
    const item = document.createElement("li");
    item.textContent = issue.message;
    errorList.append(item);

    if (issue.index !== null && issue.field !== null) {
      const card = courseList.querySelectorAll<HTMLFieldSetElement>(
        "fieldset[data-course]",
      )[issue.index];
      const control = card ? invalidControl(card, issue.field) : null;
      control?.setAttribute("aria-invalid", "true");
    }
  }
}

async function save(): Promise<void> {
  setBusy(true);
  try {
    const validation = validateCourseMappings(readCourses());
    if (!validation.ok) {
      renderIssues(validation.issues);
      setStatus("Not saved: fix the listed problems first.", "error");
      return;
    }

    const saved = await saveCourseMappings(validation.mappings);
    renderIssues([]);
    dirty = false;
    setStatus(
      saved.length === 1 ? "Saved ✓ (1 course)" : `Saved ✓ (${saved.length} courses)`,
      "success",
    );
  } catch (error) {
    renderIssues([]);
    setStatus(
      error instanceof Error
        ? `Not saved: ${error.message}`
        : "Not saved: storage is unavailable.",
      "error",
    );
  } finally {
    setBusy(false);
    refreshSaveState();
  }
}

async function reload(): Promise<void> {
  setBusy(true);
  try {
    const courses = await loadCourseMappings();
    renderCourses(courses);
    renderIssues([]);
    dirty = false;
    setStatus(
      courses.length === 1
        ? "Loaded 1 course mapping."
        : `Loaded ${courses.length} course mappings.`,
    );
  } finally {
    setBusy(false);
    refreshSaveState();
  }
}

function readSettings(): { autoCapture: boolean; notificationsEnabled: boolean } {
  return {
    autoCapture: autoCaptureToggle.checked,
    notificationsEnabled: notificationsToggle.checked,
  };
}

function applySettings(settings: {
  autoCapture: boolean;
  notificationsEnabled: boolean;
}): void {
  autoCaptureToggle.checked = settings.autoCapture;
  notificationsToggle.checked = settings.notificationsEnabled;
}

let settingsStatusTimer: number | null = null;

function setSettingsStatus(message: string, success = false): void {
  if (settingsStatusTimer !== null) {
    window.clearTimeout(settingsStatusTimer);
    settingsStatusTimer = null;
  }
  settingsStatus.textContent = message;
  settingsStatus.classList.toggle("notice-success", success);
  settingsStatus.classList.toggle("notice-error", !success && message !== "");
  if (success) {
    settingsStatusTimer = window.setTimeout(() => {
      settingsStatusTimer = null;
      settingsStatus.textContent = "";
      settingsStatus.classList.remove("notice-success");
    }, SUCCESS_MESSAGE_MS);
  }
}

async function loadSettingsToggles(): Promise<void> {
  applySettings(await loadSettings());
}

async function saveSettingsToggles(): Promise<void> {
  const desired = readSettings();
  autoCaptureToggle.disabled = true;
  notificationsToggle.disabled = true;
  try {
    await saveSettings(desired);
    setSettingsStatus("Saved ✓", true);
  } catch (error) {
    setSettingsStatus(
      error instanceof Error
        ? `Not saved: ${error.message}`
        : "Not saved: storage is unavailable.",
    );
    await loadSettingsToggles();
  } finally {
    autoCaptureToggle.disabled = false;
    notificationsToggle.disabled = false;
  }
}

saveGitHubButton.addEventListener("click", () => void saveGitHubDestination());
for (const radio of saveModeRadios) {
  radio.addEventListener("change", () => void persistSaveMode());
}
writeTimestampedToggle.addEventListener("change", () => void persistSaveMode());
addButton.addEventListener("click", () => {
  courseList.append(createCourseCard());
  refreshEmptyState();
  markDirty();
});
saveButton.addEventListener("click", () => void save());
reloadButton.addEventListener("click", () => void reload());
autoCaptureToggle.addEventListener("change", () => void saveSettingsToggles());
notificationsToggle.addEventListener("change", () => void saveSettingsToggles());

void loadGitHubDestination();
void loadSaveMode();
void reload();
void loadSettingsToggles();
