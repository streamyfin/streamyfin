import { Feather, Ionicons } from "@expo/vector-icons";
import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client";
import { useAtom, useAtomValue, useStore } from "jotai";
import { useCallback, useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { Alert, Platform, TouchableOpacity, View } from "react-native";
import Animated, {
  Easing,
  interpolate,
  interpolateColor,
  useAnimatedReaction,
  useAnimatedStyle,
  useDerivedValue,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import { SheetScrollView } from "@/components/common/SheetContent";
import { useActionSheet } from "@/hooks/useActionSheet";
import { useHaptic } from "@/hooks/useHaptic";
import type { ThemeColors } from "@/hooks/useImageColorsReturn";
import { usePlayMedia } from "@/hooks/usePlayMedia";
import {
  CastMediaPlayerState,
  type RemoteTarget,
  showExpandedControls,
  useCastMediaStatus,
  useRemoteTarget,
} from "@/modules/mpv-player/src/cast";
import { getDownloadedItemById } from "@/providers/Downloads/database";
import { useGlobalModal } from "@/providers/GlobalModalProvider";
import { apiAtom, userAtom } from "@/providers/JellyfinProvider";
import { useOfflineMode } from "@/providers/OfflineModeProvider";
import { useSyncPlay } from "@/providers/SyncPlayProvider";
import { itemThemeColorAtom } from "@/utils/atoms/primaryColor";
import { isExternalPlayerSupported, useSettings } from "@/utils/atoms/settings";
import { toBitrateRequest } from "@/utils/bitrate";
import { parseReceiverCustomData } from "@/utils/cast/jellyfinReceiver";
import {
  choosePlay,
  holdForTarget,
  isLatestPlayChoice,
  resolvePlay,
  waitForTarget,
} from "@/utils/cast/playTarget";
import { sendToReceiver } from "@/utils/cast/sendToReceiver";
import { shouldUseExternalPlayer } from "@/utils/externalPlayer";
import type { PlayRequest } from "@/utils/nativePlayer/playRequest";
import { formatDuration, runtimeTicksToMinutes } from "@/utils/time";
import { Button } from "./Button";
import { Text } from "./common/Text";
import type { SelectedOptions } from "./ItemContent";

interface Props extends React.ComponentProps<typeof TouchableOpacity> {
  item: BaseItemDto;
  selectedOptions: SelectedOptions;
  colors?: ThemeColors;
}

/** The app a play on this device opens in. Unset, settings.externalPlayerMode decides. */
type PlayerApp = "streamyfin" | "otherApp" | "chooseApp";

const ANIMATION_DURATION = 500;
const MIN_PLAYBACK_WIDTH = 15;

export const PlayButton: React.FC<Props> = ({
  item,
  selectedOptions,
  colors,
  disabled,
}: Props) => {
  const isOffline = useOfflineMode();
  const { showActionSheetWithOptions } = useActionSheet();
  const target = useRemoteTarget();
  const mediaStatus = useCastMediaStatus();
  const { t } = useTranslation();
  const { showModal, hideModal } = useGlobalModal();

  const [globalColorAtom] = useAtom(itemThemeColorAtom);
  const api = useAtomValue(apiAtom);
  const user = useAtomValue(userAtom);

  // Use colors prop if provided, otherwise fallback to global atom
  const effectiveColors = colors || globalColorAtom;

  const startWidth = useSharedValue(0);
  const targetWidth = useSharedValue(0);
  const endColor = useSharedValue(effectiveColors);
  const startColor = useSharedValue(effectiveColors);
  const widthProgress = useSharedValue(0);
  const colorChangeProgress = useSharedValue(0);
  const { settings } = useSettings();
  const lightHapticFeedback = useHaptic("light");
  const playMedia = usePlayMedia();
  const { enabled: inSyncPlayGroup } = useSyncPlay();
  const store = useStore();
  // The press waiting for a connection: one at a time, dropped with the button.
  const pendingWait = useRef<AbortController | null>(null);
  useEffect(() => () => pendingWait.current?.abort(), []);
  // The send on its way to the receiver: nothing shows it until the receiver's first status, and a second press
  // would load the item again on the TV.
  const sending = useRef(false);
  // A play here is the last choice: the press still waiting for the receiver goes, and so does a load that has
  // not sent yet, from this page or one left under it.
  const dropReceiverPress = useCallback(() => {
    pendingWait.current?.abort();
    pendingWait.current = null;
    choosePlay();
  }, []);

  const playHere = useCallback(
    (request: PlayRequest, app?: PlayerApp) => {
      dropReceiverPress();
      return playMedia(request, {
        item,
        // The version being played, for the subtitles another app is handed.
        mediaSource: selectedOptions.mediaSource,
        externalPlayer: app === undefined ? undefined : app !== "streamyfin",
        chooseApp: app === "chooseApp",
      });
    },
    [dropReceiverPress, playMedia, item, selectedOptions.mediaSource],
  );

  const playRequestFor = useCallback(
    (positionTicks: number): PlayRequest => ({
      itemId: item.Id!,
      audioIndex: selectedOptions.audioIndex,
      subtitleIndex: selectedOptions.subtitleIndex,
      mediaSourceId: selectedOptions.mediaSource?.Id ?? undefined,
      bitrateValue: toBitrateRequest(selectedOptions.bitrate),
      offline: isOffline,
      playbackPositionTicks: positionTicks,
    }),
    [item, selectedOptions, isOffline],
  );

  const playOnTarget = useCallback(
    async (positionTicks: number, remote: RemoteTarget, choice: number) => {
      if (sending.current) return;
      sending.current = true;
      try {
        if (!api || !user?.Id || !item?.Id) {
          Alert.alert(t("player.client_error"), t("player.missing_parameters"));
          return;
        }
        // Another account or a later play choice by then gets nothing sent, and once settled neither the receiver's
        // refusal nor the remote opens over it.
        const isStale = () => {
          const now = store.get(userAtom);
          return (
            !isLatestPlayChoice(choice) ||
            now?.Id !== user.Id ||
            now?.ServerId !== user.ServerId
          );
        };
        const result = await sendToReceiver(
          { api, userId: user.Id, store, t },
          {
            item,
            positionTicks,
            mediaSourceId: selectedOptions.mediaSource?.Id ?? undefined,
            audioIndex: selectedOptions.audioIndex,
            subtitleIndex: selectedOptions.subtitleIndex,
          },
          remote,
          isStale,
        );
        if (isStale()) return;
        if (result.status === "notStarted" || result.status === "failed") {
          Alert.alert(t("player.client_error"), result.message);
        } else if (result.status === "loaded") {
          showExpandedControls();
        }
      } finally {
        sending.current = false;
      }
    },
    [api, user, store, item, selectedOptions, t],
  );

  // One Play action: the target when one is connected, this device otherwise or
  // when asked by a long press. A press while connecting waits for the target.
  const handleNormalPlayFlow = useCallback(
    async (positionTicks: number, longPress = false, app?: PlayerApp) => {
      if (!item) return;
      const destination = resolvePlay({
        target,
        offline: isOffline,
        longPress,
      });
      if (destination.where === "target" && target.target) {
        // Before the choice is counted: a press dropped here must not make the send on its way stale.
        if (sending.current || pendingWait.current) return;
        await playOnTarget(positionTicks, target.target, choosePlay());
        return;
      }
      if (destination.where === "waitForTarget") {
        // A second press while one waits adds nothing: the first plays once connected.
        if (pendingWait.current) return;
        const choice = choosePlay();
        const wait = new AbortController();
        pendingWait.current = wait;
        const pressedBy = user?.Id;
        const pressedServer = user?.ServerId;
        // Held until its send went out: the connection would otherwise move the phone's music to the receiver.
        const release = holdForTarget();
        try {
          const settled = await waitForTarget(undefined, undefined, {
            signal: wait.signal,
          });
          if (pendingWait.current === wait) pendingWait.current = null;
          // Gone with its button, another account or server since the press, or a later choice on
          // another page: the receiver would get an item no one asked for any more.
          const now = store.get(userAtom);
          if (
            settled === "aborted" ||
            now?.Id !== pressedBy ||
            now?.ServerId !== pressedServer ||
            !isLatestPlayChoice(choice)
          ) {
            return;
          }
          if (settled !== "timeout" && settled.state === "connected") {
            if (settled.target) {
              await playOnTarget(positionTicks, settled.target, choice);
            }
          } else if (settled === "timeout" || settled.error) {
            // Nothing plays: the connection the press waited for did not come.
            Alert.alert(t("player.client_error"), t("cast.output.failed"));
          }
          // A connection cancelled from the sheet ends without an error: nothing to say.
          return;
        } finally {
          release();
        }
      }
      await playHere(playRequestFor(positionTicks), app);
    },
    [
      item,
      target,
      isOffline,
      user,
      store,
      playHere,
      playOnTarget,
      playRequestFor,
      t,
    ],
  );

  const startPlayback = useCallback(
    async (positionTicks: number, longPress = false, app?: PlayerApp) => {
      if (!item) return;

      const playDownload = () =>
        playHere(
          {
            itemId: item.Id!,
            offline: true,
            playbackPositionTicks: positionTicks,
          },
          app,
        );

      // Check if item is downloaded
      const downloadedItem = item.Id
        ? getDownloadedItemById(item.Id)
        : undefined;

      // If already in offline mode, play downloaded file directly
      if (isOffline && downloadedItem) {
        await playDownload();
        return;
      }

      // The button announces the target: the phone's copy matters only to a play here.
      const playsHere =
        resolvePlay({ target, offline: isOffline, longPress }).where === "here";

      // If online but file is downloaded, ask user which version to play
      if (downloadedItem && playsHere) {
        if (Platform.OS === "android") {
          // Show bottom sheet for Android
          showModal(
            // Scrolls, so a short window still reaches the second button.
            <SheetScrollView>
              <View className='pb-6'>
                <Text className='text-2xl font-bold mb-2'>
                  {t("player.downloaded_file_title")}
                </Text>
                <Text className='opacity-70 text-base'>
                  {t("player.downloaded_file_message")}
                </Text>
              </View>
              <View className='space-y-3'>
                <Button
                  onPress={() => {
                    hideModal();
                    void playDownload();
                  }}
                  color='purple'
                >
                  {t("player.play_downloaded_file")}
                </Button>
                <Button
                  onPress={() => {
                    hideModal();
                    handleNormalPlayFlow(positionTicks, longPress, app);
                  }}
                  color='white'
                  variant='border'
                >
                  {t("player.stream_file")}
                </Button>
              </View>
            </SheetScrollView>,
            { enablePanDownToClose: true },
          );
        } else {
          // Show alert for iOS
          Alert.alert(
            t("player.downloaded_file_title"),
            t("player.downloaded_file_message"),
            [
              {
                text: t("player.downloaded_file_yes"),
                onPress: () => {
                  void playDownload();
                },
                isPreferred: true,
              },
              {
                text: t("player.downloaded_file_no"),
                onPress: () => {
                  handleNormalPlayFlow(positionTicks, longPress, app);
                },
              },
              {
                text: t("player.downloaded_file_cancel"),
                style: "cancel",
              },
            ],
          );
        }
        return;
      }

      // If not downloaded, proceed with normal flow
      handleNormalPlayFlow(positionTicks, longPress, app);
    },
    [
      item,
      target,
      isOffline,
      playHere,
      handleNormalPlayFlow,
      t,
      showModal,
      hideModal,
    ],
  );

  // The receiver plays this very item (its custom data names it; a finished one is idle): Play there is its remote.
  const receiverPlaysItem =
    !!item?.Id &&
    !!mediaStatus &&
    mediaStatus.playerState !== CastMediaPlayerState.IDLE &&
    parseReceiverCustomData(mediaStatus.mediaInfo?.customData).itemId ===
      item.Id;

  const play = useCallback(
    (longPress: boolean, app?: PlayerApp) => {
      if (!item) return;

      lightHapticFeedback();

      // Loading it again restarted it from the saved position, behind the TV, with no remote (iPhone simulator, 15/11).
      if (
        receiverPlaysItem &&
        resolvePlay({ target, offline: isOffline, longPress }).where ===
          "target" &&
        target.target?.kind === "cast"
      ) {
        showExpandedControls();
        return;
      }

      // Same prompt the TV item page shows: an in-progress item asks whether
      // to resume or restart instead of silently resuming. Users can turn the
      // prompt off in settings, in which case playback resumes right away.
      const progressTicks = item.UserData?.PlaybackPositionTicks ?? 0;
      if (progressTicks > 0 && !settings.showResumeDialog) {
        void startPlayback(progressTicks, longPress, app);
        return;
      }
      if (progressTicks > 0) {
        Alert.alert(
          t("item_card.resume_playback"),
          t("item_card.resume_playback_description"),
          [
            {
              text: t("common.cancel"),
              style: "cancel",
            },
            {
              text: t("item_card.play_from_start"),
              onPress: () => void startPlayback(0, longPress, app),
            },
            {
              text: t("item_card.continue_from", {
                time: formatDuration(progressTicks),
              }),
              onPress: () => void startPlayback(progressTicks, longPress, app),
              isPreferred: true,
            },
          ],
        );
        return;
      }

      void startPlayback(0, longPress, app);
    },
    [
      item,
      lightHapticFeedback,
      receiverPlaysItem,
      target,
      isOffline,
      startPlayback,
      t,
      settings.showResumeDialog,
    ],
  );

  const destination = resolvePlay({
    target,
    offline: isOffline,
    longPress: false,
  });

  // Never another app for what cannot go to one (Live TV, a SyncPlay group).
  const externalPlayerMode = isExternalPlayerSupported
    ? settings.externalPlayerMode
    : "off";
  const canAskPlayer =
    !inSyncPlayGroup && shouldUseExternalPlayer(externalPlayerMode, item, true);
  // "ask" asks on a tap that plays here. "askOnLongPress" and "external" ask on
  // a long press, for "external" the way back to Streamyfin and the chooser.
  const askPlayerOnTap =
    canAskPlayer &&
    externalPlayerMode === "ask" &&
    destination.where === "here";
  const askPlayerOnLongPress =
    canAskPlayer &&
    (externalPlayerMode === "askOnLongPress" ||
      externalPlayerMode === "external");
  // A target always has a long press: it offers this device.
  const hasLongPress = destination.where !== "here" || askPlayerOnLongPress;

  // The apps a play on this device can open in, Streamyfin first.
  const askPlayerApp = useCallback(
    (onPick: (app: PlayerApp) => void) => {
      const apps: PlayerApp[] = canAskPlayer
        ? ["streamyfin", "otherApp", "chooseApp"]
        : ["streamyfin"];
      const labels: Record<PlayerApp, string> = {
        streamyfin: t("player.play_here"),
        otherApp: t("player.play_in_other_app"),
        chooseApp: t("player.choose_app"),
      };
      showActionSheetWithOptions(
        {
          options: [...apps.map((app) => labels[app]), t("common.cancel")],
          cancelButtonIndex: apps.length,
        },
        (selectedIndex) => {
          const app =
            selectedIndex === undefined ? undefined : apps[selectedIndex];
          if (app) onPick(app);
        },
      );
    },
    [canAskPlayer, showActionSheetWithOptions, t],
  );

  const onPress = useCallback(() => {
    if (askPlayerOnTap) askPlayerApp((app) => play(false, app));
    else play(false);
  }, [askPlayerOnTap, askPlayerApp, play]);

  const onLongPress = useCallback(() => {
    if (hasLongPress) askPlayerApp((app) => play(true, app));
  }, [hasLongPress, askPlayerApp, play]);

  const targetLabel =
    destination.where === "target"
      ? t("player.play_on", { name: destination.name })
      : destination.where === "waitForTarget"
        ? t("player.connecting_to", { name: destination.name })
        : null;
  const downloadHere =
    destination.where === "here" && destination.reason === "download";

  const derivedTargetWidth = useDerivedValue(() => {
    if (!item?.RunTimeTicks) return 0;
    const userData = item.UserData;
    if (userData?.PlaybackPositionTicks) {
      return userData.PlaybackPositionTicks > 0
        ? Math.max(
            (userData.PlaybackPositionTicks / item.RunTimeTicks) * 100,
            MIN_PLAYBACK_WIDTH,
          )
        : 0;
    }
    return 0;
  }, [item]);

  useAnimatedReaction(
    () => derivedTargetWidth.value,
    (newWidth) => {
      targetWidth.value = newWidth;
      widthProgress.value = 0;
      widthProgress.value = withTiming(1, {
        duration: ANIMATION_DURATION,
        easing: Easing.bezier(0.7, 0, 0.3, 1.0),
      });
    },
    [item],
  );

  useAnimatedReaction(
    () => effectiveColors,
    (newColor) => {
      endColor.value = newColor;
      colorChangeProgress.value = 0;
      colorChangeProgress.value = withTiming(1, {
        duration: ANIMATION_DURATION,
        easing: Easing.bezier(0.9, 0, 0.31, 0.99),
      });
    },
    [effectiveColors],
  );

  useEffect(() => {
    const timeout_2 = setTimeout(() => {
      startColor.value = effectiveColors;
      startWidth.value = targetWidth.value;
    }, ANIMATION_DURATION);

    return () => {
      clearTimeout(timeout_2);
    };
  }, [effectiveColors, item]);

  /**
   * ANIMATED STYLES
   */
  const animatedAverageStyle = useAnimatedStyle(() => ({
    backgroundColor: interpolateColor(
      colorChangeProgress.value,
      [0, 1],
      [startColor.value.primary, endColor.value.primary],
    ),
  }));

  const animatedPrimaryStyle = useAnimatedStyle(() => ({
    backgroundColor: interpolateColor(
      colorChangeProgress.value,
      [0, 1],
      [startColor.value.primary, endColor.value.primary],
    ),
  }));

  const animatedWidthStyle = useAnimatedStyle(() => ({
    width: `${interpolate(
      widthProgress.value,
      [0, 1],
      [startWidth.value, targetWidth.value],
    )}%`,
  }));

  const animatedTextStyle = useAnimatedStyle(() => ({
    color: interpolateColor(
      colorChangeProgress.value,
      [0, 1],
      [startColor.value.text, endColor.value.text],
    ),
  }));

  return (
    <View className='flex-1'>
      <TouchableOpacity
        disabled={!item || !!disabled}
        accessibilityLabel={t("accessibility.play_button")}
        accessibilityHint={t("accessibility.play_hint")}
        // Where a press plays, for screen readers. Always a value: React Native Android clears the whole
        // content description, label included, once it turns undefined.
        accessibilityValue={{ text: targetLabel ?? "" }}
        accessibilityActions={
          hasLongPress
            ? [
                {
                  name: "longpress",
                  label: targetLabel
                    ? t("player.play_here")
                    : t("player.play_in_other_app"),
                },
              ]
            : undefined
        }
        onAccessibilityAction={(event) => {
          if (event.nativeEvent.actionName === "longpress") onLongPress();
        }}
        onPress={onPress}
        // Without one a held press is a press: a long press handler would take it and play nothing.
        onLongPress={hasLongPress ? onLongPress : undefined}
        className={"relative"}
      >
        <View className='absolute w-full h-full top-0 left-0 rounded-full z-10 overflow-hidden'>
          <Animated.View
            style={[
              animatedPrimaryStyle,
              animatedWidthStyle,
              {
                height: "100%",
              },
            ]}
          />
        </View>

        <Animated.View
          style={[animatedAverageStyle, { opacity: 0.5 }]}
          className='absolute w-full h-full top-0 left-0 rounded-full'
        />
        <View
          style={{
            borderWidth: 1,
            borderColor: effectiveColors.primary,
            borderStyle: "solid",
          }}
          className='flex flex-row items-center justify-center bg-transparent rounded-full z-20 h-12 w-full '
        >
          {/* Shrinks to the pill: a receiver's name can be long, and the glyphs stay beside it. */}
          <View
            className='flex flex-row items-center space-x-2 px-4'
            style={{ flexShrink: 1, maxWidth: "100%" }}
          >
            <Animated.Text
              numberOfLines={1}
              style={[animatedTextStyle, { fontWeight: "bold", flexShrink: 1 }]}
            >
              {targetLabel ?? (
                <>
                  {runtimeTicksToMinutes(
                    (item?.RunTimeTicks || 0) -
                      (item?.UserData?.PlaybackPositionTicks || 0),
                  )}
                  {(item?.UserData?.PlaybackPositionTicks || 0) > 0 && " left"}
                </>
              )}
            </Animated.Text>
            <Animated.Text style={animatedTextStyle}>
              <Ionicons name='play-circle' size={24} />
            </Animated.Text>
            {targetLabel && (
              <Animated.Text
                testID='play-button-cast'
                style={animatedTextStyle}
              >
                <Feather name='cast' size={22} />
              </Animated.Text>
            )}
            {/* In a group a play here is for everyone in it. Downloads stay
              solo, and a press for a target leaves the group alone, so
              both keep the plain button. */}
            {inSyncPlayGroup && !isOffline && !targetLabel && (
              <Animated.Text
                testID='play-button-syncplay'
                style={animatedTextStyle}
              >
                <Ionicons name='people' size={22} />
              </Animated.Text>
            )}
          </View>
        </View>
      </TouchableOpacity>
      {downloadHere && (
        <Text className='text-xs text-neutral-400 text-center mt-1'>
          {t("player.download_plays_here")}
        </Text>
      )}
    </View>
  );
};
