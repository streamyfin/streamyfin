import { Ionicons } from "@expo/vector-icons";
import { type FC, memo, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Platform,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
} from "react-native";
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
    // Tablets get the larger panel: the phone sizes read too small there.
    const { width, height } = useWindowDimensions();
    const tablet = !Platform.isTV && Math.min(width, height) >= 600;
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
      : tablet
        ? [styles.name, styles.nameTablet]
        : styles.name;
    const roleStyle = Platform.isTV
      ? [styles.role, { fontSize: typography.callout }]
      : tablet
        ? [styles.role, styles.roleTablet]
        : styles.role;
    const titleStyle = Platform.isTV
      ? [styles.title, { fontSize: typography.callout }]
      : tablet
        ? [styles.title, styles.titleTablet]
        : styles.title;
    const imageSize = Platform.isTV
      ? IN_SCENE_IMAGE_SIZE * 1.5
      : tablet
        ? IN_SCENE_IMAGE_SIZE * 1.3
        : IN_SCENE_IMAGE_SIZE;
    const boxStyle = Platform.isTV
      ? styles.boxTV
      : tablet
        ? styles.boxTablet
        : styles.box;

    return (
      <View style={[styles.container, containerStyle]} pointerEvents='none'>
        <View style={boxStyle}>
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
                <View style={[styles.text, tablet && styles.textTablet]}>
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
  boxTablet: {
    backgroundColor: "rgba(0, 0, 0, 0.5)",
    borderRadius: 12,
    paddingHorizontal: 16,
    paddingVertical: 12,
    gap: 12,
    maxWidth: 380,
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
  textTablet: {
    marginLeft: 12,
  },
  name: {
    color: "white",
    fontSize: 13,
    fontWeight: "600",
  },
  nameTablet: {
    fontSize: 17,
  },
  role: {
    color: "rgba(255, 255, 255, 0.6)",
    fontSize: 11,
  },
  roleTablet: {
    fontSize: 14,
  },
  titleTablet: {
    fontSize: 14,
  },
});
