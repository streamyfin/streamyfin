import { Ionicons } from "@expo/vector-icons";
import type React from "react";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { Platform, View } from "react-native";
import { Text } from "@/components/common/Text";
import { PlatformDropdown } from "@/components/PlatformDropdown";
import { Colors } from "@/constants/Colors";
import type { CastReceiverChannel } from "@/modules/mpv-player/src/cast/Cast.types";
import { CastNative } from "@/modules/mpv-player/src/cast/CastModule";
import { useSettings } from "@/utils/atoms/settings";
import { effectiveReceiverChannel } from "@/utils/cast/receiverChannel";
import { ListGroup } from "../list/ListGroup";
import { ListItem } from "../list/ListItem";
import { LockNotice } from "./rows/RowFrame";

// Each channel and the label it is offered under. The plugin's settings manifest reads this record too, so the
// admin's list holds the same channels as this one.
const CHANNEL_LABEL_KEYS: Record<CastReceiverChannel, string> = {
  stable: "home.settings.cast_receiver.stable",
  beta: "home.settings.cast_receiver.beta",
};
const CHANNELS = Object.keys(CHANNEL_LABEL_KEYS) as CastReceiverChannel[];

const Trigger: React.FC<{ label: string }> = ({ label }) => (
  <View className='flex flex-row items-center justify-between pl-3 py-1.5 '>
    <Text className='mr-1 text-foreground-muted'>{label}</Text>
    <Ionicons
      name='chevron-expand-sharp'
      size={18}
      color={Colors.foregroundDisabled}
    />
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
    t(CHANNEL_LABEL_KEYS[option]);

  return (
    <View>
      <View
        pointerEvents={locked ? "none" : "auto"}
        style={{ opacity: locked ? 0.5 : 1 }}
      >
        <ListGroup
          title={t("home.settings.cast_receiver.title")}
          description={
            <View className='gap-1'>
              <Text className='text-foreground-muted text-xs'>
                {t("home.settings.cast_receiver.beta_warning")}
              </Text>
              <Text className='text-foreground-muted text-xs'>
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
              disabled={locked}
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
      </View>
      {/* Full strength under the greyed group: it says why. */}
      {locked ? (
        <LockNotice text={t("home.settings.disabled_by_admin")} locked />
      ) : null}
    </View>
  );
};
