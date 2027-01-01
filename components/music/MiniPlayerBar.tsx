import { Ionicons, MaterialCommunityIcons } from "@expo/vector-icons";
import { LinearGradient } from "expo-linear-gradient";
import { memo, type ReactNode, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  ActivityIndicator,
  StyleSheet,
  TouchableOpacity,
  View,
} from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import Animated, {
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import { TargetIcon } from "@/components/cast/TargetIcon";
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
  MINI_PLAYER_TRACK_SWIPE_DISTANCE,
  MINI_PLAYER_TRACK_SWIPE_RESIST,
  MINI_PLAYER_TRACK_SWIPE_SETTLE_MS,
} from "@/constants/MiniPlayer";
import { PREVIOUS_RESTARTS_TRACK_AFTER_SECONDS } from "@/constants/Music";
import {
  type MiniPlayerTitle,
  type MiniPlayerView,
  useMiniPlayerSource,
} from "@/hooks/useMiniPlayerSource";
import { useMiniPlayerTint } from "@/hooks/useMiniPlayerTint";
import { useSafeAreaInsets } from "@/hooks/useSafeAreaInsets";
import { useSpokenPlaying } from "@/hooks/useSpokenPlaying";
import { audioSession } from "@/services/audio/AudioSession";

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
    .failOffsetX([-15, 15])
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

/** Where the finger goes: 1 to the right, -1 to the left. */
type Side = 1 | -1;
const sideOf = (move: number): Side => (move < 0 ? -1 : 1);

/** What the title shows from the start of a swipe until it stands still again. */
interface TitleSlide {
  leaving: MiniPlayerTitle;
  /** Null when no other track is on its way. */
  entering: MiniPlayerTitle | null;
  side: Side;
}

/**
 * The swipe on the title: to the right for the next track, to the left for the
 * one before, in every language. The title follows the finger, the other one
 * comes in behind it.
 */
function useTitleSwipe({ tracks, title, line }: MiniPlayerView) {
  // Written from JS, so never read back here: the drag keeps its own state.
  const offset = useSharedValue(0);
  const width = useRef(0);
  const drag = useRef<{
    leaving: MiniPlayerTitle;
    next: MiniPlayerTitle | null;
    previous: MiniPlayerTitle | null;
    side: Side | null;
  } | null>(null);
  const [slide, setSlide] = useState<TitleSlide | null>(null);

  // Once the still title is drawn, which does not read it.
  useEffect(() => {
    if (!slide) offset.set(0);
  }, [slide, offset]);

  const follow = (translationX: number) => {
    const held = drag.current;
    // Android starts at 0: the finger has not taken a side yet.
    if (!held || translationX === 0) return;
    const side = sideOf(translationX);
    if (side !== held.side) {
      held.side = side;
      setSlide({
        leaving: held.leaving,
        entering: side === 1 ? held.next : held.previous,
        side,
      });
    }
    const resists = side === 1 && !held.next;
    const moved = resists
      ? translationX / MINI_PLAYER_TRACK_SWIPE_RESIST
      : translationX;
    offset.set(Math.max(-width.current, Math.min(width.current, moved)));
  };

  // A new drag may have started while the last one's title was on its way.
  const endSlide = () => {
    if (!drag.current) setSlide(null);
  };
  const settle = (to: number) =>
    offset.set(
      withTiming(
        to,
        { duration: MINI_PLAYER_TRACK_SWIPE_SETTLE_MS },
        (finished) => {
          if (finished) runOnJS(endSlide)();
        },
      ),
    );

  const gesture = Gesture.Pan()
    .runOnJS(true)
    .activeOffsetX([-15, 15])
    .failOffsetY([-15, 15])
    .onStart(({ translationX }) => {
      // A book stays put, and the swipe is still not a press.
      if (!tracks) return;
      // Later than that, Previous starts the track again: no other one comes.
      const restarts =
        audioSession.getPosition() > PREVIOUS_RESTARTS_TRACK_AFTER_SECONDS;
      drag.current = {
        leaving: { title, line },
        next: tracks.nextTitle,
        previous: restarts ? null : tracks.previousTitle,
        side: null,
      };
      follow(translationX);
    })
    .onUpdate(({ translationX }) => follow(translationX))
    .onEnd(({ translationX, velocityX }, success) => {
      const held = drag.current;
      drag.current = null;
      if (!held) return;
      // A flick can be over before it is measured: its speed tells its side.
      const side = sideOf(translationX || velocityX);
      const counts =
        success &&
        (Math.abs(translationX) >= MINI_PLAYER_TRACK_SWIPE_DISTANCE ||
          velocityX * side >= MINI_PLAYER_SWIPE_VELOCITY);
      if (!tracks || !counts || (side === 1 && !held.next)) {
        settle(0);
        return;
      }
      settle(side * width.current);
      if (side === 1) tracks.next();
      else tracks.previous();
    });

  const slidingStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: offset.get() }],
  }));

  return {
    gesture,
    slide,
    slidingStyle,
    onWidth: (measured: number) => {
      width.current = measured;
    },
  };
}

/** The artwork, the title and its line: one button, which opens the player. */
function Playing({ view, accent }: { view: MiniPlayerView; accent: string }) {
  const { t } = useTranslation();
  const { title, imageUrl, onTv, tvName, tracks } = view;
  const tv = onTv ? tvName : null;
  const line = tv ?? view.line;
  const isFilm = view.kind === "remoteVideo";
  const { gesture, slide, slidingStyle, onWidth } = useTitleSwipe(view);

  return (
    <GestureDetector gesture={gesture}>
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
        // Emptied, not undefined: React Native Android keeps the old actions then.
        accessibilityActions={
          tracks
            ? [
                { name: "next", label: t("music.next_track") },
                { name: "previous", label: t("music.previous_track") },
              ]
            : []
        }
        onAccessibilityAction={({ nativeEvent: { actionName } }) => {
          if (actionName === "next") tracks?.next();
          else if (actionName === "previous") tracks?.previous();
        }}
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
        <View
          style={[styles.texts, slide && styles.textsSliding]}
          onLayout={({ nativeEvent }) => onWidth(nativeEvent.layout.width)}
        >
          {slide ? (
            <Animated.View style={slidingStyle}>
              <Titles {...slide.leaving} tv={tv} accent={accent} />
              {slide.entering ? (
                <View
                  style={[
                    styles.entering,
                    // Not `left`, which changes sides with the language.
                    {
                      transform: [
                        { translateX: slide.side === 1 ? "-100%" : "100%" },
                      ],
                    },
                  ]}
                >
                  <Titles {...slide.entering} tv={tv} accent={accent} />
                </View>
              ) : null}
            </Animated.View>
          ) : (
            <Titles title={title} line={view.line} tv={tv} accent={accent} />
          )}
        </View>
      </TouchableOpacity>
    </GestureDetector>
  );
}

/** A title and its line, which a TV's name takes. */
function Titles({
  title,
  line: ownLine,
  tv,
  accent,
}: MiniPlayerTitle & { tv: string | null; accent: string }) {
  const line = tv ?? ownLine;
  return (
    <>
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
            <TargetIcon size={14} color={accent}>
              <MaterialCommunityIcons
                name='cast-connected'
                size={14}
                color={accent}
              />
            </TargetIcon>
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
    </>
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
      {view.secondButton === "skipBack" && (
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
      )}
      {view.secondButton === "next" && (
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
  // As tall as the row, so only the sides cut what slides.
  textsSliding: {
    alignSelf: "stretch",
    justifyContent: "center",
    overflow: "hidden",
  },
  entering: {
    ...StyleSheet.absoluteFill,
    justifyContent: "center",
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
