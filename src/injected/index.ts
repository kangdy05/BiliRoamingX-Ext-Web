/**
 * BiliRoamingX-Ext Web — MAIN World Entrypoint (run_at: document_start)
 *
 * Boot order is critical:
 * 1. initNetHook() synchronously traps window.__playinfo__, fetch, XMLHttpRequest, RTCPeerConnection
 * 2. initBridgeClient() connects to ISOLATED bridge for live settings & RPC
 * 3. initDomPurifier() injects dynamic CSS immediately to avoid FOUC
 * 4. initPlayerHook() & initSponsorBlockUi() attach video, toolbar, subtitle & SponsorBlock UI
 */

import { initBridgeClient } from "./bridge-client.js";
import { initDomPurifier } from "./dom-purifier.js";
import { getAccelerator, initNetHook } from "./net-hook.js";
import { initPlayerHook } from "./player-hook.js";
import { runtimeState } from "./runtime-state.js";
import { initSponsorBlockUi } from "./sponsorblock-ui.js";

initNetHook();
initBridgeClient();
initDomPurifier();
initPlayerHook();
initSponsorBlockUi();

// Safe read-only diagnostics handle (never exposes settings or credentials)
(window as unknown as Record<string, unknown>).__BILIROAMINGX_EXT__ = Object.freeze({
  version: "1.28.7.3",
  getStreamStats: () => {
    const stats = getAccelerator()?.stats;
    return stats ? { ...stats, activeHosts: [...stats.activeHosts] } : null;
  },
  getSubtitleTrackCount: () => runtimeState.latestSubtitleTracks.length,
  getActiveSponsorSummary: () => ({
    source: runtimeState.activeSponsorSource,
    count: runtimeState.activeSponsorSegments.length,
  }),
});
