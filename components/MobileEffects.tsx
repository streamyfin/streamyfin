import { AudioPlayerController } from "@/components/audio/AudioPlayerController";
import { CastReceiverChannelSync } from "@/components/CastReceiverChannelSync";
import { OutputPickerActions } from "@/components/cast/OutputPickerActions";
import { PlayOnController } from "@/components/cast/PlayOnController";
import { RemotePlayerController } from "@/components/cast/RemotePlayerController";
import { RemoteTargetMemory } from "@/components/cast/RemoteTargetMemory";
import { JellyfinCastStopReporter } from "@/components/JellyfinCastStopReporter";
import { JellyfinCastSwitchCarry } from "@/components/JellyfinCastSwitchCarry";
import { PlayerPanelController } from "@/components/player/PlayerPanelController";

// Only lazy-required on mobile by app/_layout.tsx: the whole module and its
// imports stay off TV without a guard at each import.
export const MobileEffects: React.FC = () => (
  <>
    <JellyfinCastStopReporter />
    <CastReceiverChannelSync />
    <JellyfinCastSwitchCarry />
    <RemoteTargetMemory />
    <PlayOnController />
    <RemotePlayerController />
    <AudioPlayerController />
    <PlayerPanelController />
    <OutputPickerActions />
  </>
);
