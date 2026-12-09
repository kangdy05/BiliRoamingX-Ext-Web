import type { AreaCode, RoamingSettings } from "./settings.js";

export interface SubtitleCue {
  from: number;
  to: number;
  location?: number;
  content: string;
}

export interface SponsorSegment {
  UUID: string;
  category: string;
  actionType: "skip" | "mute" | "full" | "poi";
  segment: [number, number];
  videoDuration: number;
  locked?: number;
  votes?: number;
  description?: string;
  source?: "remote" | "ai-local";
}

export interface SubtitleTrackRef {
  lan: string;
  lan_doc?: string;
  url: string;
}

export interface DebugLogEntry {
  ts: number;
  level: "info" | "warn" | "error";
  tag: string;
  message: string;
}

export interface ThHistoryEntry {
  epId: string;
  seasonId?: string;
  cid?: string;
  progressSec: number;
  title?: string;
  updatedAt: number;
}

export interface Aria2StreamItem {
  url: string;
  filename: string;
}

export type ContentAllowedBgRequest =
  | { type: "GET_PUBLIC_SETTINGS" }
  | { type: "SAVE_PLAYER_PREF"; selected_playback_speed: number }
  | { type: "APPEND_LOG"; level: "info" | "warn" | "error"; tag: string; message: string }
  // Subtitles
  | {
      type: "SUBTITLE_TRANSLATE";
      lines: string[];
      videoTitle?: string;
      partTitle?: string;
    }
  | { type: "SUBTITLE_T2CN"; lines: string[] }
  // SponsorBlock + AI SponsorBlock
  | {
      type: "SB_FETCH_SEGMENTS";
      bvid: string;
      aid: number;
      cid: number;
      durationSec: number;
      videoTitle?: string;
      isPgc?: boolean;
      subtitleTracks?: SubtitleTrackRef[];
      skipCache?: boolean;
    }
  | { type: "SB_VOTE"; uuid: string; vote: 0 | 1 | 20; category?: string }
  | { type: "AI_VIDEO_FILTER"; items: Array<{ id: string; title: string; author: string; play?: number }> }
  // External Downloader
  | {
      type: "EXTERNAL_DOWNLOAD_ARIA2";
      url?: string;
      filename?: string;
      streams?: Aria2StreamItem[];
      referer?: string;
      headers?: Record<string, string>;
    }
  // Area Unlock & TH History
  | {
      type: "AREA_UNLOCK_FETCH";
      endpoint: "playurl" | "season" | "search";
      params: Record<string, string>;
      preferredAreas?: AreaCode[];
    }
  | { type: "SAVE_TH_HISTORY"; entry: Omit<ThHistoryEntry, "updatedAt"> }
  | { type: "GET_TH_HISTORY"; epId: string }
  // Share Purify & Comment Check
  | { type: "PURIFY_SHARE_URL"; url: string }
  | {
      type: "COMMENT_CHECK_POSTED";
      oid: number;
      rpid: number;
      rootId?: number;
      attempt?: number;
      message: string;
      hasPicture: boolean;
      typeCode?: number;
    };

export type PrivilegedOnlyBgRequest =
  | { type: "GET_SETTINGS" }
  | { type: "SAVE_SETTINGS"; patch: Partial<RoamingSettings> }
  | { type: "REPLACE_SETTINGS"; settings: RoamingSettings }
  | { type: "RESET_SETTINGS" }
  | { type: "EXPORT_BACKUP" }
  | { type: "IMPORT_BACKUP"; json: string }
  | { type: "GET_LOGS" }
  | { type: "CLEAR_LOGS" }
  | { type: "SB_CHECK_SERVER_STATUS"; serverUrl: string }
  | { type: "AI_SB_TEST_BVID"; rawInput: string }
  | { type: "AI_SB_CLEAR_CACHE" }
  | { type: "AI_SB_CACHE_SIZE" }
  | { type: "AI_TEST_CONNECTION" }
  // Auto Charge 5B-Coin & Coupon
  | { type: "AUTO_CHARGE_RUN_NOW" }
  | { type: "AUTO_CHARGE_LOOKUP_USER"; uid: string }
  | { type: "AUTO_CHARGE_GET_SELF_UID" }
  | { type: "COUPON_RECEIVE_NOW" }
  // UPOS Speed Test
  | { type: "UPOS_SPEED_TEST_SINGLE"; host: string; sampleUrl?: string }
  | { type: "UPOS_GET_SAMPLE_URL" }
  // Area Unlock PAC
  | { type: "AREA_PAC_APPLY" }
  // Options navigation (invoked from extension UI or trusted ISOLATED bridge button)
  | { type: "OPEN_OPTIONS"; section?: string };

export type BgRequest = ContentAllowedBgRequest | PrivilegedOnlyBgRequest;

export const CONTENT_ALLOWED_RPC_TYPES: ReadonlySet<string> = new Set<ContentAllowedBgRequest["type"]>([
  "GET_PUBLIC_SETTINGS",
  "SAVE_PLAYER_PREF",
  "APPEND_LOG",
  "SUBTITLE_TRANSLATE",
  "SUBTITLE_T2CN",
  "SB_FETCH_SEGMENTS",
  "SB_VOTE",
  "AI_VIDEO_FILTER",
  "EXTERNAL_DOWNLOAD_ARIA2",
  "AREA_UNLOCK_FETCH",
  "SAVE_TH_HISTORY",
  "GET_TH_HISTORY",
  "PURIFY_SHARE_URL",
  "COMMENT_CHECK_POSTED",
]);

export interface BgResponse<T = unknown> {
  ok: boolean;
  data?: T;
  error?: string;
}

export const BRIDGE_CHANNEL = "__BILIROAMINGX_EXT_BRIDGE__";
