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

export type BgRequest =
  | { type: "GET_SETTINGS" }
  | { type: "SAVE_SETTINGS"; patch: Partial<RoamingSettings> }
  | { type: "REPLACE_SETTINGS"; settings: RoamingSettings }
  | { type: "RESET_SETTINGS" }
  | { type: "EXPORT_BACKUP" }
  | { type: "IMPORT_BACKUP"; json: string }
  | { type: "GET_LOGS" }
  | { type: "CLEAR_LOGS" }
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
  | { type: "SB_CHECK_SERVER_STATUS"; serverUrl: string }
  | { type: "AI_SB_TEST_BVID"; rawInput: string }
  | { type: "AI_SB_CLEAR_CACHE" }
  | { type: "AI_SB_CACHE_SIZE" }
  | { type: "AI_TEST_CONNECTION" }
  | { type: "AI_VIDEO_FILTER"; items: Array<{ id: string; title: string; author: string; play?: number }> }
  // Auto Charge 5B-Coin & Coupon
  | { type: "AUTO_CHARGE_RUN_NOW" }
  | { type: "AUTO_CHARGE_LOOKUP_USER"; uid: string }
  | { type: "AUTO_CHARGE_GET_SELF_UID" }
  | { type: "COUPON_RECEIVE_NOW" }
  // UPOS Speed Test
  | { type: "UPOS_SPEED_TEST_SINGLE"; host: string; sampleUrl?: string }
  | { type: "UPOS_GET_SAMPLE_URL" }
  // External Downloader
  | {
      type: "EXTERNAL_DOWNLOAD_ARIA2";
      url: string;
      filename?: string;
      referer?: string;
      headers?: Record<string, string>;
    }
  // Area Unlock
  | {
      type: "AREA_UNLOCK_FETCH";
      endpoint: "playurl" | "season" | "search";
      params: Record<string, string>;
      preferredAreas?: AreaCode[];
    }
  | { type: "AREA_PAC_APPLY" }
  // Share Purify & Comment Check & Route
  | { type: "PURIFY_SHARE_URL"; url: string }
  | { type: "COMMENT_CHECK_POSTED"; oid: number; rpid: number; message: string; hasPicture: boolean; typeCode?: number }
  | { type: "OPEN_OPTIONS"; section?: string };

export interface BgResponse<T = unknown> {
  ok: boolean;
  data?: T;
  error?: string;
}

export const BRIDGE_CHANNEL = "__BILIROAMINGX_EXT_BRIDGE__";
