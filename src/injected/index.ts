/**
 * BiliRoamingX-Ext Web — MAIN World Entrypoint (run_at: document_start)
 *
 * Boot order is critical:
 * 1. initNetHook() synchronously traps window.__playinfo__, fetch, XMLHttpRequest, RTCPeerConnection
 * 2. initBridgeClient() connects to ISOLATED bridge for live settings & RPC
 * 3. initDomPurifier() injects dynamic CSS immediately to avoid FOUC
 * 4. initPlayerHook() & initSponsorBlockUi() attach video, toolbar, subtitle & SponsorBlock UI
 */

import { getSettings, initBridgeClient } from "./bridge-client.js";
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

// Read-only diagnostic handle for debugging & verification
(window as unknown as Record<string, unknown>).__BILIROAMINGX_EXT__ = {
  version: "1.28.7.2",
  getSettings,
  getStreamStats: () => getAccelerator()?.stats ?? null,
  getSubtitleTracks: () => runtimeState.latestSubtitleTracks,
  getActiveSponsorSegments: () => ({
    source: runtimeState.activeSponsorSource,
    segments: runtimeState.activeSponsorSegments,
  }),
};
