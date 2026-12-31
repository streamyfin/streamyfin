import { Asset } from "expo-asset";
import React, { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  ActivityIndicator,
  PixelRatio,
  Platform,
  StyleSheet,
  TouchableOpacity,
  useWindowDimensions,
  View,
} from "react-native";
import { Text } from "@/components/common/Text";
import { Colors } from "@/constants/Colors";
import { MpvPlayerView } from "@/modules/mpv-player";
import type { MpvPlayerViewRef } from "@/modules/mpv-player/src/MpvPlayer.types";
import { useSettings } from "@/utils/atoms/settings";
import {
  getEffectiveSubtitleMarginY,
  getEffectiveSubtitleScale,
  hasCustomSubtitleStyle,
  SUBTITLE_PREVIEW_VIDEO_HEIGHT,
  SUBTITLE_PREVIEW_VIDEO_WIDTH,
} from "@/utils/subtitles";

// Required at module scope on purpose. Inside try/catch, Metro treats a
// require() as an optional dependency: when the file is missing at bundle time
// the build still passes and the failure only shows up on the device. Up here a
// missing sample video fails the bundle instead.
const SAMPLE_VIDEO = require("@/assets/sample_subtitled.mp4");

export const SubtitlePreview = React.memo(() => {
  const { t } = useTranslation();
  const { settings } = useSettings();
  const { width: windowWidth, height: windowHeight } = useWindowDimensions();
  const [assetUri, setAssetUri] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [assetError, setAssetError] = useState(false);
  // Counts the clip's starts: on Android it gives mpv up to a player and starts
  // again on a new mpv, which has none of the style set on the old one.
  const [playerStarts, setPlayerStarts] = useState(0);
  const playerRef = useRef<MpvPlayerViewRef>(null);

  const loadAsset = useCallback(async () => {
    setAssetError(false);
    setIsLoading(true);
    setPlayerStarts(0);
    try {
      const asset = Asset.fromModule(SAMPLE_VIDEO);
      await asset.downloadAsync();
      setAssetUri(asset.localUri || asset.uri);
      setIsLoading(false);
    } catch (error) {
      console.error("Failed to load subtitle preview asset:", error);
      setAssetError(true);
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    loadAsset();
  }, [loadAsset]);

  const applyStyle = useCallback(
    async (isCancelled: () => boolean) => {
      const player = playerRef.current;
      if (!player || playerStarts === 0) return;

      const rawOpacity = Number(settings.subtitleBackgroundOpacity ?? 60);
      const opacity = Math.min(
        Math.max(Number.isFinite(rawOpacity) ? rawOpacity : 60, 0),
        100,
      );
      const alpha = Math.round((opacity / 100) * 255)
        .toString(16)
        .padStart(2, "0")
        .toUpperCase();

      const effectiveScale = getEffectiveSubtitleScale(
        settings.subtitleSize ?? 1,
        SUBTITLE_PREVIEW_VIDEO_WIDTH,
        SUBTITLE_PREVIEW_VIDEO_HEIGHT,
        windowWidth * PixelRatio.get(),
        windowHeight * PixelRatio.get(),
      );

      const previewScaleMultiplier =
        Platform.OS === "ios" ? 1.25 : Platform.OS === "android" ? 1.1 : 1;
      const commands: Array<() => Promise<void>> = [
        () => player.setSubtitleScale(effectiveScale * previewScaleMultiplier),
        () =>
          player.setSubtitleStyle({
            color: settings.subtitleColor,
            font: settings.subtitleFont,
            background: settings.subtitleBackground ? `#${alpha}000000` : "",
            backgroundPadding: settings.subtitleBackgroundPadding ?? 8,
          }),
      ];

      const { subtitleMarginY, subtitleAlignX, subtitleAlignY } = settings;
      if (subtitleMarginY !== undefined) {
        commands.push(() =>
          player.setSubtitleMarginY(
            getEffectiveSubtitleMarginY(subtitleMarginY),
          ),
        );
      }
      if (subtitleAlignX !== undefined) {
        commands.push(() => player.setSubtitleAlignX(subtitleAlignX));
      }
      if (subtitleAlignY !== undefined) {
        commands.push(() => player.setSubtitleAlignY(subtitleAlignY));
      }

      commands.push(() =>
        player.setSubtitleAssOverride(
          hasCustomSubtitleStyle(settings) ? "force" : "no",
        ),
      );

      for (const command of commands) {
        if (isCancelled()) return;
        try {
          await command();
        } catch (error) {
          console.error("Failed to apply subtitle preview style:", error);
        }
      }
    },
    [settings, windowWidth, windowHeight, playerStarts, playerRef],
  );

  useEffect(() => {
    let cancelled = false;
    applyStyle(() => cancelled).catch((err: unknown) =>
      console.error("Failed to apply subtitle style:", err),
    );
    return () => {
      cancelled = true;
    };
  }, [applyStyle, assetUri]);

  if (isLoading) {
    return (
      <View style={styles.container}>
        <ActivityIndicator color={Colors.foreground} />
      </View>
    );
  }

  if (assetError) {
    return (
      <View style={[styles.container, styles.errorContainer]}>
        <Text style={styles.errorText}>
          {t("home.settings.subtitles.preview_load_error")}
        </Text>
        <TouchableOpacity
          onPress={() => {
            loadAsset();
          }}
          style={styles.retryButton}
        >
          <Text style={styles.retryText}>{t("retry")}</Text>
        </TouchableOpacity>
      </View>
    );
  }

  if (!assetUri) {
    return <View style={styles.container} />;
  }

  return (
    <View style={styles.container}>
      <MpvPlayerView
        ref={playerRef}
        style={styles.player}
        // A silent clip, not the user's media: no audio session, lock screen
        // or picture in picture, which stopped their music on iOS.
        backgroundPlayback={false}
        // Android: gives mpv up to a player opened over this screen.
        preview
        source={{
          url: assetUri,
          autoplay: true,
          initialSubtitleId: 1,
          loop: true,
        }}
        onTracksReady={() => {
          setPlayerStarts((starts) => starts + 1);
        }}
      />
    </View>
  );
});
SubtitlePreview.displayName = "SubtitlePreview";

const styles = StyleSheet.create({
  container: {
    width: "100%",
    aspectRatio: 16 / 9,
    backgroundColor: Colors.black,
    borderRadius: 8,
    overflow: "hidden",
    marginBottom: 16,
  },
  player: {
    flex: 1,
  },
  errorContainer: {
    justifyContent: "center",
    alignItems: "center",
    padding: 10,
  },
  errorText: {
    color: Colors.dangerLight,
    marginBottom: 10,
    fontSize: 14,
  },
  retryButton: {
    backgroundColor: Colors.surfaceHigh,
    paddingVertical: 6,
    paddingHorizontal: 16,
    borderRadius: 6,
  },
  retryText: {
    color: Colors.foreground,
    fontSize: 13,
    fontWeight: "600",
  },
});
