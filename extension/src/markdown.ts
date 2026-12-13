/**
 * Markdown renderer and remote hash parser for write-once GitHub publishing.
 *
 * Ports `uploader/internal/markdown/render.go` and `ParseTranscriptHash` from
 * `uploader/internal/github/contents.go` verbatim so published files remain
 * byte-for-byte identical to the original Go uploader.
 */

import { sanitizeSourceUrlForPublish, type TranscriptJob } from "./transcript-job";

export const NO_TIMESTAMPED_SOURCE = "_No timestamped source; see Transcript._";

const TIMESTAMP_ENTRY_RE = /^\s*\[\d{1,2}:\d{2}(?::\d{2})?\]/;
const HASH_VALUE_RE = /^[0-9a-f]{64}$/;

/** Escape a string as a single-line single-quoted YAML scalar. */
export function yamlScalar(value: string): string {
  const escaped = value
    .replace(/\r\n/g, " ")
    .replace(/[\r\n]/g, " ")
    .replace(/'/g, "''");
  return `'${escaped}'`;
}

function sectionBody(value: string): string {
  return `${value.replace(/[\r\n]+$/, "")}\n`;
}

/**
 * Join caption continuation lines onto their timestamp entry so every
 * timestamped entry occupies exactly one line.
 */
export function oneLinePerTimestamp(value: string): string {
  const normalized = value.replace(/\r\n/g, "\n");
  const lines = normalized.split("\n");
  const entries: string[] = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed === "") continue;
    if (TIMESTAMP_ENTRY_RE.test(line) || entries.length === 0) {
      entries.push(trimmed);
      continue;
    }
    entries[entries.length - 1] = `${entries[entries.length - 1]} ${trimmed}`;
  }
  return entries.join("\n");
}

/** Authoritative publish-time source URL filter (omits unsafe or sensitive URLs). */
export function publishSourceUrl(raw: string): string | null {
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    // Reject query or fragment at publish time (canonical URLs already strip them).
    if (parsed.search !== "" || parsed.hash !== "") return null;
    return sanitizeSourceUrlForPublish(raw);
  } catch {
    return null;
  }
}

function renderMetadata(job: TranscriptJob): string {
  const lines: string[] = [
    "",
    "---",
    `course: ${yamlScalar(job.courseName)}`,
    `term: ${yamlScalar(job.term)}`,
    `lecture: ${job.lectureNumber}`,
    `date: ${yamlScalar(job.lectureDate)}`,
  ];
  const source = publishSourceUrl(job.sourceUrl);
  if (source !== null) {
    lines.push(`source_url: ${yamlScalar(source)}`);
  }
  lines.push(
    `captured_at: ${yamlScalar(job.capturedAt)}`,
    `transcript_sha256: ${yamlScalar(job.contentHash)}`,
    "---",
    "",
  );
  return lines.join("\n");
}

/**
 * Render the plain transcript Markdown document. The metadata block sits at the
 * bottom so the transcript reads first and remains self-contained.
 */
export function renderPlainMarkdown(job: TranscriptJob): string {
  return `## Transcript\n\n${sectionBody(job.transcript)}${renderMetadata(job)}`;
}

/**
 * Render the timestamped transcript Markdown document with exactly one line per
 * timestamp entry, followed by the same bottom metadata block.
 */
export function renderTimestampedMarkdown(job: TranscriptJob): string {
  const body =
    job.timestampedTranscript.trim() === ""
      ? `${NO_TIMESTAMPED_SOURCE}\n`
      : sectionBody(oneLinePerTimestamp(job.timestampedTranscript));
  return `## Timestamped transcript\n\n${body}${renderMetadata(job)}`;
}

function parseHashLine(line: string): string | null {
  const trimmed = line.trim();
  if (!trimmed.startsWith("transcript_sha256:")) return null;
  const rawValue = trimmed.slice("transcript_sha256:".length).trim();
  const unquoted = rawValue.replace(/^['"]+|['"]+$/g, "");
  return HASH_VALUE_RE.test(unquoted) ? unquoted : null;
}

function parseHashBlock(lines: readonly string[]): string | null {
  let found: string | null = null;
  for (const line of lines) {
    const value = parseHashLine(line);
    if (value === null) continue;
    if (found !== null) return null; // Duplicate transcript_sha256 is malformed.
    found = value;
  }
  return found;
}

/**
 * Extract the single `transcript_sha256` scalar from a remote Markdown file.
 * Supports both the current bottom metadata block and the legacy top block.
 * Returns null for missing, duplicated, or malformed blocks.
 */
export function parseTranscriptHash(content: string): string | null {
  if (content.length === 0) return null;
  const normalized = content.replace(/\r\n/g, "\n");
  const lines = normalized.split("\n");

  if (lines[0].replace(/[ \t]+$/, "") === "---") {
    for (let i = 1; i < lines.length; i += 1) {
      if (lines[i].replace(/[ \t]+$/, "") === "---") {
        return parseHashBlock(lines.slice(1, i));
      }
    }
    return null;
  }

  let end = lines.length;
  while (end > 0 && lines[end - 1].trim() === "") {
    end -= 1;
  }
  if (end === 0 || lines[end - 1].replace(/[ \t]+$/, "") !== "---") {
    return null;
  }
  let start = -1;
  for (let i = end - 2; i >= 0; i -= 1) {
    if (lines[i].replace(/[ \t]+$/, "") === "---") {
      start = i;
      break;
    }
  }
  if (start < 0) return null;
  return parseHashBlock(lines.slice(start + 1, end - 1));
}
