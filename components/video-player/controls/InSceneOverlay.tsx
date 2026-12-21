import { Ionicons } from "@expo/vector-icons";
import { type FC, memo, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Platform, StyleSheet, Text, View } from "react-native";
import type { SharedValue } from "react-native-reanimated";
import { Image } from "@/components/common/ServerImage";
import { useScaledTVTypography } from "@/constants/TVTypography";
import { useControlsSafeAreaInsets } from "@/hooks/useControlsSafeAreaInsets";
import { useSafeAreaInsets } from "@/hooks/useSafeAreaInsets";
import {
  IN_SCENE_IMAGE_SIZE,
  type InScenePerson,
  type InSceneTimeline,
  peopleInScene,
} from "@/utils/xray";
import { HEADER_LAYOUT } from "./constants";

interface InSceneOverlayProps {
  timeline: InSceneTimeline | null;
  /** The viewer's choice, from the menu. */
  visible: boolean;
  showControls: boolean;
  isPlaying: boolean;
  /** Playback position, in milliseconds. */
  progress: SharedValue<number>;
}

/**
 * Who is on screen, from the X-Ray plugin: top right, across from the
 * technical info, while the controls are up or playback is paused.
 */
export const InSceneOverlay: FC<InSceneOverlayProps> = memo(
  ({ timeline, visible, showControls, isPlaying, progress }) => {
    const { t } = useTranslation();
    const typography = useScaledTVTypography();
    const insets = useSafeAreaInsets();
    const safeInsets = useControlsSafeAreaInsets();
    const shown = visible && !!timeline && (showControls || !isPlaying);
    const [people, setPeople] = useState<InScenePerson[]>([]);

    // Once a second is enough: scenes last seconds, and the list keeps people
    // through short cutaways.
    useEffect(() => {
      if (!shown) return;
      const update = () =>
        setPeople(peopleInScene(timeline, progress.value / 1000));
      update();
      const timer = setInterval(update, 1000);
      return () => clearInterval(timer);
    }, [shown, timeline, progress]);

    if (!shown) return null;

    const containerStyle = Platform.isTV
      ? {
          top: Math.max(insets.top, 48) + 20,
          right: Math.max(insets.right, 48) + 20,
        }
      : {
          top: safeInsets.top + HEADER_LAYOUT.CONTAINER_PADDING + 52,
          right: safeInsets.right + HEADER_LAYOUT.CONTAINER_PADDING + 20,
        };
    const nameStyle = Platform.isTV
      ? [styles.name, { fontSize: typography.body }]
      : styles.name;
    const roleStyle = Platform.isTV
      ? [styles.role, { fontSize: typography.callout }]
      : styles.role;
    const titleStyle = Platform.isTV
      ? [styles.title, { fontSize: typography.callout }]
      : styles.title;
    const imageSize = Platform.isTV
      ? IN_SCENE_IMAGE_SIZE * 1.5
      : IN_SCENE_IMAGE_SIZE;

    return (
      <View style={[styles.container, containerStyle]} pointerEvents='none'>
        <View style={Platform.isTV ? styles.boxTV : styles.box}>
          <Text style={titleStyle}>{t("player.menu.in_scene")}</Text>
          {people.length === 0 ? (
            <Text style={roleStyle}>{t("player.no_one_in_scene")}</Text>
          ) : (
            people.map((person, index) => (
              <View key={`${index}-${person.name}`} style={styles.row}>
                <View
                  style={[
                    styles.headshot,
                    {
                      width: imageSize,
                      height: imageSize,
                      borderRadius: imageSize / 2,
                    },
                  ]}
                >
                  <Ionicons
                    name='person'
                    size={imageSize / 2}
                    color='rgba(255,255,255,0.6)'
                  />
                  {person.imageUrl && (
                    <Image
                      source={person.imageUrl}
                      style={StyleSheet.absoluteFill}
                      contentFit='cover'
                    />
                  )}
                </View>
                <View style={styles.text}>
                  <Text style={nameStyle} numberOfLines={1}>
                    {person.name}
                  </Text>
                  {person.role && (
                    <Text style={roleStyle} numberOfLines={1}>
                      {person.role}
                    </Text>
                  )}
                </View>
              </View>
            ))
          )}
        </View>
      </View>
    );
  },
);

InSceneOverlay.displayName = "InSceneOverlay";

const styles = StyleSheet.create({
  container: {
    position: "absolute",
    zIndex: 15,
  },
  box: {
    backgroundColor: "rgba(0, 0, 0, 0.5)",
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 8,
    gap: 8,
    maxWidth: 260,
  },
  boxTV: {
    backgroundColor: "rgba(0, 0, 0, 0.6)",
    borderRadius: 12,
    paddingHorizontal: 20,
    paddingVertical: 16,
    gap: 12,
    maxWidth: 420,
  },
  title: {
    color: "rgba(255, 255, 255, 0.6)",
    fontSize: 12,
    fontWeight: "600",
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
  },
  headshot: {
    overflow: "hidden",
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "rgba(255, 255, 255, 0.15)",
  },
  text: {
    marginLeft: 8,
    flexShrink: 1,
  },
  name: {
    color: "white",
    fontSize: 13,
    fontWeight: "600",
  },
  role: {
    color: "rgba(255, 255, 255, 0.6)",
    fontSize: 11,
  },
});
