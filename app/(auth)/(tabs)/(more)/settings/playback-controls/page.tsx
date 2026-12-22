import { Platform, ScrollView, View } from "react-native";
import { CastReceiverSettings } from "@/components/settings/CastReceiverSettings";
import { GestureControls } from "@/components/settings/GestureControls";
import { MediaProvider } from "@/components/settings/MediaContext";
import { MediaToggles } from "@/components/settings/MediaToggles";
import { MpvBufferSettings } from "@/components/settings/MpvBufferSettings";
import { MpvHwdecSettings } from "@/components/settings/MpvHwdecSettings";
import { MpvVoSettings } from "@/components/settings/MpvVoSettings";
import { PlaybackControlsSettings } from "@/components/settings/PlaybackControlsSettings";
import { QualitySettings } from "@/components/settings/QualitySettings";
import { RemotePlaybackQualitySettings } from "@/components/settings/RemotePlaybackQualitySettings";
import { VideoPlayerSelector } from "@/components/settings/VideoPlayerSelector";
import { useSafeAreaInsets } from "@/hooks/useSafeAreaInsets";

export default function PlaybackControlsPage() {
  const insets = useSafeAreaInsets();

  return (
    <ScrollView
      contentInsetAdjustmentBehavior='automatic'
      contentContainerStyle={{
        paddingLeft: insets.left,
        paddingRight: insets.right,
        paddingBottom: insets.bottom,
      }}
    >
      <View
        className='p-4 flex flex-col'
        style={{ paddingTop: Platform.OS === "android" ? 10 : 0 }}
      >
        <View>
          <QualitySettings />
          <VideoPlayerSelector className='mb-4' />
          <MediaProvider>
            <MediaToggles className='mb-4' />
            <GestureControls className='mb-4' />
            <PlaybackControlsSettings />
            <RemotePlaybackQualitySettings />
            <CastReceiverSettings />
            <MpvBufferSettings />
            <MpvVoSettings />
            <MpvHwdecSettings />
          </MediaProvider>
        </View>
      </View>
    </ScrollView>
  );
}
