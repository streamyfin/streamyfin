import { Ionicons } from "@expo/vector-icons";
import type React from "react";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { Platform, View } from "react-native";
import { Text } from "@/components/common/Text";
import { PlatformDropdown } from "@/components/PlatformDropdown";
import DisabledSetting from "@/components/settings/DisabledSetting";
import type { CastReceiverChannel } from "@/modules/mpv-player/src/cast/Cast.types";
import { CastNative } from "@/modules/mpv-player/src/cast/CastModule";
import { useSettings } from "@/utils/atoms/settings";
import { effectiveReceiverChannel } from "@/utils/cast/receiverChannel";
import { ListGroup } from "../list/ListGroup";
import { ListItem } from "../list/ListItem";

const CHANNELS: readonly CastReceiverChannel[] = ["stable", "beta"];

const Trigger: React.FC<{ label: string }> = ({ label }) => (
  <View className='flex flex-row items-center justify-between pl-3 py-1.5 '>
    <Text className='mr-1 text-[#8E8D91]'>{label}</Text>
    <Ionicons name='chevron-expand-sharp' size={18} color='#5A5960' />
  </View>
);

/**
 * Which Streamyfin receiver a cast launches: Stable, or Beta, which gets every change first. Nothing chosen
 * follows the build's default. The native copy the next launch reads is written by CastReceiverChannelSync.
 */
export const CastReceiverSettings: React.FC = () => {
  const { t } = useTranslation();
  const { settings, updateSettings, pluginSettings } = useSettings();
  // The build's default and whether Cast exists hold for the whole run: read once.
  const state = useMemo(
    () =>
      Platform.isTV || !CastNative?.isAvailable()
        ? null
        : CastNative.getReceiverChannel(),
    [],
  );
  const channel = effectiveReceiverChannel(
    settings?.castReceiverChannel,
    state,
  );
  // No Cast on a TV, nor in a build that names no receiver: nothing to choose.
  if (channel === null) return null;

  // Locked by the admin: the line shows the admin's channel and takes no change, as every other one does.
  const locked = pluginSettings?.castReceiverChannel?.locked === true;
  const version = t("home.settings.cast_receiver.version");
  const labelOf = (option: CastReceiverChannel) =>
    option === "stable"
      ? t("home.settings.cast_receiver.stable")
      : t("home.settings.cast_receiver.beta");

  return (
    <DisabledSetting disabled={locked}>
      <ListGroup
        title={t("home.settings.cast_receiver.title")}
        description={
          <View className='gap-1'>
            <Text className='text-[#8E8D91] text-xs'>
              {t("home.settings.cast_receiver.beta_warning")}
            </Text>
            <Text className='text-[#8E8D91] text-xs'>
              {Platform.OS === "ios"
                ? t("home.settings.cast_receiver.applies_next_launch")
                : t("home.settings.cast_receiver.ends_cast_in_progress")}
            </Text>
          </View>
        }
        className='mb-4'
      >
        <ListItem title={version}>
          <PlatformDropdown
            title={version}
            trigger={<Trigger label={labelOf(channel)} />}
            accessibilityLabel={version}
            accessibilityValue={labelOf(channel)}
            groups={[
              {
                options: CHANNELS.map((option) => ({
                  type: "radio" as const,
                  label: labelOf(option),
                  value: option,
                  selected: option === channel,
                  onPress: () =>
                    updateSettings({ castReceiverChannel: option }),
                })),
              },
            ]}
          />
        </ListItem>
      </ListGroup>
    </DisabledSetting>
  );
};
