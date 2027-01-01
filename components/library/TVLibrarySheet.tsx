import { BlurView } from "expo-blur";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  Animated,
  Easing,
  FlatList,
  StyleSheet,
  TVFocusGuideView,
  View,
  type ViewInstance,
} from "react-native";
import { Text } from "@/components/common/Text";
import { TVOptionCard } from "@/components/tv/TVOptionCard";
import { TV_PANEL_BACKING } from "@/constants/Colors";
import {
  useScaledTVTypography,
  useTVTextGrowth,
} from "@/constants/TVTypography";
import { useTVBackPress } from "@/hooks/useTVBackPress";
import type {
  TVLibrarySheetGroup,
  TVLibrarySheetOption,
  TVLibrarySheetState,
} from "@/utils/atoms/tvLibrarySheet";
import type { TVLibrarySheetPlacement } from "@/utils/library/librarySheet";
import { requestTVFocus } from "@/utils/requestTVFocus";
import { scaleSize } from "@/utils/scaleSize";
import { selectedFirst } from "@/utils/selectedFirst";

const SLIDE_DISTANCE = 200;
const PANEL_WIDTH = scaleSize(560);
const EDGE_PADDING = scaleSize(48);
const CARD_GAP = scaleSize(12);
const LIST_PADDING = scaleSize(20);
// Card sizes are for useTVTextGrowth(), so they grow with the text.
const OPTION_CARD = { width: 160, height: 75 };
// A group's card carries its label and what it is set to.
const GROUP_CARD = { width: 260, height: 96 };
// One letter fits at every text size. Grown, the alphabet would run off the
// panel, which does not scroll.
const COMPACT_SIZE = { width: scaleSize(72), height: scaleSize(64) };
const ROW_HEIGHT = 72;

type Card = {
  key: string;
  label: string;
  sublabel?: string;
  selected: boolean;
  onPress: () => void;
};

/**
 * The sheet shows either its groups or the options of the one that is open,
 * `opened` being those options in the order it opened with.
 */
type Level = {
  group: string | null;
  focusIndex: number;
  opened?: TVLibrarySheetOption[];
};

interface Props {
  sheet: NonNullable<TVLibrarySheetState>;
  placement: TVLibrarySheetPlacement;
  onClose: () => void;
  /** Draws this group's options alone, over the sheet that opened them. */
  list?: string;
  /** Opens a group's options over the sheet; without it they open inside. */
  onOpenList?: (group: string) => void;
}

const openLevel = (group: TVLibrarySheetGroup): Level => {
  // The letters are an alphabet to jump in, not a list to pick from.
  const opened = group.compact
    ? group.options
    : selectedFirst(group.options, ({ selected }) => selected);
  return {
    group: group.key,
    opened,
    focusIndex: Math.max(
      0,
      [...(group.settings ?? []), ...opened].findIndex((card) => card.selected),
    ),
  };
};

/**
 * The options as they are now, in the order the group opened with. The page
 * updates them after each pick, and no card may move or go under the focus: in
 * a set being built one that left the options stays, not selected, and a late
 * one goes last.
 */
const inOpeningOrder = (
  { options, multi }: TVLibrarySheetGroup,
  opened: TVLibrarySheetOption[] = [],
): TVLibrarySheetOption[] => {
  const late = new Map(options.map((option) => [option.value, option]));
  const kept = opened.flatMap((option) => {
    const current = late.get(option.value);
    late.delete(option.value);
    if (current) return [current];
    return multi ? [{ ...option, selected: false }] : [];
  });
  return [...kept, ...late.values()];
};

/**
 * The library page's filters, sort and letter jump, off the page. A sheet
 * with several groups lists them with what each is set to, and a group opens
 * in place, or in a route of its own on Apple TV (`onOpenList`, `list`); a
 * sheet with one group is that group's options straight away.
 */
export const TVLibrarySheet: React.FC<Props> = ({
  sheet,
  placement,
  onClose,
  list,
  onOpenList,
}) => {
  const { t } = useTranslation();
  const typography = useScaledTVTypography();
  const textGrowth = useTVTextGrowth();
  const onlyGroup =
    sheet.groups.length === 1
      ? sheet.groups[0]
      : sheet.groups.find((group) => group.key === list);
  const isSingleGroup = !!onlyGroup;

  const [level, setLevel] = useState<Level>(() =>
    onlyGroup ? openLevel(onlyGroup) : { group: null, focusIndex: 0 },
  );
  const openGroup = sheet.groups.find((group) => group.key === level.group);

  const overlayOpacity = useRef(new Animated.Value(0)).current;
  // A list lies over the sheet that opened it: it only fades in with its
  // route, in the same place and over the same backdrop.
  const slide = useRef(new Animated.Value(list ? 0 : SLIDE_DISTANCE)).current;
  useEffect(() => {
    Animated.parallel([
      Animated.timing(overlayOpacity, {
        toValue: 1,
        duration: 250,
        easing: Easing.out(Easing.quad),
        useNativeDriver: true,
      }),
      Animated.timing(slide, {
        toValue: 0,
        duration: 300,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: true,
      }),
    ]).start();
  }, [overlayOpacity, slide]);

  // The card the focus belongs on is asked for it by hand as well: a list
  // that swaps its content does not get its preferred focus honoured twice.
  const focusRef = useRef<ViewInstance>(null);
  useEffect(() => {
    const timer = setTimeout(() => requestTVFocus(focusRef.current), 150);
    return () => clearTimeout(timer);
  }, [level.group]);

  // Neither way of asking works in a modal route on tvOS, where the focus goes
  // to the first card it can. In a list's own route only the current pick can
  // take it, until it has.
  const [isFocusHeld, setIsFocusHeld] = useState(!!list);

  const backToGroups = (from: string) =>
    setLevel({
      group: null,
      focusIndex: Math.max(
        0,
        sheet.groups.findIndex((group) => group.key === from),
      ),
    });

  // Back steps out of a group first, and only then out of the sheet.
  useTVBackPress(() => {
    if (openGroup && !isSingleGroup) backToGroups(openGroup.key);
    else onClose();
    return true;
  }, [openGroup, isSingleGroup, onClose]);

  const select = (group: TVLibrarySheetGroup, apply: () => void) => {
    // Applied while the sheet is up: a page that re-renders after the focus
    // has gone back to it takes the focus with it.
    apply();
    if (group.multi) return;
    if (isSingleGroup) onClose();
    else backToGroups(group.key);
  };

  const cards: Card[] = openGroup
    ? [
        ...(openGroup.settings ?? []).map((setting) => ({
          key: `setting:${setting.key}`,
          label: setting.label,
          selected: setting.selected,
          onPress: () => select(openGroup, setting.onSelect),
        })),
        ...inOpeningOrder(openGroup, level.opened).map((option) => ({
          key: `option:${option.value}`,
          label: option.label,
          selected: option.selected,
          onPress: () =>
            select(openGroup, () => openGroup.onSelect(option.value)),
        })),
      ]
    : [
        ...sheet.groups.map((group, index) => ({
          key: group.key,
          label: group.label,
          sublabel: group.summary,
          selected: false,
          onPress: () => {
            if (!onOpenList) {
              setLevel(openLevel(group));
              return;
            }
            // The card the focus comes back to once the list is gone.
            setLevel({ group: null, focusIndex: index });
            onOpenList(group.key);
          },
        })),
        ...(sheet.onReset
          ? [
              {
                key: "reset",
                label: t("library.filters.reset"),
                selected: false,
                onPress: sheet.onReset,
              },
            ]
          : []),
      ];

  // The options can get shorter while the sheet is up: the index stays on a
  // card, or a list waiting for its focus would have none that can take it.
  const focusIndex = Math.max(0, Math.min(level.focusIndex, cards.length - 1));

  const isRight = placement === "right";
  const isCompact = !!openGroup?.compact;
  const scaled = (card: { width: number; height: number }) => ({
    width: scaleSize(card.width) * textGrowth,
    height: scaleSize(card.height) * textGrowth,
  });
  const size = isRight
    ? {
        width: PANEL_WIDTH - 2 * EDGE_PADDING,
        height:
          scaleSize(openGroup ? ROW_HEIGHT : GROUP_CARD.height) * textGrowth,
      }
    : openGroup
      ? scaled(OPTION_CARD)
      : scaled(GROUP_CARD);
  const title =
    openGroup && (list || !isSingleGroup)
      ? `${sheet.title} · ${openGroup.label}`
      : sheet.title;

  const renderCard = (card: Card, index: number, cardSize = size) => (
    <TVOptionCard
      key={card.key}
      ref={index === focusIndex ? focusRef : undefined}
      label={card.label}
      sublabel={card.sublabel}
      selected={card.selected}
      // A letter has no room beside it: its border marks the pick.
      showCheckmark={!isCompact}
      hasTVPreferredFocus={index === focusIndex}
      focusable={!isFocusHeld || index === focusIndex}
      onFocus={isFocusHeld ? () => setIsFocusHeld(false) : undefined}
      onPress={card.onPress}
      width={cardSize.width}
      height={cardSize.height}
    />
  );

  const step = (isRight ? size.height : size.width) + CARD_GAP;

  return (
    <Animated.View
      style={[
        styles.overlay,
        !list && styles.backdrop,
        isRight ? styles.overlayRight : styles.overlayBottom,
        { opacity: overlayOpacity },
      ]}
    >
      <Animated.View
        style={[
          isRight ? styles.panel : styles.sheet,
          {
            transform: [
              isRight ? { translateX: slide } : { translateY: slide },
            ],
          },
        ]}
      >
        <BlurView
          intensity={80}
          tint='dark'
          style={isRight ? styles.blurRight : styles.blurBottom}
        >
          <TVFocusGuideView
            autoFocus
            trapFocusUp
            trapFocusDown
            trapFocusLeft
            trapFocusRight
            style={[
              isRight ? styles.contentRight : styles.contentBottom,
              !!list && styles.contentOver,
            ]}
          >
            <Text style={[styles.title, { fontSize: typography.callout }]}>
              {title}
            </Text>
            {isCompact ? (
              <View key={level.group} style={styles.grid}>
                {cards.map((card, index) =>
                  renderCard(card, index, COMPACT_SIZE),
                )}
              </View>
            ) : (
              // On TV the list sits in a focus guide of its own that takes no
              // style and grows to its content, so a column had nothing to
              // scroll. Stretched across a row, it stops at the panel's height.
              // Over the groups it is as tall as their row, which would show above.
              <View
                style={
                  isRight
                    ? styles.column
                    : list
                      ? {
                          minHeight:
                            scaleSize(GROUP_CARD.height) * textGrowth +
                            2 * LIST_PADDING,
                        }
                      : null
                }
              >
                {/* Keyed by level, so each one mounts on the card it opens on.
                    Windowed: a language filter carries the server's whole list. */}
                <FlatList
                  key={level.group ?? "groups"}
                  horizontal={!isRight}
                  data={cards}
                  style={isRight ? undefined : styles.row}
                  contentContainerStyle={styles.listContent}
                  keyExtractor={(card) => card.key}
                  showsHorizontalScrollIndicator={false}
                  showsVerticalScrollIndicator={false}
                  // Android stops a focused card flush with the edge, which
                  // cuts what it grows by. The fade keeps it a gap away.
                  fadingEdgeLength={CARD_GAP}
                  // An open group starts at its top, where its picks are.
                  initialScrollIndex={openGroup ? 0 : focusIndex}
                  getItemLayout={(_, index) => ({
                    length: step,
                    offset: step * index,
                    index,
                  })}
                  // A generous buffer: the focus moves card by card, and one
                  // landing on a card not mounted yet drops to the overlay.
                  initialNumToRender={24}
                  windowSize={11}
                  removeClippedSubviews={false}
                  renderItem={({ item, index }) => renderCard(item, index)}
                />
              </View>
            )}
          </TVFocusGuideView>
        </BlurView>
      </Animated.View>
    </Animated.View>
  );
};

const styles = StyleSheet.create({
  overlay: { flex: 1 },
  backdrop: { backgroundColor: "rgba(0, 0, 0, 0.5)" },
  overlayBottom: { justifyContent: "flex-end" },
  overlayRight: { flexDirection: "row", justifyContent: "flex-end" },
  sheet: { width: "100%" },
  panel: { width: PANEL_WIDTH, height: "100%" },
  blurBottom: {
    borderTopLeftRadius: scaleSize(24),
    borderTopRightRadius: scaleSize(24),
    overflow: "hidden",
  },
  blurRight: {
    flex: 1,
    borderTopLeftRadius: scaleSize(24),
    borderBottomLeftRadius: scaleSize(24),
    overflow: "hidden",
  },
  contentBottom: {
    paddingTop: scaleSize(24),
    paddingBottom: scaleSize(50),
    overflow: "visible",
  },
  contentRight: {
    flex: 1,
    // Android TV does not blur what is behind a BlurView, it only tints it:
    // without a backing of its own the posters show through the rows.
    backgroundColor: TV_PANEL_BACKING,
    paddingTop: scaleSize(60),
    paddingBottom: scaleSize(40),
    overflow: "visible",
  },
  // Hides the groups a list lies over.
  contentOver: { backgroundColor: TV_PANEL_BACKING },
  title: {
    fontWeight: "500",
    color: "rgba(255,255,255,0.6)",
    marginBottom: scaleSize(16),
    paddingHorizontal: EDGE_PADDING,
    textTransform: "uppercase",
    letterSpacing: 1,
  },
  column: { flex: 1, flexDirection: "row" },
  row: { overflow: "visible" },
  listContent: {
    paddingHorizontal: EDGE_PADDING,
    paddingVertical: LIST_PADDING,
    gap: CARD_GAP,
  },
  grid: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: CARD_GAP,
    paddingHorizontal: EDGE_PADDING,
    paddingVertical: scaleSize(20),
  },
});
