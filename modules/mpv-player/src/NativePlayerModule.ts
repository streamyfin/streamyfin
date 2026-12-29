import { NativeModule, requireNativeModule } from "expo";
import type { PlayerScreenPlace } from "@/utils/player/playerPanel";
import type { AudioPlayerPresentConfig } from "./AudioPlayerPresentation.types";
import type {
  AudioTrack,
  SubtitleTrack,
  TechnicalInfo,
} from "./MpvPlayer.types";
import type {
  NativePlayerChapter,
  NativePlayerConfig,
  NativePlayerEpisodeListItem,
  NativePlayerEvents,
  NativePlayerMetadata,
  NativePlayerNextEpisode,
  NativePlayerSegment,
  NativePlayerSubtitleSearchState,
  NativePlayerSyncPlayCommand,
  NativePlayerSyncPlayState,
  NativePlayerTrackMenus,
  NativePlayerTrickplay,
  NativePlayerXRay,
} from "./NativePlayerPresentation.types";

import type {
  RemotePlayerFailure,
  RemotePlayerPresentConfig,
  RemotePlayerTint,
  RemoteTechnicalLine,
} from "./RemotePlayerPresentation.types";

export declare class NativePlayerModuleType extends NativeModule<NativePlayerEvents> {
  presentPlayer(config: NativePlayerConfig): Promise<void>;
  presentRemotePlayer(config: RemotePlayerPresentConfig): Promise<void>;
  updateRemotePlayerTint(tint: RemotePlayerTint): Promise<void>;
  /** The whole config of the remote screen up, in place; false when none is up. */
  updateRemotePlayer(config: RemotePlayerPresentConfig): Promise<boolean>;
  /** The remote screen to the iPad's panel, or out of it, nothing else of it changed. iOS only. */
  updateRemotePlayerPlace?(
    place: PlayerScreenPlace,
    closesToPanel: boolean,
  ): Promise<void>;
  /** A failed send on the remote screen; null takes it away. */
  showRemotePlayerFailure(failure: RemotePlayerFailure | null): Promise<void>;
  /** The lines of the remote screen's technical info panel; nothing when no remote screen is up. */
  updateRemoteTechnicalInfo(lines: RemoteTechnicalLine[]): Promise<void>;
  presentAudioPlayer(config: AudioPlayerPresentConfig): Promise<void>;
  /** The whole config of the audio screen up, in place; false when none is up. */
  updateAudioPlayer(config: AudioPlayerPresentConfig): Promise<boolean>;
  /** The audio screen's position alone; nothing when no audio screen is up. */
  updateAudioPlayerPosition(
    positionSec: number,
    durationSec: number,
  ): Promise<void>;
  /** Closes the audio screen, and no other player. */
  dismissAudioPlayer(): Promise<void>;
  load(config: NativePlayerConfig): Promise<void>;
  dismiss(): Promise<void>;
  isPresented(): boolean;
  /** iOS only. */
  showPlayer?(): Promise<void>;
  updateSegments(segments: NativePlayerSegment[]): Promise<void>;
  updateNextEpisode(next: NativePlayerNextEpisode | null): Promise<void>;
  updateChapters(chapters: NativePlayerChapter[]): Promise<void>;
  /** The X-Ray timeline of the item playing, or null for none. */
  updateXRay(xray: NativePlayerXRay | null): Promise<void>;
  updateTrickplay(trickplay: NativePlayerTrickplay | null): Promise<void>;
  updateTrackMenus(menus: NativePlayerTrackMenus): Promise<void>;
  updateMetadata(metadata: NativePlayerMetadata): Promise<void>;
  updateEpisodeList(episodes: NativePlayerEpisodeListItem[]): Promise<void>;
  updateSubtitleSearch(state: NativePlayerSubtitleSearchState): Promise<void>;
  updateSyncPlay(state: NativePlayerSyncPlayState | null): Promise<void>;
  applySyncPlayCommand(command: NativePlayerSyncPlayCommand): Promise<boolean>;
  cancelSyncPlayCommands(): Promise<void>;
  showNotice(text: string): Promise<void>;
  toggleMute(): Promise<void>;
  addExternalSubtitle(url: string): Promise<void>;
  play(): Promise<void>;
  pause(): Promise<void>;
  seekTo(positionSec: number): Promise<void>;
  setSpeed(speed: number): Promise<void>;
  getCurrentPosition(): Promise<number>;
  getDuration(): Promise<number>;
  getSubtitleTracks(): Promise<SubtitleTrack[]>;
  setSubtitleTrack(mpvId: number): Promise<void>;
  disableSubtitles(): Promise<void>;
  getAudioTracks(): Promise<AudioTrack[]>;
  setAudioTrack(mpvId: number): Promise<void>;
  getTechnicalInfo(): Promise<TechnicalInfo>;
}

// The NativePlayer module only ships on iOS (iPhone/iPad). Resolve it
// optionally so Android/TV bundles that import this file don't crash —
// same pattern as modules/top-shelf-cache.
let resolved: NativePlayerModuleType | null = null;
try {
  resolved = requireNativeModule<NativePlayerModuleType>("NativePlayer");
} catch {
  resolved = null;
}

/** The native module, null where it does not ship. Its own file, so specs swap it for a double. */
export const NativePlayerNativeModule = resolved;
