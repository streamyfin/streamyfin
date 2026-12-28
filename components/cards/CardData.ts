import type { Api } from "@jellyfin/sdk";
import type {
  BaseItemDto,
  ImageOrientation,
} from "@jellyfin/sdk/lib/generated-client/models";
import { getItemProgressPercentage } from "@/components/common/ProgressBar";
import { MAX_CARD_IMAGE_WIDTH_PX } from "@/constants/Images";
import { SQUARE_ARTWORK_RATIO } from "@/constants/Values";
import { episodeCode } from "@/utils/episodeLabel";
import { getItemImageUrl } from "@/utils/jellyfin/image/getItemImageUrl";
import { toImagePixels } from "@/utils/jellyfin/image/imagePixels";
import { resolveItemImage } from "@/utils/jellyfin/image/resolveItemImage";
import { isLiveBroadcast } from "@/utils/jellyfin/media/isLiveBroadcast";

/** One card. Everything is prebuilt here; the card view is presentational. */
export type CardData = {
  /** Item id, handed back by the press handlers. */
  id: string;
  title: string;
  subtitle?: string | null;
  imageUrl?: string | null;
  /** Watch progress in 0...1. Draws the progress bar when > 0. */
  progress?: number;
  /** Unwatched movie or episode — draws the accent dot. */
  unwatched?: boolean;
  /** Episodes left on a series/box set — draws the count badge when > 0. */
  unplayedCount?: number;
  /**
   * Text for the corner pill when it isn't an unplayed count — the number of
   * downloaded episodes, say. Takes precedence over `unplayedCount`.
   */
  badgeLabel?: string | null;
  /**
   * A third line, after the subtitle — a runtime, a file size. Only a string
   * derivable from the item belongs here; anything that has to subscribe to
   * something is a slot the screen fills in.
   */
  detail?: string | null;
  /** A Live TV program broadcast live — draws the LIVE pill in the corner. */
  live?: boolean;
  /** Faded back because another card in the row is the current one. */
  dimmed?: boolean;
  /**
   * Overrides the kind's aspect ratio, for items whose artwork isn't the shape
   * the container expects — an album among posters, say.
   */
  aspectRatio?: number;
};

export type CardKind = "wide" | "portrait" | "rowWide";

/**
 * Per-item extras a screen hangs on a card. The card never knows what they
 * mean — it only reserves the space. Memoize these at the call site: a new
 * function identity re-renders every cell in the list.
 */
export type CardSlots = {
  /** Layer over the artwork: a play glyph, a status icon. */
  overlay?: (card: CardData) => React.ReactNode;
  /** The right-hand end of a list row: a download button, a menu. */
  trailing?: (card: CardData) => React.ReactNode;
  /** Below the metadata: an overview, a file size. */
  footer?: (card: CardData) => React.ReactNode;
};

/** Breathing room above/below the cards so their shadow isn't clipped. */
export const CARD_VERTICAL_PADDING = 6;

/**
 * Card geometry — the single source of truth for every kind of row, so a card
 * and the space reserved for it can never drift apart.
 */
export const CARD_LAYOUTS: Record<
  CardKind,
  {
    cardWidth: number;
    aspectRatio: number;
    cornerRadius: number;
    spacing: number;
    contentInset: number;
    frostFraction: number;
    verticalPadding: number;
    /**
     * Height in a row of artwork that isn't the kind's own shape, like an album
     * cover among posters. The kind's own height when left out.
     */
    otherArtworkHeight?: number;
  }
> = {
  // Landscape stills.
  wide: {
    cardWidth: 200,
    aspectRatio: 16 / 9,
    cornerRadius: 14,
    spacing: 10,
    contentInset: 16,
    frostFraction: 0.45,
    verticalPadding: CARD_VERTICAL_PADDING,
  },
  // Portrait posters. The title sits on the card, and a shallower frost covers
  // less of a tall poster.
  portrait: {
    cardWidth: 118,
    aspectRatio: 10 / 15,
    cornerRadius: 12,
    spacing: 10,
    contentInset: 16,
    frostFraction: 0.33,
    verticalPadding: CARD_VERTICAL_PADDING,
    // Lower than a poster's 177: a square that tall leaves room for only two.
    otherArtworkHeight: 150,
  },
  // The thumbnail on a list row, where the text sits beside the artwork
  // rather than on it — so no frost band.
  rowWide: {
    cardWidth: 128,
    aspectRatio: 16 / 9,
    cornerRadius: 8,
    spacing: 12,
    contentInset: 16,
    frostFraction: 0,
    verticalPadding: 0,
  },
};

/** Height a card gets in a row, by the shape of its artwork. */
export const rowCardHeight = (kind: CardKind, artworkRatio?: number) => {
  const { cardWidth, aspectRatio, otherArtworkHeight } = CARD_LAYOUTS[kind];
  const ownHeight = cardWidth / aspectRatio;
  return artworkRatio === undefined
    ? ownHeight
    : (otherArtworkHeight ?? ownHeight);
};

/**
 * Width a card gets in a row, which is what its height leaves it. A grid does
 * the opposite: its columns fix the width.
 */
export const rowCardWidth = (kind: CardKind, artworkRatio?: number) =>
  artworkRatio === undefined
    ? CARD_LAYOUTS[kind].cardWidth
    : rowCardHeight(kind, artworkRatio) * artworkRatio;

/** Height a row of these cards occupies, shadow padding included. */
export const cardRowHeight = (kind: CardKind, cards: CardData[]) =>
  Math.max(...cards.map((card) => rowCardHeight(kind, card.aspectRatio))) +
  CARD_LAYOUTS[kind].verticalPadding * 2;

/** Where each card starts in a row, measured from the first one. */
export const rowCardOffsets = (kind: CardKind, cards: CardData[]) => {
  const { spacing } = CARD_LAYOUTS[kind];
  let next = 0;
  return cards.map((card) => {
    const offset = next;
    next += rowCardWidth(kind, card.aspectRatio) + spacing;
    return offset;
  });
};

/**
 * The width, in physical pixels, to request artwork for: the card's own, held
 * to the widest card artwork the app asks for. Converted once per build, not
 * once per card: a library grid rebuilds every card on every page it loads.
 */
const cardImageWidth = (cardWidth: number) =>
  Math.min(toImagePixels(cardWidth), MAX_CARD_IMAGE_WIDTH_PX);

/**
 * The second line under a title: which episode this is, or when it came out.
 * Exported so anything building cards outside `buildItemCards` — the offline
 * downloads, say — labels an item the same way.
 *
 * @param episodeLabel Text shown after an episode number. Defaults to its series.
 */
export const cardSubtitle = (
  item: BaseItemDto,
  episodeLabel?: string,
): string | null => {
  if (item.Type === "Episode") {
    return [episodeCode(item, ":"), episodeLabel ?? item.SeriesName]
      .filter(Boolean)
      .join(" - ");
  }
  return item.ProductionYear ? String(item.ProductionYear) : null;
};

const isMovieOrEpisode = (item: BaseItemDto) =>
  item.Type === "Movie" || item.Type === "Episode";
const isAggregate = (item: BaseItemDto) =>
  item.Type === "Series" || item.Type === "BoxSet";

/** Anything that holds other items rather than being watchable itself. */
const isContainer = (item: BaseItemDto) =>
  item.Type === "Series" ||
  item.Type === "Season" ||
  item.Type === "BoxSet" ||
  item.Type === "Playlist" ||
  item.Type === "Folder" ||
  item.Type === "CollectionFolder" ||
  item.Type === "UserView" ||
  item.Type === "MusicAlbum" ||
  item.Type === "MusicArtist";

/**
 * Watch progress in 0...1, or 0 for anything that isn't a single watchable
 * thing. A container's PlayedPercentage describes some episode inside it, so a
 * bar across a series card would be claiming something it can't know — how far
 * through the series you are. The unplayed-episode badge says that instead.
 */
export const itemProgressFraction = (item: BaseItemDto): number =>
  isContainer(item) ? 0 : getItemProgressPercentage(item) / 100;

/**
 * Only these have a poster; an episode borrows its series', and a person has a
 * portrait headshot. Everything else a library can hold — albums, artists,
 * playlists, folders — has square artwork, and stretching it to 10:15 would
 * crop the cover.
 */
export const hasPortraitArtwork = (type: BaseItemDto["Type"]) =>
  type === "Movie" ||
  type === "Series" ||
  type === "Season" ||
  type === "BoxSet" ||
  type === "Episode" ||
  type === "Person";

/** Turned a quarter: the server measures these before it turns them upright. */
const SIDEWAYS: readonly ImageOrientation[] = [
  "LeftTop",
  "RightTop",
  "RightBottom",
  "LeftBottom",
];

/**
 * The shape of a photo, or an album of them, in a landscape row, which would
 * cut most of a portrait one off. Its own between a square and the row's:
 * narrower than a square leaves no room for the title.
 */
const photoRatio = (item: BaseItemDto, rowRatio: number) => {
  const measured = item.PrimaryImageAspectRatio;
  if ((item.Type !== "Photo" && item.Type !== "PhotoAlbum") || !measured) {
    return undefined;
  }
  // The server measures the Primary image, and an album can show another.
  if (resolveItemImage(item, "wide")?.type !== "Primary") return undefined;
  const isSideways =
    item.ImageOrientation != null && SIDEWAYS.includes(item.ImageOrientation);
  const ratio = isSideways ? 1 / measured : measured;
  return Math.min(Math.max(ratio, SQUARE_ARTWORK_RATIO), rowRatio);
};

/** Returns parent-first labels for latest season and episode cards. */
const latestCardText = (item: BaseItemDto) => {
  if (!item.SeriesName) return null;
  if (item.Type === "Season") {
    return { title: item.SeriesName, subtitle: item.Name };
  }
  if (item.Type !== "Episode") return null;

  return {
    title: item.SeriesName,
    subtitle: cardSubtitle(item, item.Name ?? ""),
  };
};

type BuildOptions = {
  api?: Api | null;
  kind: CardKind;
  /**
   * Width the cards are drawn at, in layout points, which sizes the artwork
   * request. Defaults to the width each card gets in a row; a grid passes its
   * column width.
   */
  cardWidth?: number;
  /** Prefer the episode's own still over the series thumbnail. */
  useEpisodePoster?: boolean;
  /** Show a TV child's series name before its own name, as Jellyfin Web does. */
  showParentTitle?: boolean;
  /** Item to keep at full opacity; every other card is faded back. */
  selectedId?: string | null;
};

/**
 * `BaseItemDto` → card. The one place the labels, image selection and badge
 * rules live, so every row says the same thing about the same item.
 */
export function buildItemCards(
  items: BaseItemDto[],
  {
    api,
    kind,
    cardWidth,
    useEpisodePoster = false,
    showParentTitle = false,
    selectedId,
  }: BuildOptions,
): CardData[] {
  if (!api) return [];

  const layout = CARD_LAYOUTS[kind];
  const imageWidth = cardImageWidth(cardWidth ?? layout.cardWidth);
  const squareImageWidth = cardImageWidth(
    cardWidth ?? rowCardWidth(kind, SQUARE_ARTWORK_RATIO),
  );
  const imageHeight = imageWidth / layout.aspectRatio;

  return items.flatMap((item) => {
    if (!item.Id) return [];

    const parentFirstText = showParentTitle ? latestCardText(item) : null;
    const title = parentFirstText?.title ?? item.Name ?? "";
    const subtitle = parentFirstText
      ? parentFirstText.subtitle
      : cardSubtitle(item);

    // Only portrait rows and grids mix in items without a poster.
    const isSquare = kind === "portrait" && !hasPortraitArtwork(item.Type);
    const aspectRatio = isSquare
      ? SQUARE_ARTWORK_RATIO
      : kind === "wide"
        ? photoRatio(item, layout.aspectRatio)
        : undefined;

    const unplayed = item.UserData?.UnplayedItemCount ?? 0;
    const imageUrl =
      kind === "portrait"
        ? getItemImageUrl(api, item, "poster", {
            width: isSquare ? squareImageWidth : imageWidth,
            pixels: true,
          })
        : getItemImageUrl(api, item, "wide", {
            preferEpisodeImage: useEpisodePoster,
            width: imageWidth,
            height: imageHeight,
            pixels: true,
          });

    const progress = itemProgressFraction(item);
    // Strict === false: items without UserData (unknown state) get no dot.
    const unwatched = isMovieOrEpisode(item) && item.UserData?.Played === false;
    const unplayedCount =
      isAggregate(item) && !item.UserData?.Played ? unplayed : 0;
    const dimmed = selectedId != null && item.Id !== selectedId;

    return [
      {
        id: item.Id,
        title,
        subtitle,
        imageUrl,
        progress,
        unwatched,
        unplayedCount,
        live: isLiveBroadcast(item),
        dimmed,
        aspectRatio,
      },
    ];
  });
}
