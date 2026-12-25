import { Ionicons } from "@expo/vector-icons";
import { useStore } from "jotai";
import type React from "react";
import { useTranslation } from "react-i18next";
import { View } from "react-native";
import { Text } from "@/components/common/Text";
import { PlatformDropdown } from "@/components/PlatformDropdown";
import { AUTO_BITRATE_KEY } from "@/constants/Bitrate";
import { CHROMECAST_STICK_AUTO_MAX_BITRATE } from "@/constants/Cast";
import { Colors } from "@/constants/Colors";
import { settingsAtom, useSettings } from "@/utils/atoms/settings";
import { megabitsLabel } from "@/utils/autoBitrateLabels";
import { bitrateLabel, PLAYBACK_BITRATES } from "@/utils/bitrate";
import {
  forgetTarget,
  NO_REMOTE_QUALITY,
  setKindQuality,
  setTargetQuality,
} from "@/utils/cast/remoteQuality";
import { ListGroup } from "../list/ListGroup";
import { ListItem } from "../list/ListItem";
import { LockNotice } from "./rows/RowFrame";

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
 * The quality receivers play at: one for Chromecast, Auto unless set, then one per receiver the app connected to,
 * which follows Chromecast's until it is given its own. The item page's quality caps this device only.
 */
export const RemotePlaybackQualitySettings: React.FC = () => {
  const { t, i18n } = useTranslation();
  const { settings, updateSettings, pluginSettings } = useSettings();
  const store = useStore();
  // Locked by the admin: the section shows the plugin's quality and takes no change, as every other one does.
  const locked = pluginSettings?.remotePlaybackQuality?.locked === true;
  const quality = settings?.remotePlaybackQuality ?? NO_REMOTE_QUALITY;
  // Read at the press: the Android sheet keeps the options it opened with, and a receiver remembered since
  // would be dropped by writing back this render's list.
  const latest = () =>
    store.get(settingsAtom)?.remotePlaybackQuality ?? NO_REMOTE_QUALITY;
  const castKey = quality.byKind.cast ?? AUTO_BITRATE_KEY;
  // Auto, the cast's default, is named in the app's language; the caps by their key.
  const labelOf = (key: string) => {
    const bitrate = PLAYBACK_BITRATES.find((choice) => choice.key === key);
    return bitrate ? bitrateLabel(t, bitrate) : key;
  };
  const chromecast = t("home.settings.remote_quality.chromecast");
  const sameAsChromecast = t("home.settings.remote_quality.same_as_chromecast");
  const castLabel = labelOf(castKey);
  const updateQuality = (build: (current: typeof quality) => typeof quality) =>
    updateSettings({
      remotePlaybackQuality: build(latest()),
    });
  const bitrateOptions = (
    selectedKey: string | undefined,
    onSelect: (key: string) => void,
  ) =>
    PLAYBACK_BITRATES.map((bitrate) => ({
      type: "radio" as const,
      label: bitrateLabel(t, bitrate),
      value: bitrate.key,
      selected: bitrate.key === selectedKey,
      onPress: () => onSelect(bitrate.key),
    }));

  return (
    <View>
      <View
        pointerEvents={locked ? "none" : "auto"}
        style={{ opacity: locked ? 0.5 : 1 }}
      >
        <ListGroup
          title={t("home.settings.remote_quality.title")}
          description={
            <View className='gap-1'>
              <Text className='text-foreground-muted text-xs'>
                {t("home.settings.remote_quality.description")}
              </Text>
              <Text className='text-foreground-muted text-xs'>
                {t("home.settings.remote_quality.chromecast_stick_auto", {
                  // Not one of the caps the pickers offer: named as the measures are.
                  bitrate: megabitsLabel(
                    CHROMECAST_STICK_AUTO_MAX_BITRATE,
                    i18n.language,
                  ),
                })}
              </Text>
            </View>
          }
          className='mb-4'
        >
          <ListItem title={chromecast}>
            <PlatformDropdown
              title={chromecast}
              disabled={locked}
              trigger={<Trigger label={castLabel} />}
              accessibilityLabel={chromecast}
              accessibilityValue={castLabel}
              groups={[
                {
                  options: bitrateOptions(castKey, (key) =>
                    updateQuality((current) =>
                      setKindQuality(current, "cast", key),
                    ),
                  ),
                },
              ]}
            />
          </ListItem>
          {quality.known.map((known) => {
            const own = quality.byTarget[known.id];
            const targetLabel = own ? labelOf(own) : sameAsChromecast;
            return (
              <ListItem key={known.id} title={known.name}>
                <PlatformDropdown
                  title={known.name}
                  disabled={locked}
                  trigger={<Trigger label={targetLabel} />}
                  // Several receivers can share a quality: the control names its receiver too.
                  accessibilityLabel={known.name}
                  accessibilityValue={targetLabel}
                  groups={[
                    {
                      options: [
                        {
                          type: "radio" as const,
                          label: sameAsChromecast,
                          value: "",
                          selected: own === undefined,
                          onPress: () =>
                            updateQuality((current) =>
                              setTargetQuality(current, known.id, undefined),
                            ),
                        },
                        ...bitrateOptions(own, (key) =>
                          updateQuality((current) =>
                            setTargetQuality(current, known.id, key),
                          ),
                        ),
                      ],
                    },
                    {
                      options: [
                        {
                          type: "action" as const,
                          label: t("home.settings.remote_quality.forget"),
                          onPress: () =>
                            updateQuality((current) =>
                              forgetTarget(current, known.id),
                            ),
                        },
                      ],
                    },
                  ]}
                />
              </ListItem>
            );
          })}
        </ListGroup>
      </View>
      {/* Full strength under the greyed group: it says why. */}
      {locked ? (
        <LockNotice text={t("home.settings.disabled_by_admin")} locked />
      ) : null}
    </View>
  );
};
