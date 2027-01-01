import { Ionicons } from "@expo/vector-icons";
import type React from "react";
import { useCallback, useMemo, useRef } from "react";
import { type OpaqueColorValue, type ViewInstance } from "react-native";
import { TouchableOpacity, View } from "react-native-css/components";
import {
  DraxHandle,
  DraxProvider,
  SortableContainer,
  SortableItem,
  type SortableReorderEvent,
  useDraxContext,
  useSortableList,
} from "react-native-drax";
import { Text } from "@/components/common/Text";
import { ArtworkImage } from "@/components/music/ArtworkImage";
import { Colors } from "@/constants/Colors";

export interface QueueRow {
  /** Unique within the list, and stable while the row moves. */
  key: string;
  title: string;
  subtitle?: string;
  imageUrl?: string | null;
}

interface Props {
  rows: QueueRow[];
  currentIndex: number;
  /** Shown where a row has no image, and on the row that is playing. */
  icon: keyof typeof Ionicons.glyphMap;
  emptyText: string;
  /** Rows show but ignore presses: a request is pending or the list is stale. */
  disabled?: boolean;
  testID?: string;
  onPressRow: (index: number) => void;
  onRemoveRow: (index: number) => void;
  onMoveRow: (from: number, to: number) => void;
  /**
   * Whether a row is being dragged. The parent that scrolls has to stand
   * still meanwhile, or on iOS its own pan takes the drag.
   */
  onDragActiveChange?: (active: boolean) => void;
}

/**
 * A drag starts on the handle at once: the rest of a row stays free to
 * scroll the sheet around the list and to be pressed.
 */
const HANDLE_DRAG_DELAY_MS = 0;

// Module level: drax resets the rows whenever this changes, which during a
// drag throws back the rows it has moved.
const rowKey = (row: QueueRow) => row.key;

/**
 * drax maps the finger with the provider's screen position, measured when
 * the provider lays out only. In a sheet that scrolls, the provider moves
 * without a layout and a drag lands off by the distance scrolled, so a touch
 * on the handle measures it again, before the pan activates.
 *
 * The handle sits beside the row's touchable, not in it: the pan does not
 * take a tap, which would otherwise press the row.
 */
const QueueHandle: React.FC<{ color: string | OpaqueColorValue }> = ({
  color,
}) => {
  const { rootViewRef, rootOffsetSV } = useDraxContext();
  const measureRoot = useCallback(() => {
    rootViewRef.current?.measure((_x, _y, _width, _height, pageX, pageY) => {
      rootOffsetSV.value = { x: pageX, y: pageY };
    });
  }, [rootViewRef, rootOffsetSV]);

  return (
    <DraxHandle style={{ alignSelf: "stretch" }}>
      <View
        onTouchStart={measureRoot}
        className='flex-1 justify-center pl-4 pr-2'
      >
        <Ionicons name='reorder-three' size={20} color={color} />
      </View>
    </DraxHandle>
  );
};

/**
 * A queue, the SyncPlay one's: poster, title and subtitle, a drag handle to
 * reorder and a button to remove. The audio player's lists are native.
 *
 * It does not scroll: every row is laid out and the parent scrolls, so a swipe
 * on a row (off its handle) moves the parent, and the queue never hides what
 * comes after it.
 */
export const DraggableQueueList: React.FC<Props> = ({
  rows,
  currentIndex,
  icon,
  emptyText,
  disabled = false,
  testID,
  onPressRow,
  onRemoveRow,
  onMoveRow,
  onDragActiveChange,
}) => {
  const columnRef = useRef<ViewInstance>(null);
  const draggingRef = useRef(false);

  // Reported once per drag, from whichever end drax calls first.
  const setDragging = useCallback(
    (active: boolean) => {
      if (draggingRef.current === active) return;
      draggingRef.current = active;
      onDragActiveChange?.(active);
    },
    [onDragActiveChange],
  );
  const endDrag = useCallback(() => setDragging(false), [setDragging]);

  const sortable = useSortableList({
    data: rows,
    keyExtractor: rowKey,
    longPressDelay: HANDLE_DRAG_DELAY_MS,
    lockToMainAxis: true,
    onReorder: ({ fromIndex, toIndex }: SortableReorderEvent<QueueRow>) => {
      if (fromIndex !== toIndex) onMoveRow(fromIndex, toIndex);
    },
    onDragStart: () => setDragging(true),
    // The list hears only of a drop inside it; the dragged row's own end,
    // below, covers one outside.
    onDragEnd: endDrag,
  });

  // drax renders its own copy of the rows, which a drop the parent accepts
  // leaves in the old order (it moves them with transforms): a rendered row
  // finds its place in the queue by key, not by where drax renders it.
  const indexByKey = useMemo(
    () => new Map(rows.map((item, index) => [item.key, index])),
    [rows],
  );
  const currentKey = rows[currentIndex]?.key;
  const actionColor = disabled
    ? Colors.foregroundDisabled
    : Colors.foregroundMuted;

  const row = useCallback(
    (item: QueueRow, slot: number) => {
      const index = indexByKey.get(item.key) ?? -1;
      const isCurrent = item.key === currentKey;
      const isPast = index < currentIndex;

      return (
        <SortableItem
          sortable={sortable}
          index={slot}
          dragHandle
          draggable={!disabled}
          hoverDraggingStyle={{ backgroundColor: Colors.surfaceRaised }}
          onDragEnd={endDrag}
          onDragDrop={endDrag}
        >
          <View
            className='flex-row items-center'
            style={{
              opacity: isPast ? 0.5 : 1,
              backgroundColor: isCurrent
                ? Colors.primarySubtle
                : Colors.surfaceRaised,
            }}
          >
            <QueueHandle color={actionColor} />

            <TouchableOpacity
              testID={testID ? `${testID}-row-${item.key}` : undefined}
              onPress={() => index >= 0 && onPressRow(index)}
              disabled={disabled}
              className='flex-1 flex-row items-center py-3 pr-4'
            >
              <View className='rounded overflow-hidden bg-surface-high mr-3 w-10 h-[60px]'>
                {item.imageUrl ? (
                  // drax keys rows by their place: a row given another item keeps its poster until the new one loads.
                  <ArtworkImage
                    source={{ uri: item.imageUrl }}
                    style={{ width: "100%", height: "100%" }}
                    contentFit='cover'
                    cachePolicy='memory-disk'
                  />
                ) : (
                  <View className='flex-1 items-center justify-center'>
                    <Ionicons
                      name={icon}
                      size={16}
                      color={Colors.foregroundMuted}
                    />
                  </View>
                )}
              </View>

              <View className='flex-1 mr-2'>
                <Text
                  numberOfLines={1}
                  className={`text-base ${isCurrent ? "text-accent font-semibold" : "text-foreground"}`}
                >
                  {item.title}
                </Text>
                {!!item.subtitle && (
                  <Text
                    numberOfLines={1}
                    className='text-foreground-muted text-sm'
                  >
                    {item.subtitle}
                  </Text>
                )}
              </View>

              {isCurrent && (
                <Ionicons name={icon} size={16} color={Colors.accent} />
              )}

              <TouchableOpacity
                testID={testID ? `${testID}-remove-${item.key}` : undefined}
                onPress={() => index >= 0 && onRemoveRow(index)}
                disabled={disabled}
                hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
                className='p-2'
              >
                <Ionicons name='close' size={20} color={actionColor} />
              </TouchableOpacity>
            </TouchableOpacity>
          </View>
        </SortableItem>
      );
    },
    [
      sortable,
      indexByKey,
      currentKey,
      currentIndex,
      disabled,
      actionColor,
      icon,
      testID,
      onPressRow,
      onRemoveRow,
      endDrag,
    ],
  );

  return (
    <DraxProvider>
      <SortableContainer sortable={sortable} scrollRef={columnRef}>
        <View ref={columnRef} testID={testID}>
          {rows.length === 0 ? (
            <View className='items-center justify-center py-8'>
              <Text className='text-foreground-muted'>{emptyText}</Text>
            </View>
          ) : (
            sortable.data.map((item, index) => (
              <View key={sortable.stableKeyExtractor(item, index)}>
                {row(item, index)}
              </View>
            ))
          )}
        </View>
      </SortableContainer>
    </DraxProvider>
  );
};
