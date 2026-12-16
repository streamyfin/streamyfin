import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { useSegments } from "expo-router";
import { useAtomValue } from "jotai";
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ItemActionSheetHost } from "@/components/common/ItemActionSheetHost";
import {
  getItemNavigation,
  itemRouter,
} from "@/components/common/TouchableItemRouter";
import useRouter from "@/hooks/useAppRouter";
import { apiAtom } from "@/providers/JellyfinProvider";
import {
  buildItemCards,
  type CardData,
  type CardKind,
  findItemByCardId,
} from "./CardData";

type Options = {
  /** Media items — cards are built here, and presses navigate. */
  items?: BaseItemDto[];
  /** Prebuilt cards, for anything that isn't a `BaseItemDto`. */
  cards?: CardData[];
  kind: CardKind;
  /** Width the cards are drawn at, when it isn't the kind's own (items mode). */
  cardWidth?: number;
  useEpisodePoster?: boolean;
  /** Show a TV child's series name before its own name. */
  showParentTitle?: boolean;
  selectedId?: string | null;
  /** Replaces the default navigation (items mode). */
  onPressItem?: (item: BaseItemDto) => void;
  /** Press handler for `cards` mode. */
  onPressId?: (id: string) => void;
  /** Replaces the long-press action sheet (items mode). */
  onLongPressItem?: (item: BaseItemDto) => void;
  /** Long-press handler for `cards` mode. */
  onLongPressId?: (id: string) => void;
  /** Long press opens the played/favorite sheet (items mode). Default: off. */
  enableActionSheet?: boolean;
  /**
   * Adds "Remove from playlist" to the action sheet (items mode). The ordinal
   * says which of several entries of the same item was long-pressed.
   */
  onRemoveFromPlaylist?: (item: BaseItemDto, ordinal: number) => void;
};

/**
 * Everything a container of cards needs besides its layout: the cards
 * themselves, what a press means, and the long-press action sheet. Kept apart
 * from `CardRow` so another arrangement of the same cards gets all of it free.
 */
export function useItemCardBehavior({
  items,
  cards: providedCards,
  kind,
  cardWidth,
  useEpisodePoster = false,
  showParentTitle = false,
  selectedId,
  onPressItem,
  onPressId,
  onLongPressItem,
  onLongPressId,
  enableActionSheet = false,
  onRemoveFromPlaylist,
}: Options) {
  const api = useAtomValue(apiAtom);
  const router = useRouter();
  const segments = useSegments();
  const [actionSheetEntry, setActionSheetEntry] = useState<{
    item: BaseItemDto;
    ordinal: number;
  } | null>(null);

  const from = (segments as string[])[2] || "(home)";

  // Read through a ref so a paged list growing `items` does not hand every
  // memoized Card a new press handler.
  const itemsRef = useRef(items);
  useLayoutEffect(() => {
    itemsRef.current = items;
  }, [items]);

  const cards = useMemo(
    () =>
      providedCards ??
      buildItemCards(items ?? [], {
        api,
        kind,
        cardWidth,
        useEpisodePoster,
        showParentTitle,
        selectedId,
      }),
    [
      providedCards,
      items,
      api,
      kind,
      cardWidth,
      useEpisodePoster,
      showParentTitle,
      selectedId,
    ],
  );

  const handlePress = useCallback(
    (id: string) => {
      if (onPressId) {
        onPressId(id);
        return;
      }

      const item = findItemByCardId(itemsRef.current, id)?.item;
      if (!item) return;

      if (onPressItem) {
        onPressItem(item);
        return;
      }

      // Music libraries navigate via the explicit string route so the dynamic
      // [libraryId] param survives the nested navigator.
      if ("CollectionType" in item && item.CollectionType === "music") {
        router.push(itemRouter(item, from) as any);
        return;
      }

      router.push(getItemNavigation(item, from) as any);
    },
    [from, onPressId, onPressItem, router],
  );

  const handleLongPress = useCallback(
    (id: string) => {
      if (onLongPressId) {
        onLongPressId(id);
        return;
      }

      const entry = findItemByCardId(itemsRef.current, id);
      if (!entry) return;

      if (onLongPressItem) {
        onLongPressItem(entry.item);
        return;
      }

      setActionSheetEntry(entry);
    },
    [onLongPressId, onLongPressItem],
  );

  const closeActionSheet = useCallback(() => setActionSheetEntry(null), []);

  const removeSheetEntry = useMemo(() => {
    if (!onRemoveFromPlaylist || !actionSheetEntry) return undefined;
    const { ordinal } = actionSheetEntry;
    return (item: BaseItemDto) => onRemoveFromPlaylist(item, ordinal);
  }, [onRemoveFromPlaylist, actionSheetEntry]);

  // Only media items have a played/favorite state to act on — but a screen
  // that handles the long press itself always gets it.
  const allowLongPress =
    Boolean(onLongPressId) ||
    (Boolean(items) && (Boolean(onLongPressItem) || enableActionSheet));

  return {
    cards,
    handlePress,
    handleLongPress: allowLongPress ? handleLongPress : undefined,
    /** Mount alongside the cards; renders nothing until a long press. */
    actionSheet: actionSheetEntry ? (
      <ItemActionSheetHost
        key={`${actionSheetEntry.item.Id}#${actionSheetEntry.ordinal}`}
        item={actionSheetEntry.item}
        onClose={closeActionSheet}
        onRemoveFromPlaylist={removeSheetEntry}
      />
    ) : null,
  };
}
