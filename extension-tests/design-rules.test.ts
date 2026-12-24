/**
 * Design-rule regression tests.
 *
 * These lock the critique's accessibility fixes: WCAG AA text contrast on
 * every token pairing, a visible focus ring in both schemes, the auth page's
 * documented 460px column, and device-flow countdowns kept out of live
 * regions. They read the CSS/HTML artifacts directly so a token change cannot
 * silently reintroduce the defect.
 */

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import {
  EXPIRY_MILESTONE_ANNOUNCEMENTS,
  displayTitleFor,
  expiryMilestone,
  formatCapturedAt,
  formatLectureDate,
  identityFromSummary,
} from "../extension/src/status";

const popupCss = readFileSync(
  fileURLToPath(new URL("../extension/popup.css", import.meta.url)),
  "utf8",
);
const tokensCss = readFileSync(
  fileURLToPath(new URL("../extension/ui/tokens.css", import.meta.url)),
  "utf8",
);
const baseCss = readFileSync(
  fileURLToPath(new URL("../extension/ui/base.css", import.meta.url)),
  "utf8",
);
const popupHtml = readFileSync(
  fileURLToPath(new URL("../extension/popup.html", import.meta.url)),
  "utf8",
);
const authHtml = readFileSync(
  fileURLToPath(new URL("../extension/auth.html", import.meta.url)),
  "utf8",
);

function relativeLuminance(hex: string): number {
  let normalized = hex.replace("#", "").toLowerCase();
  if (normalized.length === 3) {
    normalized = normalized
      .split("")
      .map((character) => character + character)
      .join("");
  }
  if (!/^[0-9a-f]{6}$/.test(normalized)) {
    throw new Error(`not a six-digit hex color: ${hex}`);
  }
  const channels = [0, 2, 4]
    .map((index) => parseInt(normalized.slice(index, index + 2), 16) / 255)
    .map((value) =>
      value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4,
    );
  return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
}

function contrastRatio(foreground: string, background: string): number {
  const values = [relativeLuminance(foreground), relativeLuminance(background)].sort(
    (a, b) => b - a,
  );
  return (values[0] + 0.05) / (values[1] + 0.05);
}

/** Extract the `--token: #hex` pairs declared inside one CSS block. */
function tokensIn(block: string): Record<string, string> {
  const tokens: Record<string, string> = {};
  for (const match of block.matchAll(/--([a-z-]+):\s*(#[0-9a-fA-F]{3,8})\s*;/g)) {
    tokens[match[1]] = match[2];
  }
  return tokens;
}

/** The light and dark color sets in ui/tokens.css. */
function schemeTokens(): { light: Record<string, string>; dark: Record<string, string> } {
  const root = tokensCss.match(/:root\s*\{([\s\S]*?)\n\}/);
  const dark = tokensCss.match(
    /@media \(prefers-color-scheme: dark\)\s*\{\s*:root\s*\{([\s\S]*?)\n\s*\}/,
  );
  if (!root || !dark) throw new Error("ui/tokens.css token blocks not found");
  return { light: tokensIn(root[1]), dark: tokensIn(dark[1]) };
}

describe("WCAG contrast on design tokens", () => {
  const { light, dark } = schemeTokens();

  it("parses a full light and dark token set", () => {
    expect(Object.keys(light).length).toBeGreaterThan(10);
    expect(Object.keys(dark).length).toBeGreaterThan(10);
  });

  for (const [name, tokens] of [
    ["light", light],
    ["dark", dark],
  ] as const) {
    // Every surface text can sit on: page, panel, selected row, keycap or chip.
    for (const surface of ["bg", "raised", "selected", "key"]) {
      it(`${name} scheme text meets AA (4.5:1) on ${surface}`, () => {
        for (const ink of ["fg", "muted"]) {
          expect(
            contrastRatio(tokens[ink], tokens[surface]),
            `${name} ${ink} (${tokens[ink]}) on ${surface} (${tokens[surface]})`,
          ).toBeGreaterThanOrEqual(4.5);
        }
      });
    }

    it(`${name} scheme status and link text meets AA on page, panel and selected row`, () => {
      for (const ink of ["success", "warning", "danger", "tint"]) {
        for (const surface of ["bg", "raised", "selected"]) {
          expect(
            contrastRatio(tokens[ink], tokens[surface]),
            `${name} ${ink} (${tokens[ink]}) on ${surface} (${tokens[surface]})`,
          ).toBeGreaterThanOrEqual(4.5);
        }
      }
    });

    it(`${name} scheme filled controls meet AA`, () => {
      expect(contrastRatio(tokens["primary-fg"], tokens["primary-bg"])).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(tokens["tint-fg"], tokens["tint"])).toBeGreaterThanOrEqual(4.5);
    });

    it(`${name} scheme field borders and focus ring are visible (3:1)`, () => {
      for (const line of ["field-line", "tint"]) {
        for (const surface of ["bg", "raised"]) {
          expect(
            contrastRatio(tokens[line], tokens[surface]),
            `${name} ${line} on ${surface}`,
          ).toBeGreaterThanOrEqual(3);
        }
      }
    });
  }

  it("keeps the dark primary distinct from the light one", () => {
    // The light and dark fills are a paired set; collapsing them to one value
    // is how the dark-mode AA failure was introduced in the first place.
    expect(light["primary-bg"]).not.toBe(dark["primary-bg"]);
  });
});

describe("popup and auth page structure", () => {
  it("scopes the fixed 390px canvas to the popup shell only", () => {
    expect(popupCss).toMatch(/\.popup-shell\s*\{[^}]*width:\s*390px/);
    expect(popupHtml).toContain('<body class="popup-shell">');
    // The auth page must not inherit the popup width; its 460px column wins.
    expect(authHtml).not.toContain("popup-shell");
    expect(authHtml).toMatch(/\.auth-page\s*\{[^}]*max-width:\s*460px/);
  });

  it("keeps the per-second countdown out of live regions", () => {
    // The ticking nodes carry aria-live="off"; milestones go to a separate
    // visually-hidden polite announcer.
    expect(popupHtml).toMatch(
      /id="authorization-expiry"[^>]*aria-live="off"/,
    );
    expect(authHtml).toMatch(/id="auth-expiry"[^>]*aria-live="off"/);
    expect(popupHtml).toMatch(
      /id="authorization-announce"[^>]*aria-live="polite"/,
    );
    expect(authHtml).toMatch(/id="auth-announce"[^>]*aria-live="polite"/);
    expect(baseCss).toContain(".visually-hidden");
  });
});

describe("expiry milestone announcements", () => {
  it("classifies ready, under-a-minute, and expired", () => {
    const now = Date.parse("2026-09-23T12:00:00Z");
    expect(expiryMilestone(null, now)).toBe("ready");
    expect(expiryMilestone("not a date", now)).toBe("ready");
    expect(expiryMilestone("2026-09-23T12:05:00Z", now)).toBe("ready");
    expect(expiryMilestone("2026-09-23T12:00:30Z", now)).toBe("under-a-minute");
    expect(expiryMilestone("2026-09-23T12:00:00Z", now)).toBe("expired");
    expect(expiryMilestone("2026-09-23T11:59:00Z", now)).toBe("expired");
  });

  it("has one announcement per milestone", () => {
    expect(Object.keys(EXPIRY_MILESTONE_ANNOUNCEMENTS).sort()).toEqual([
      "expired",
      "ready",
      "under-a-minute",
    ]);
    for (const text of Object.values(EXPIRY_MILESTONE_ANNOUNCEMENTS)) {
      expect(text.length).toBeGreaterThan(0);
    }
  });

  it("renders overflow capture times as compact UTC, never a raw ISO stamp", () => {
    expect(formatCapturedAt("2026-09-21T18:02:00Z")).toBe("2026-09-21 18:02");
    // A malformed stamp stays visible instead of being hidden by a guess.
    expect(formatCapturedAt("not-a-stamp")).toBe("not-a-stamp");
  });
});

describe("student-facing row naming", () => {
  it("shows the lecture topic when the capture has one", () => {
    expect(displayTitleFor("lecture", 3, "Intro, Smith")).toBe("Intro, Smith");
    expect(displayTitleFor("discussion", 2, "Smith")).toBe("Smith");
  });

  it("synthesizes the resolved identity when the title was a lag form", () => {
    expect(displayTitleFor("lecture", 6, null)).toBe("Lecture 6");
    expect(displayTitleFor("discussion", 2, "")).toBe("Discussion 2");
    expect(displayTitleFor("lecture", 6, "   ")).toBe("Lecture 6");
  });

  it("formats lecture dates for a student rather than as ISO", () => {
    expect(formatLectureDate("2026-09-08")).toBe("Sep 8, 2026");
    expect(formatLectureDate("2026-01-31")).toBe("Jan 31, 2026");
    expect(formatLectureDate(null)).toBe("");
    expect(formatLectureDate("not-a-date")).toBe("not-a-date");
  });

  it("reads the kind and number back out of a queue row", () => {
    const base = {
      jobId: 1,
      contentHash: "a".repeat(64),
      status: "queued",
      attemptCount: 0,
      nextAttemptAt: null,
      updatedAt: null,
      lastErrorCategory: null,
      lastErrorHttpStatus: null,
      remoteContentHash: null,
      remoteFileKind: null,
      lectureDate: "2026-09-08",
      displayTitle: "Intro, Smith",
    } as const;
    expect(
      identityFromSummary({
        ...base,
        lectureKey: "eecs484/2026-fall/003",
        targetPath: "eecs484/003.md",
      }),
    ).toEqual({ kind: "lecture", lectureNumber: 3 });
    expect(
      identityFromSummary({
        ...base,
        lectureKey: "eecs484/2026-fall/002",
        targetPath: "eecs484/discussions/002.md",
      }),
    ).toEqual({ kind: "discussion", lectureNumber: 2 });
  });

  it("never prints a lectureKey as the row headline", () => {
    // The topic wins; the synthesized fallback names the identity in words.
    for (const headline of [
      displayTitleFor("lecture", 3, "Intro, Smith"),
      displayTitleFor("lecture", 3, null),
    ]) {
      expect(headline).not.toMatch(/[a-z]\w*\/\d{4}-/);
    }
  });
});
