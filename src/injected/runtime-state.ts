/**
 * Shared MAIN-world runtime state connecting net-hook, player-hook, sponsorblock-ui, and dom-purifier
 * without circular imports.
 */

import type {
  SponsorSegment,
  SubtitleCue,
  SubtitleTrackRef,
} from "../shared/messages.js";

type TracksListener = (info: {
  aid: number;
  cid: number;
  tracks: SubtitleTrackRef[];
}) => void;

type ImportedSubListener = (cues: SubtitleCue[] | null) => void;
type CommentsUpdatedListener = () => void;

const tracksListeners = new Set<TracksListener>();
const importedSubListeners = new Set<ImportedSubListener>();
const commentsUpdatedListeners = new Set<CommentsUpdatedListener>();

export const runtimeState = {
  /** Key: `${aid}:${cid}` -> subtitle tracks reported by /x/player/wbi/v2 */
  subtitleTracksByKey: new Map<string, SubtitleTrackRef[]>(),
  latestAid: 0,
  latestCid: 0,
  latestSubtitleTracks: [] as SubtitleTrackRef[],
  latestSubtitleBcc: null as SubtitleCue[] | null,
  importedSubtitleBcc: null as SubtitleCue[] | null,
  latestVideoStreamUrl: "",
  latestAudioStreamUrl: "",
  latestProgressiveStreamUrl: "",
  get latestPlayableStreamUrl(): string {
    return this.latestVideoStreamUrl || this.latestProgressiveStreamUrl;
  },
  set latestPlayableStreamUrl(v: string) {
    this.latestVideoStreamUrl = v;
  },
  streamCapturedAtUrl: "",
  subtitleCapturedAtUrl: "",
  thUnlockedEpId: "",
  latestVideoTitle: "",
  commentGenderMap: new Map<string, string>(),
  aiBlockedBvs: new Set<string>(),
  activeSponsorSegments: [] as SponsorSegment[],
  activeSponsorSource: "none" as string,
};

export function emitSubtitleTracks(
  aid: number,
  cid: number,
  tracks: SubtitleTrackRef[]
): void {
  const key = `${aid}:${cid}`;
  if (aid > 0) runtimeState.latestAid = aid;
  if (cid > 0) runtimeState.latestCid = cid;
  runtimeState.subtitleTracksByKey.set(key, tracks);
  runtimeState.latestSubtitleTracks = tracks;
  for (const fn of tracksListeners) {
    try {
      fn({ aid, cid, tracks });
    } catch {
      // ignore
    }
  }
}

export function onSubtitleTracks(fn: TracksListener): () => void {
  tracksListeners.add(fn);
  return () => tracksListeners.delete(fn);
}

export function setImportedSubtitle(cues: SubtitleCue[] | null): void {
  runtimeState.importedSubtitleBcc = cues;
  for (const fn of importedSubListeners) {
    try {
      fn(cues);
    } catch {
      // ignore
    }
  }
}

export function onImportedSubtitle(fn: ImportedSubListener): () => void {
  importedSubListeners.add(fn);
  return () => importedSubListeners.delete(fn);
}

export function onCommentsUpdated(fn: CommentsUpdatedListener): () => void {
  commentsUpdatedListeners.add(fn);
  return () => commentsUpdatedListeners.delete(fn);
}

export function emitCommentsUpdated(): void {
  for (const fn of commentsUpdatedListeners) {
    try {
      fn();
    } catch {
      // ignore
    }
  }
}
