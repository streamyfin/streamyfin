import { Ionicons } from "@expo/vector-icons";
import {
  BottomSheetFooter,
  type BottomSheetFooterProps,
  BottomSheetHandle,
  type BottomSheetHandleProps,
  type BottomSheetScrollViewMethods,
  type ScrollEventsHandlersHookType,
  useScrollEventsHandlersDefault,
} from "@gorhom/bottom-sheet";
import { type PrimitiveAtom, useAtom, useAtomValue } from "jotai";
import type React from "react";
import { useCallback, useRef } from "react";
import { useTranslation } from "react-i18next";
import { type StyleProp, StyleSheet, View, type ViewStyle } from "react-native";
import { TouchableOpacity } from "react-native-gesture-handler";
import { Button } from "@/components/Button";
import { SheetScrollView } from "@/components/common/SheetContent";
import { RowFrame, RowText } from "@/components/settings/rows/RowFrame";
import { Colors } from "@/constants/Colors";
import { SHEET_PADDING } from "@/constants/Values";
import { useSafeAreaInsets } from "@/hooks/useSafeAreaInsets";
import type { DownloadSeason } from "@/utils/downloads/seriesDownloadChoices";
import { seasonLabel } from "@/utils/seasonLabel";
import { sideInsetPadding } from "@/utils/sideInsetPadding";
import { SheetCard, SheetRow } from "./SheetRows";

/** The keys ticked in the list, which count once they are chosen. */
export type SeasonDraftAtom = PrimitiveAtom<string[]>;

/** The rows in sight above the season the list opens on, the last one cut to show there are more. */
const ROWS_ABOVE = 2.5;
/** The most of the list they take: one held sideways has no room for them all. */
const SHARE_ABOVE = 0.3;
const MARK_SIZE = 24;

/**
 * The library holds a list at its top while the sheet still moves, which it
 * does as this one opens: the season it opens on was scrolled away again. Its
 * own rules apply from the first drag on.
 */
const useHandlersOnceDragged: ScrollEventsHandlersHookType = (ref, offset) => {
  const handlers = useScrollEventsHandlersDefault(ref, offset);
  const { handleOnScroll, handleOnBeginDrag, handleOnMomentumEnd } = handlers;
  return {
    ...handlers,
    handleOnScroll: useCallback(
      (event, context: { isDragged?: boolean }) => {
        "worklet";
        if (context.isDragged) handleOnScroll?.(event, context as never);
        else offset.value = event.contentOffset.y;
      },
      [handleOnScroll, offset],
    ),
    handleOnBeginDrag: useCallback(
      (event, context: { isDragged?: boolean }) => {
        "worklet";
        context.isDragged = true;
        handleOnBeginDrag?.(event, context as never);
      },
      [handleOnBeginDrag],
    ),
    // iOS reports one at the end of a scrollTo too.
    handleOnMomentumEnd: useCallback(
      (event, context: { isDragged?: boolean }) => {
        "worklet";
        if (context.isDragged) handleOnMomentumEnd?.(event, context as never);
      },
      [handleOnMomentumEnd],
    ),
  };
};

interface Props {
  seasons: DownloadSeason[];
  draftAtom: SeasonDraftAtom;
  /** The season the list opens on. */
  current: string | undefined;
  isDownloaded: (id: string | undefined) => boolean;
  /** What of a season would come down: "20 episodes · 22 GB", or nothing. */
  detailOf: (season: DownloadSeason) => string;
  /** Whether there is something of it still to download. */
  hasLeft: (season: DownloadSeason) => boolean;
}

/** The seasons to tick, in the sheet's own place, scrolled to the one Play is on. */
export const DownloadSeasonList: React.FC<Props> = ({
  seasons,
  draftAtom,
  current,
  isDownloaded,
  detailOf,
  hasLeft,
}) => {
  const { t } = useTranslation();
  const [draft, setDraft] = useAtom(draftAtom);

  const list = useRef<BottomSheetScrollViewMethods>(null);
  const currentRow = useRef<{ y: number; height: number }>(undefined);
  const contentHeight = useRef(0);
  const viewport = useRef(0);
  const isPlaced = useRef(false);
  // The three come in any order: a sheet already at its full height keeps it,
  // and lays the list out once, before its rows are known.
  const showCurrent = () => {
    if (!viewport.current) return;
    // As high as its rows until the sheet has a height, with nowhere to scroll.
    const end = contentHeight.current - viewport.current;
    if (isPlaced.current || !currentRow.current || end <= 0) return;
    isPlaced.current = true;
    const { y, height } = currentRow.current;
    const above = Math.min(ROWS_ABOVE * height, SHARE_ABOVE * viewport.current);
    const top = Math.max(y - above, 0);
    list.current?.scrollTo({ y: Math.min(top, end), animated: false });
  };

  const toggle = (key: string) =>
    setDraft((keys) =>
      keys.includes(key) ? keys.filter((k) => k !== key) : [...keys, key],
    );

  return (
    <SheetScrollView
      ref={list}
      scrollEventsHandlersHook={useHandlersOnceDragged}
      enableFooterMarginAdjustment
      contentContainerStyle={styles.content}
      onLayout={({ nativeEvent: { layout } }) => {
        viewport.current = layout.height;
        showCurrent();
      }}
      onContentSizeChange={(_width: number, height: number) => {
        contentHeight.current = height;
        showCurrent();
      }}
    >
      <SheetCard>
        {seasons.map((season) => {
          const { key, items } = season;
          const [first] = items;
          const isOpen = hasLeft(season);
          const isTicked = isOpen && draft.includes(key);
          const title = seasonLabel(
            t,
            first.SeasonName,
            first.ParentIndexNumber,
          );
          const detail = isOpen
            ? detailOf(season)
            : items.every(({ Id }) => isDownloaded(Id))
              ? t("home.downloads.live_activity.completed")
              : t("home.downloads.live_activity.downloading");
          return (
            <SheetRow
              key={key}
              onLayout={
                key === current
                  ? ({ nativeEvent: { layout } }) => {
                      currentRow.current = layout;
                      showCurrent();
                    }
                  : undefined
              }
            >
              <RowFrame
                testID={`download-season-${key}`}
                pressTestID={`download-season-${key}-press`}
                title={title}
                description={detail}
                dimmed={!isOpen}
                disabled={!isOpen}
                onPress={() => toggle(key)}
                accessibilityRole='checkbox'
                accessibilityLabel={`${title}, ${detail}`}
                accessibilityState={{ checked: isTicked, disabled: !isOpen }}
                accessory={
                  <Ionicons
                    name={isTicked ? "checkmark-circle" : "ellipse-outline"}
                    size={MARK_SIZE}
                    color={
                      isTicked ? Colors.primary : Colors.foregroundDisabled
                    }
                  />
                }
              />
            </SheetRow>
          );
        })}
      </SheetCard>
    </SheetScrollView>
  );
};

/**
 * The way back and the title, under the sheet's handle: it stays in place as
 * the list scrolls. A sticky one was missing when the list opened scrolled.
 */
export const DownloadSeasonHeader: React.FC<
  BottomSheetHandleProps & {
    indicatorStyle: StyleProp<ViewStyle>;
    onBack: () => void;
  }
> = ({ onBack, ...handle }) => {
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  return (
    <>
      <BottomSheetHandle {...handle} />
      <View style={[styles.header, sideInsetPadding(insets, SHEET_PADDING)]}>
        <TouchableOpacity
          testID='download-seasons-back'
          accessibilityRole='button'
          accessibilityLabel={t("common.back")}
          onPress={onBack}
          hitSlop={8}
        >
          <View style={styles.back}>
            <Ionicons name='chevron-back' size={20} color={Colors.foreground} />
          </View>
        </TouchableOpacity>
        <RowText
          accessibilityRole='header'
          numberOfLines={1}
          style={styles.title}
        >
          {t("item_card.seasons")}
        </RowText>
        {/* As wide as the button, so that the title is in the middle. */}
        <View style={styles.beside} />
      </View>
    </>
  );
};

/** The button under the list, which stays in place as the list scrolls. */
export const DownloadSeasonFooter: React.FC<
  BottomSheetFooterProps & {
    draftAtom: SeasonDraftAtom;
    onChoose: () => void;
  }
> = ({ draftAtom, onChoose, ...props }) => {
  const { t } = useTranslation();
  const count = useAtomValue(draftAtom).length;
  const insets = useSafeAreaInsets();
  return (
    <BottomSheetFooter {...props}>
      <View
        style={[
          styles.footer,
          sideInsetPadding(insets, SHEET_PADDING),
          { paddingBottom: insets.bottom + SHEET_PADDING },
        ]}
      >
        <Button
          color='purple'
          textClassName='text-center'
          disabled={count === 0}
          onPress={onChoose}
        >
          {t("item_card.download.choose_seasons", { count })}
        </Button>
      </View>
    </BottomSheetFooter>
  );
};

const BACK_SIZE = 36;

const styles = StyleSheet.create({
  content: { paddingTop: 0, paddingBottom: SHEET_PADDING },
  header: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingTop: 8,
    paddingBottom: 14,
  },
  back: {
    width: BACK_SIZE,
    height: BACK_SIZE,
    borderRadius: BACK_SIZE / 2,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: Colors.surfaceHigh,
  },
  beside: { width: BACK_SIZE },
  title: { flex: 1, fontSize: 17, fontWeight: "600", textAlign: "center" },
  footer: { backgroundColor: Colors.surface, paddingTop: 12 },
});
