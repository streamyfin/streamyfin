import { Ionicons } from "@expo/vector-icons";
import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { useAtomValue } from "jotai";
import React, { useCallback, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Animated,
  Easing,
  Pressable,
  View,
  type ViewInstance,
  type ViewStyle,
} from "react-native";
import { ProgressBar } from "@/components/common/ProgressBar";
import { Image } from "@/components/common/ServerImage";
import { Text } from "@/components/common/Text";
import { WatchedIndicator } from "@/components/WatchedIndicator";
import { Colors } from "@/constants/Colors";
import { useScaledTVPosterSizes } from "@/constants/TVPosterSizes";
import { useScaledTVTypography } from "@/constants/TVTypography";
import { apiAtom } from "@/providers/JellyfinProvider";
import { episodeCode } from "@/utils/episodeLabel";
import { resolveItemImageUrl } from "@/utils/jellyfin/image/getItemImageUrl";
import { isLiveBroadcast } from "@/utils/jellyfin/media/isLiveBroadcast";
import { scaleSize } from "@/utils/scaleSize";
import { runtimeTicksToMinutes } from "@/utils/time";

export interface TVPosterCardProps {
  item: BaseItemDto;
  /** Poster orientation: vertical = 10:15 (portrait), horizontal = 16:9 (landscape) */
  orientation?: "vertical" | "horizontal";
  /** Show text below the poster (title, subtitle) - default: true */
  showText?: boolean;
  /** Show progress bar - default: true for items with progress */
  showProgress?: boolean;
  /** Show watched indicator - default: true */
  showWatchedIndicator?: boolean;
  /** Show the show name - default: false */
  displayShowName?: boolean;

  // Focus props
  hasTVPreferredFocus?: boolean;
  disabled?: boolean;
  /** When true, the item remains focusable even when disabled (for navigation purposes) */
  focusableWhenDisabled?: boolean;

  /** Shows a "Now Playing" badge on the card */
  isCurrent?: boolean;
  /** Show a play button overlay */
  showPlayButton?: boolean;

  // Handlers. Each is called with the card's item, so a list can give every
  // card the same function instead of a new closure per card, which would
  // re-render the memoized card on every render of its row.
  onPress: ((item: BaseItemDto) => void) | (() => void);
  onLongPress?: ((item: BaseItemDto) => void) | (() => void);
  onFocus?: ((item: BaseItemDto) => void) | (() => void);
  onBlur?: ((item: BaseItemDto) => void) | (() => void);

  /** Setter function for the ref (for focus guide destinations) */
  refSetter?: (ref: ViewInstance | null) => void;

  /** Custom width - overrides default based on orientation */
  width?: number;

  /** Optional pre-resolved callout size from a parent shelf so each card does
      not subscribe to settings hooks. */
  calloutFontSize?: number;

  /** Custom style for the outer container */
  style?: ViewStyle;

  /** Glow color for focus state */
  glowColor?: "white" | "purple";

  /** Scale amount for focus animation */
  scaleAmount?: number;

  /** Custom image URL getter - if not provided, uses smart URL logic */
  imageUrlGetter?: (item: BaseItemDto) => string | undefined;

  /** For horizontal episodes, prefer the episode's own image over the series thumb */
  preferEpisodeImage?: boolean;

  /** Drawn over the poster, such as Seerr's badges. */
  overlay?: React.ReactNode;

  /** Lines a film's or a series' name may take under the poster (default 3). */
  titleLines?: number;
}

const POSTER_IMAGE_STYLE = { width: "100%", height: "100%" } as const;

const DEFAULT_TITLE_LINES = 3;
/** The room a line of text takes, in font sizes, also in taller scripts. */
export const TV_LINE_HEIGHT = 1.3;

/**
 * The most room a portrait card takes, with its longest title and a line below
 * it. For a list that has to know how high its rows are before it draws them.
 */
export const tvPosterCardHeight = (width: number, fontSize: number): number =>
  Math.ceil(
    width * 1.5 +
      scaleSize(12) +
      2 * scaleSize(4) +
      (DEFAULT_TITLE_LINES + 1) * fontSize * TV_LINE_HEIGHT,
  );

/**
 * The artwork a card draws. Memoized so focus border and glow changes never
 * re-render ServerImage or useHeadersForUrl.
 */
const TVPosterArtwork = React.memo(
  ({
    itemId,
    imageUrl,
    blurhash,
  }: {
    itemId?: string;
    imageUrl: string;
    blurhash?: string;
  }) => {
    const source = useMemo(() => ({ uri: imageUrl }), [imageUrl]);
    const placeholder = useMemo(
      () => (blurhash ? { blurhash } : undefined),
      [blurhash],
    );
    return (
      <Image
        key={itemId}
        source={source}
        placeholder={placeholder}
        recyclingKey={itemId}
        cachePolicy='memory-disk'
        contentFit='cover'
        style={POSTER_IMAGE_STYLE}
      />
    );
  },
);

/**
 * TVPosterCard - Unified poster component for TV interface.
 *
 * Combines image rendering, focus handling, and text display into a single component.
 * Supports both portrait (10:15) and landscape (16:9) orientations.
 *
 * Features:
 * - Focus handling with scale animation and glow
 * - Progress bar and watched indicator
 * - Smart subtitle text based on item type
 * - "Now Playing" badge for current items
 */
const TVPosterCardContentComponent: React.FC<
  TVPosterCardProps & {
    resolvedWidth: number;
    resolvedCalloutFontSize: number;
  }
> = ({
  item,
  orientation = "vertical",
  showText = true,
  showProgress = true,
  showWatchedIndicator = true,
  displayShowName = false,
  hasTVPreferredFocus = false,
  disabled = false,
  focusableWhenDisabled = false,
  isCurrent = false,
  showPlayButton = false,
  onPress,
  onLongPress,
  onFocus: onFocusProp,
  onBlur: onBlurProp,
  refSetter,
  resolvedWidth,
  resolvedCalloutFontSize,
  style,
  glowColor = "white",
  scaleAmount = 1.05,
  imageUrlGetter,
  preferEpisodeImage = false,
  overlay,
  titleLines = DEFAULT_TITLE_LINES,
}) => {
  const api = useAtomValue(apiAtom);
  const { t } = useTranslation();

  const [focused, setFocused] = useState(false);
  const scale = useRef(new Animated.Value(1)).current;

  const width = resolvedWidth;

  const aspectRatio = orientation === "horizontal" ? 16 / 9 : 10 / 15;

  // The image the card draws, with the blurhash of that same image.
  const image = useMemo(() => {
    // A custom getter supplies a URL whose image the card cannot know.
    if (imageUrlGetter) {
      return { url: imageUrlGetter(item) ?? null, blurhash: undefined };
    }

    const resolved =
      orientation === "horizontal"
        ? resolveItemImageUrl(api, item, "wide", {
            width,
            height: width / aspectRatio,
            preferEpisodeImage,
          })
        : resolveItemImageUrl(api, item, "poster", { width });
    return { url: resolved?.url ?? null, blurhash: resolved?.ref.blurhash };
  }, [
    api,
    item,
    orientation,
    width,
    aspectRatio,
    imageUrlGetter,
    preferEpisodeImage,
  ]);
  const imageUrl = image.url;

  // Focus animation
  const animateTo = useCallback(
    (value: number) =>
      Animated.timing(scale, {
        toValue: value,
        duration: 150,
        easing: Easing.out(Easing.quad),
        useNativeDriver: true,
      }).start(),
    [scale],
  );

  const handlePress = useCallback(() => {
    onPress(item);
  }, [onPress, item]);

  const handleLongPress = useCallback(() => {
    onLongPress?.(item);
  }, [onLongPress, item]);

  const handleFocus = useCallback(() => {
    setFocused(true);
    animateTo(scaleAmount);
    onFocusProp?.(item);
  }, [animateTo, onFocusProp, item, scaleAmount]);

  const handleBlur = useCallback(() => {
    setFocused(false);
    animateTo(1);
    onBlurProp?.(item);
  }, [animateTo, onBlurProp, item]);

  const shadowColor = glowColor === "white" ? "#ffffff" : "#a855f7";

  // Text rendering helpers
  const renderSubtitle = () => {
    if (!showText) return null;

    // Episode: S#:E# • duration
    if (item.Type === "Episode") {
      const episodeLabel = episodeCode(item, ":");
      const duration = item.RunTimeTicks
        ? runtimeTicksToMinutes(item.RunTimeTicks)
        : null;
      const textColor = displayShowName ? "#9CA3AF" : "#FFFFFF";
      // When the show name is the title, the episode name takes the slot the
      // duration usually occupies. Gate on what is actually rendered, so an
      // item without RunTimeTicks does not silently drop its episode name.
      // Without a SeriesName the title already falls back to the episode name,
      // so drop the trailing copy rather than printing the same name twice.
      const episodeNameSlot = item.SeriesName ? item.Name : null;
      const trailingText = displayShowName ? episodeNameSlot : duration;

      return (
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            gap: scaleSize(8),
          }}
        >
          {!!episodeLabel && (
            <Text
              style={{
                fontSize: resolvedCalloutFontSize,
                color: textColor,
                fontWeight: "500",
              }}
            >
              {episodeLabel}
            </Text>
          )}
          {trailingText && (
            <>
              {!!episodeLabel && (
                <Text
                  style={{
                    fontSize: resolvedCalloutFontSize,
                    color: textColor,
                  }}
                >
                  •
                </Text>
              )}
              <Text
                numberOfLines={1}
                style={{
                  fontSize: resolvedCalloutFontSize,
                  color: textColor,
                  flexShrink: 1,
                }}
              >
                {trailingText}
              </Text>
            </>
          )}
        </View>
      );
    }

    // Program: channel name
    if (item.Type === "Program" && item.ChannelName) {
      return (
        <Text
          numberOfLines={1}
          style={{
            fontSize: resolvedCalloutFontSize,
            color: "#9CA3AF",
            marginTop: scaleSize(4),
          }}
        >
          {item.ChannelName}
        </Text>
      );
    }

    // MusicAlbum: artist
    if (item.Type === "MusicAlbum") {
      const artist = item.AlbumArtist || item.Artists?.join(", ");
      if (artist) {
        return (
          <Text
            numberOfLines={1}
            style={{
              fontSize: resolvedCalloutFontSize,
              color: "#9CA3AF",
              marginTop: scaleSize(4),
            }}
          >
            {artist}
          </Text>
        );
      }
    }

    // Audio: artist
    if (item.Type === "Audio") {
      const artist = item.Artists?.join(", ") || item.AlbumArtist;
      if (artist) {
        return (
          <Text
            numberOfLines={1}
            style={{
              fontSize: resolvedCalloutFontSize,
              color: "#9CA3AF",
              marginTop: scaleSize(4),
            }}
          >
            {artist}
          </Text>
        );
      }
    }

    // Playlist: track count
    if (item.Type === "Playlist" && item.ChildCount) {
      return (
        <Text
          style={{
            fontSize: resolvedCalloutFontSize,
            color: "#9CA3AF",
            marginTop: scaleSize(4),
          }}
        >
          {item.ChildCount} tracks
        </Text>
      );
    }

    // Default: production year
    if (item.ProductionYear) {
      return (
        <Text
          numberOfLines={1}
          style={{
            fontSize: resolvedCalloutFontSize,
            color: "#9CA3AF",
            marginTop: scaleSize(4),
          }}
        >
          {item.ProductionYear}
        </Text>
      );
    }

    return null;
  };

  // Now Playing badge component
  const NowPlayingBadge = isCurrent ? (
    <View
      style={{
        position: "absolute",
        top: scaleSize(12),
        left: scaleSize(12),
        backgroundColor: "#FFFFFF",
        borderRadius: scaleSize(8),
        flexDirection: "row",
        alignItems: "center",
        paddingHorizontal: scaleSize(12),
        paddingVertical: scaleSize(8),
        gap: scaleSize(6),
        zIndex: 10,
      }}
    >
      <Ionicons name='play' size={scaleSize(16)} color='#000000' />
      <Text
        style={{
          color: "#000000",
          fontSize: resolvedCalloutFontSize,
          fontWeight: "700",
        }}
      >
        {t("player.now_playing")}
      </Text>
    </View>
  ) : null;

  // A Live TV program broadcast live. Top right, where the watched state of
  // library items sits: a program has none.
  const LiveBadge = isLiveBroadcast(item) ? (
    <View
      style={{
        position: "absolute",
        top: scaleSize(12),
        right: scaleSize(12),
        backgroundColor: Colors.live,
        borderRadius: scaleSize(8),
        paddingHorizontal: scaleSize(12),
        paddingVertical: scaleSize(6),
        zIndex: 10,
      }}
    >
      <Text
        style={{
          color: "#FFFFFF",
          fontSize: resolvedCalloutFontSize,
          fontWeight: "700",
        }}
      >
        {t("player.live")}
      </Text>
    </View>
  ) : null;

  // Play button overlay component
  const PlayButtonOverlay = showPlayButton ? (
    <View
      style={{
        position: "absolute",
        top: 0,
        left: 0,
        right: 0,
        bottom: 0,
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      <Ionicons name='play-circle' size={scaleSize(56)} color='white' />
    </View>
  ) : null;

  // Render poster image
  const renderPosterImage = () => {
    // Empty placeholder when no URL
    if (!imageUrl) {
      return (
        <View
          style={{
            width,
            aspectRatio,
            borderRadius: scaleSize(24),
            backgroundColor: "#1a1a1a",
            borderWidth: scaleSize(2),
            borderColor: focused ? "#FFFFFF" : "transparent",
          }}
        >
          {overlay}
          {/* Here most of all: without artwork the badge is what says what
              the card is. */}
          {LiveBadge}
        </View>
      );
    }

    return (
      <View
        style={{
          position: "relative",
          width,
          aspectRatio,
          borderRadius: scaleSize(24),
          overflow: "hidden",
          backgroundColor: "#1a1a1a",
          borderWidth: scaleSize(2),
          borderColor: focused ? "#FFFFFF" : "transparent",
        }}
      >
        <TVPosterArtwork
          itemId={item.Id}
          imageUrl={imageUrl}
          blurhash={image.blurhash}
        />
        {PlayButtonOverlay}
        {NowPlayingBadge}
        {LiveBadge}
        {overlay}
        {showWatchedIndicator && <WatchedIndicator item={item} />}
        {showProgress && <ProgressBar item={item} />}
      </View>
    );
  };

  // Render title based on item type
  const renderTitle = () => {
    if (!showText) return null;

    // Episode: show episode name as title
    if (item.Type === "Episode") {
      // SeriesName is absent, or empty, on some episode payloads; keep a title
      // either way.
      const title = displayShowName ? item.SeriesName || item.Name : item.Name;
      return (
        <Text
          numberOfLines={displayShowName ? 1 : 2}
          style={{
            fontSize: resolvedCalloutFontSize,
            color: "#FFFFFF",
            marginTop: scaleSize(4),
            fontWeight: "500",
          }}
        >
          {title}
        </Text>
      );
    }

    // MusicArtist: centered text
    if (item.Type === "MusicArtist") {
      return (
        <Text
          numberOfLines={2}
          style={{
            fontSize: resolvedCalloutFontSize,
            color: "#FFFFFF",
            textAlign: "center",
          }}
        >
          {item.Name}
        </Text>
      );
    }

    // Default: show name
    return (
      <Text
        numberOfLines={titleLines}
        style={{
          fontSize: resolvedCalloutFontSize,
          color: "#FFFFFF",
          marginTop: scaleSize(4),
          fontWeight: "500",
        }}
      >
        {item.Name}
      </Text>
    );
  };

  return (
    <View
      style={[
        {
          width,
          opacity: isCurrent
            ? 0.75
            : disabled && !focusableWhenDisabled
              ? 0.5
              : 1,
        },
        style,
      ]}
    >
      <Pressable
        ref={refSetter}
        onPress={handlePress}
        onLongPress={onLongPress ? handleLongPress : undefined}
        onFocus={handleFocus}
        onBlur={handleBlur}
        hasTVPreferredFocus={hasTVPreferredFocus && !disabled}
        disabled={disabled && !focusableWhenDisabled}
        focusable={!disabled || focusableWhenDisabled}
      >
        <Animated.View
          style={{
            transform: [{ scale }],
            shadowColor,
            shadowOffset: { width: 0, height: 0 },
            shadowOpacity: focused ? 0.3 : 0,
            shadowRadius: focused ? scaleSize(12) : 0,
          }}
        >
          {renderPosterImage()}
        </Animated.View>
      </Pressable>

      {/* Text below poster */}
      {showText && (
        <View
          style={{ marginTop: scaleSize(12), paddingHorizontal: scaleSize(4) }}
        >
          {item.Type === "Episode" && !displayShowName ? (
            <>
              {renderSubtitle()}
              {renderTitle()}
            </>
          ) : (
            <>
              {renderTitle()}
              {renderSubtitle()}
            </>
          )}
        </View>
      )}
    </View>
  );
};

const TVPosterCardContent = React.memo(TVPosterCardContentComponent);

/** Resolves the settings-driven sizes for callers that did not pass them. */
const TVPosterCardWithDefaults: React.FC<TVPosterCardProps> = (props) => {
  const posterSizes = useScaledTVPosterSizes();
  const typography = useScaledTVTypography();
  const resolvedWidth =
    props.width ??
    (props.orientation === "horizontal"
      ? posterSizes.episode
      : posterSizes.poster);
  return (
    <TVPosterCardContent
      {...props}
      resolvedWidth={resolvedWidth}
      resolvedCalloutFontSize={props.calloutFontSize ?? typography.callout}
    />
  );
};

export const TVPosterCard: React.FC<TVPosterCardProps> = React.memo(
  (props: TVPosterCardProps) =>
    props.width !== undefined && props.calloutFontSize !== undefined ? (
      <TVPosterCardContent
        {...props}
        resolvedWidth={props.width}
        resolvedCalloutFontSize={props.calloutFontSize}
      />
    ) : (
      <TVPosterCardWithDefaults {...props} />
    ),
);
