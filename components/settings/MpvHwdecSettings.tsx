import { Ionicons } from "@expo/vector-icons";
import type React from "react";
import { useTranslation } from "react-i18next";
import { Platform, View } from "react-native";
import { PlatformDropdown } from "@/components/PlatformDropdown";
import { DEFAULT_MPV_HWDEC_MODE } from "@/constants/Playback";
import {
  getActiveVideoPlayerEngine,
  type MpvHwdecMode,
  useSettings,
  VideoPlayer,
} from "@/utils/atoms/settings";
import { Text } from "../common/Text";
import { ListGroup } from "../list/ListGroup";
import { ListItem } from "../list/ListItem";

const HWDEC_OPTIONS: { key: string; value: MpvHwdecMode }[] = [
  { key: "home.settings.video_decoding.auto", value: "auto" },
  { key: "home.settings.video_decoding.copy", value: "copy" },
  { key: "home.settings.video_decoding.direct", value: "direct" },
];

/** How decoded frames reach the screen, see utils/mpvHwdec.ts. */
export const MpvHwdecSettings: React.FC = () => {
  const { settings, updateSettings, pluginSettings } = useSettings();
  const { t } = useTranslation();

  // A TV always decodes directly, and iOS has no such choice.
  if (Platform.OS !== "android" || Platform.isTV) return null;
  if (!settings) return null;
  // As in MpvVoSettings: this steers mpv, not ExoPlayer.
  if (getActiveVideoPlayerEngine(settings) === VideoPlayer.ExoPlayer) {
    return null;
  }

  const mode = settings.mpvHwdecMode ?? DEFAULT_MPV_HWDEC_MODE;
  const current = HWDEC_OPTIONS.find((option) => option.value === mode);
  const locked = pluginSettings?.mpvHwdecMode?.locked;
  const title = t("home.settings.video_decoding.mode");

  return (
    <ListGroup
      title={t("home.settings.video_decoding.title")}
      description={
        <Text className='text-[#8E8D91] text-xs'>
          {t("home.settings.video_decoding.hint")}
        </Text>
      }
      className='mb-4'
    >
      <ListItem title={title} disabled={locked}>
        <PlatformDropdown
          disabled={locked}
          groups={[
            {
              options: HWDEC_OPTIONS.map((option) => ({
                type: "radio" as const,
                label: t(option.key),
                value: option.value,
                selected: option.value === mode,
                onPress: () => updateSettings({ mpvHwdecMode: option.value }),
              })),
            },
          ]}
          trigger={
            <View className='flex flex-row items-center justify-between py-1.5 pl-3'>
              <Text className='mr-1 text-[#8E8D91]'>
                {current ? t(current.key) : ""}
              </Text>
              <Ionicons name='chevron-expand-sharp' size={18} color='#5A5960' />
            </View>
          }
          title={title}
        />
      </ListItem>
    </ListGroup>
  );
};
