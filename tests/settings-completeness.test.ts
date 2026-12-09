import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { shouldFilterSearchItem } from "../src/core/filters.js";
import { getActiveRemoteCategories } from "../src/core/sponsorblock.js";
import {
  BLOCK_FOLLOW_BUTTON_TYPES,
  DYNAMIC_TYPES,
  HOME_RECOMMEND_TYPES,
  LIVE_POPUP_TYPES,
  SEARCH_PURIFY_TYPES,
  SEARCH_RESULT_TYPES,
  SPACE_MODULE_TYPES,
  SPONSOR_CATEGORIES,
  VIDEO_POPUP_TYPES,
} from "../src/shared/constants.js";
import { DEFAULT_SETTINGS, normalizeSettings } from "../src/shared/settings.js";

const ROOT = path.resolve(import.meta.dirname, "..");

function readAllTsFiles(dir: string): string {
  const chunks: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      chunks.push(readAllTsFiles(full));
    } else if (entry.isFile() && entry.name.endsWith(".ts")) {
      chunks.push(fs.readFileSync(full, "utf8"));
    }
  }
  return chunks.join("\n");
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function hasWordMatch(haystack: string, token: string): boolean {
  return new RegExp(`\\b${escapeRegExp(token)}\\b`).test(haystack);
}

describe("Settings & Option Matrix Completeness Audit", () => {
  const runtimeCode = [
    readAllTsFiles(path.join(ROOT, "src/core")),
    readAllTsFiles(path.join(ROOT, "src/injected")),
    readAllTsFiles(path.join(ROOT, "src/background")),
  ].join("\n");

  const optionsCode = fs.readFileSync(path.join(ROOT, "src/ui/options.ts"), "utf8");
  const popupCode = fs.readFileSync(path.join(ROOT, "src/ui/popup.ts"), "utf8");
  const uiCode = `${optionsCode}\n${popupCode}`;

  it("ensures every key in DEFAULT_SETTINGS is wired in options.ts/popup.ts and runtime logic", () => {
    const allKeys = Object.keys(DEFAULT_SETTINGS) as Array<keyof typeof DEFAULT_SETTINGS>;
    expect(allKeys.length).toBeGreaterThanOrEqual(180);

    const missingInUi = allKeys.filter((k) => !hasWordMatch(uiCode, k));
    expect(missingInUi).toEqual([]);

    const missingInOptions = allKeys.filter((k) => !hasWordMatch(optionsCode, k));
    expect(missingInOptions).toEqual([]);

    // hidden_unlocked is the UI-only secret section unlock flag; all other keys (including debug) appear in runtime
    const runtimeKeys = allKeys.filter((k) => k !== "hidden_unlocked");
    const missingInRuntime = runtimeKeys.filter((k) => !hasWordMatch(runtimeCode, k));
    expect(missingInRuntime).toEqual([]);

    // Meta keys explicitly verified
    expect(hasWordMatch(uiCode, "hidden_unlocked")).toBe(true);
    expect(hasWordMatch(runtimeCode, "debug")).toBe(true);
  });

  it("ensures every option value across all UI multi-select constant arrays is wired in runtime logic", () => {
    const literalRuntimeArrays = [
      { name: "HOME_RECOMMEND_TYPES", items: HOME_RECOMMEND_TYPES },
      { name: "DYNAMIC_TYPES", items: DYNAMIC_TYPES },
      { name: "LIVE_POPUP_TYPES", items: LIVE_POPUP_TYPES },
      { name: "VIDEO_POPUP_TYPES", items: VIDEO_POPUP_TYPES },
      { name: "SPACE_MODULE_TYPES", items: SPACE_MODULE_TYPES },
      { name: "SEARCH_PURIFY_TYPES", items: SEARCH_PURIFY_TYPES },
      { name: "BLOCK_FOLLOW_BUTTON_TYPES", items: BLOCK_FOLLOW_BUTTON_TYPES },
    ] as const;

    for (const group of literalRuntimeArrays) {
      expect(optionsCode).toContain(group.name);
      const missing = group.items
        .map((it) => it.value)
        .filter((val) => !hasWordMatch(runtimeCode, val));
      expect(missing, `Missing values in runtime for ${group.name}`).toEqual([]);
    }

    // SEARCH_RESULT_TYPES: handled via explicit aliases + generic blockedTypes.has(t) in filters.ts & net-hook.ts
    expect(optionsCode).toContain("SEARCH_RESULT_TYPES");
    expect(runtimeCode).toContain("shouldFilterSearchItem");
    for (const opt of SEARCH_RESULT_TYPES) {
      const cfg = normalizeSettings({
        ...DEFAULT_SETTINGS,
        filter_search_type: [opt.value],
      });
      expect(
        shouldFilterSearchItem({ result_type: opt.value, title: "test" }, cfg),
        `SEARCH_RESULT_TYPES value "${opt.value}" should be filtered by shouldFilterSearchItem`
      ).toBe(true);
    }

    // SPONSOR_CATEGORIES: dynamically imported in sponsorblock-ui.ts & wired via sb_category_actions in sponsorblock.ts
    expect(optionsCode).toContain("SPONSOR_CATEGORIES");
    const sbUiCode = fs.readFileSync(path.join(ROOT, "src/injected/sponsorblock-ui.ts"), "utf8");
    expect(sbUiCode).toContain("SPONSOR_CATEGORIES");
    expect(runtimeCode).toContain("sb_category_actions");

    for (const cat of SPONSOR_CATEGORIES) {
      const enabled = normalizeSettings({
        ...DEFAULT_SETTINGS,
        sb_category_actions: { [cat.key]: "manual_skip" },
      });
      expect(getActiveRemoteCategories(enabled)).toContain(cat.key);

      const ignored = normalizeSettings({
        ...DEFAULT_SETTINGS,
        sb_category_actions: { [cat.key]: "ignore" },
      });
      expect(getActiveRemoteCategories(ignored)).not.toContain(cat.key);
    }
  });
});
