import { Ionicons, MaterialCommunityIcons } from "@expo/vector-icons";
import { LinearGradient } from "expo-linear-gradient";
import { memo, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import {
  ActivityIndicator,
  StyleSheet,
  TouchableOpacity,
  View,
} from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import { Text } from "@/components/common/Text";
import { ArtworkImage } from "@/components/music/ArtworkImage";
import { MiniPlayerProgress } from "@/components/music/MiniPlayerProgress";
import {
  MINI_PLAYER_ARTWORK_RADIUS,
  MINI_PLAYER_ARTWORK_SIZE,
  MINI_PLAYER_BUTTON_SIZE,
  MINI_PLAYER_CLOSE_ARTWORK_MARGIN,
  MINI_PLAYER_CLOSE_GAP,
  MINI_PLAYER_CLOSE_PADDING_LEFT,
  MINI_PLAYER_GAP,
  MINI_PLAYER_MAX_FONT_SCALE,
  MINI_PLAYER_PADDING_LEFT,
  MINI_PLAYER_PADDING_RIGHT,
  MINI_PLAYER_POSTER_RADIUS,
  MINI_PLAYER_POSTER_WIDTH,
  MINI_PLAYER_ROW_HEIGHT,
  MINI_PLAYER_SWIPE_DISTANCE,
  MINI_PLAYER_SWIPE_VELOCITY,
} from "@/constants/MiniPlayer";
import {
  type MiniPlayerView,
  useMiniPlayerSource,
} from "@/hooks/useMiniPlayerSource";
import { useMiniPlayerTint } from "@/hooks/useMiniPlayerTint";
import { useSafeAreaInsets } from "@/hooks/useSafeAreaInsets";
import { useSpokenPlaying } from "@/hooks/useSpokenPlaying";

/** Ionicons draws its cross in half of its box: 13 points of ink. */
const CLOSE_GLYPH_SIZE = 26;

const PLACEHOLDERS = {
  book: "book",
  music: "musical-note",
  remoteVideo: "film",
} as const;

/** The bar over the tabs. It fills the box `MiniPlayerTabContent` gives it. */
export function MiniPlayerBar({
  rowHeight = MINI_PLAYER_ROW_HEIGHT,
}: {
  rowHeight?: number;
}) {
  const view = useMiniPlayerSource();
  return view ? <Bar view={view} rowHeight={rowHeight} /> : null;
}

// Memoized: the players' contexts change with the position, each second, and
// the view does not.
const Bar = memo((props: { view: MiniPlayerView; rowHeight: number }) => {
  const { view, rowHeight } = props;
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const { showsClose } = view;
  const tint = useMiniPlayerTint(view.imageUrl, view.imageHeaders);

  // The bar is docked, so it does not follow the finger.
  const swipe = Gesture.Pan()
    .runOnJS(true)
    .activeOffsetY([-15, 15])
    .onEnd(({ translationY, velocityY }) => {
      if (
        translationY < -MINI_PLAYER_SWIPE_DISTANCE ||
        velocityY < -MINI_PLAYER_SWIPE_VELOCITY
      ) {
        view.open();
      } else if (
        view.swipeDownStops &&
        (translationY > MINI_PLAYER_SWIPE_DISTANCE ||
          velocityY > MINI_PLAYER_SWIPE_VELOCITY)
      ) {
        view.stop();
      }
    });

  return (
    <GestureDetector gesture={swipe}>
      <View style={styles.bar}>
        <LinearGradient
          testID='mini-player-surface'
          colors={[tint.top, tint.bottom]}
          style={StyleSheet.absoluteFill}
        />
        <MiniPlayerProgress kind={view.kind} />
        <View
          testID='mini-player-row'
          style={[
            styles.row,
            {
              height: rowHeight,
              gap: showsClose ? MINI_PLAYER_CLOSE_GAP : MINI_PLAYER_GAP,
              paddingLeft:
                insets.left +
                (showsClose
                  ? MINI_PLAYER_CLOSE_PADDING_LEFT
                  : MINI_PLAYER_PADDING_LEFT),
              paddingRight: MINI_PLAYER_PADDING_RIGHT + insets.right,
            },
          ]}
        >
          {showsClose ? (
            <BarButton label={t("player.stop_and_close")} onPress={view.stop}>
              <Ionicons
                name='close'
                size={CLOSE_GLYPH_SIZE}
                color='rgba(255, 255, 255, 0.66)'
              />
            </BarButton>
          ) : null}
          <Playing view={view} accent={tint.accent} />
          <Buttons view={view} />
        </View>
      </View>
    </GestureDetector>
  );
});

/** The artwork, the title and its line: one button, which opens the player. */
function Playing({ view, accent }: { view: MiniPlayerView; accent: string }) {
  const { title, imageUrl, onTv, tvName } = view;
  const tv = onTv ? tvName : null;
  const line = tv ?? view.line;
  const isFilm = view.kind === "remoteVideo";

  return (
    <TouchableOpacity
      onPress={view.open}
      activeOpacity={0.7}
      style={[
        styles.playing,
        // 8 of the row's gap and 4 of the artwork's own, as with 12 without it.
        view.showsClose && {
          gap: MINI_PLAYER_CLOSE_GAP + MINI_PLAYER_CLOSE_ARTWORK_MARGIN,
        },
      ]}
      accessibilityRole='button'
      accessibilityLabel={[title, line].filter(Boolean).join(", ")}
    >
      <View style={[styles.artwork, isFilm && styles.poster]}>
        {imageUrl ? (
          <ArtworkImage
            source={{ uri: imageUrl }}
            style={StyleSheet.absoluteFill}
            contentFit='cover'
            cachePolicy='memory-disk'
          />
        ) : (
          <Ionicons name={PLACEHOLDERS[view.kind]} size={20} color='#888' />
        )}
      </View>
      <View style={styles.texts}>
        <Text
          allowFontScaling
          maxFontSizeMultiplier={MINI_PLAYER_MAX_FONT_SCALE}
          numberOfLines={1}
          style={styles.title}
        >
          {title}
        </Text>
        {line ? (
          <View style={styles.lineRow}>
            {tv ? (
              <MaterialCommunityIcons
                name='cast-connected'
                size={14}
                color={accent}
              />
            ) : null}
            <Text
              allowFontScaling
              maxFontSizeMultiplier={MINI_PLAYER_MAX_FONT_SCALE}
              numberOfLines={1}
              style={[styles.line, tv && { color: accent, fontWeight: "600" }]}
            >
              {line}
            </Text>
          </View>
        ) : null}
      </View>
    </TouchableOpacity>
  );
}

function Buttons({ view }: { view: MiniPlayerView }) {
  const { t } = useTranslation();
  const { isPlaying, skipBackSeconds } = view;
  const { spoken, pauseAsked } = useSpokenPlaying(isPlaying);

  if (view.isLoading) {
    return (
      <View testID='mini-player-loading' style={styles.loader}>
        <ActivityIndicator size='small' color='white' />
      </View>
    );
  }

  return (
    <View style={styles.buttons}>
      <BarButton
        label={
          view.kind === "book"
            ? t(spoken ? "audiobooks.pause" : "audiobooks.play")
            : t(spoken ? "music.pause" : "music.play")
        }
        onPress={() => {
          if (isPlaying) pauseAsked();
          view.togglePlayPause();
        }}
      >
        <Ionicons name={isPlaying ? "pause" : "play"} size={26} color='white' />
      </BarButton>
      {view.secondButton === "skipBack" ? (
        <BarButton
          label={t("audiobooks.skip_back_seconds", {
            seconds: skipBackSeconds,
          })}
          onPress={view.pressSecond}
        >
          <MaterialCommunityIcons
            name={
              `rewind-${skipBackSeconds}` in MaterialCommunityIcons.glyphMap
                ? (`rewind-${skipBackSeconds}` as "rewind")
                : "rewind"
            }
            size={24}
            color='white'
          />
        </BarButton>
      ) : (
        <BarButton label={t("music.next_track")} onPress={view.pressSecond}>
          <Ionicons name='play-forward' size={22} color='white' />
        </BarButton>
      )}
    </View>
  );
}

function BarButton({
  label,
  onPress,
  children,
}: {
  label: string;
  onPress: () => void;
  children: ReactNode;
}) {
  return (
    <TouchableOpacity
      onPress={onPress}
      style={styles.button}
      accessibilityRole='button'
      accessibilityLabel={label}
    >
      {children}
    </TouchableOpacity>
  );
}

const styles = StyleSheet.create({
  bar: {
    flex: 1,
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
  },
  playing: {
    flex: 1,
    height: "100%",
    flexDirection: "row",
    alignItems: "center",
    gap: MINI_PLAYER_GAP,
  },
  artwork: {
    width: MINI_PLAYER_ARTWORK_SIZE,
    height: MINI_PLAYER_ARTWORK_SIZE,
    borderRadius: MINI_PLAYER_ARTWORK_RADIUS,
    overflow: "hidden",
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "rgba(255, 255, 255, 0.08)",
  },
  poster: {
    width: MINI_PLAYER_POSTER_WIDTH,
    borderRadius: MINI_PLAYER_POSTER_RADIUS,
  },
  texts: {
    flex: 1,
  },
  title: {
    fontSize: 15,
    lineHeight: 19,
    fontWeight: "600",
  },
  lineRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
  },
  line: {
    flexShrink: 1,
    fontSize: 13,
    lineHeight: 17,
    color: "rgba(255, 255, 255, 0.7)",
  },
  buttons: {
    height: "100%",
    flexDirection: "row",
  },
  button: {
    width: MINI_PLAYER_BUTTON_SIZE,
    // As tall as the row: iOS reads what starts higher first, and the cross
    // would come after the title.
    height: "100%",
    alignItems: "center",
    justifyContent: "center",
  },
  // As wide as both buttons, so the title does not move when they come back.
  loader: {
    width: 2 * MINI_PLAYER_BUTTON_SIZE,
    alignItems: "center",
  },
});
