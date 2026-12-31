import { Ionicons } from "@expo/vector-icons";
import {
  BottomSheetFlatList,
  type BottomSheetFlatListMethods,
  BottomSheetTextInput,
} from "@gorhom/bottom-sheet";
import isEqual from "lodash/isEqual";
import {
  type ComponentProps,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { TouchableOpacity, useWindowDimensions, View } from "react-native";
import { useSheetContentPadding } from "@/components/common/SheetContent";
import { Text } from "@/components/common/Text";
import { Colors, SheetColors } from "@/constants/Colors";
import {
  FILTER_SINGLE_CHOICE_CLOSE_DELAY_MS,
  SHEET_HANDLE_HEIGHT,
  SHEET_MAX_HEIGHT_RATIO,
} from "@/constants/Values";
import { selectedFirst } from "@/utils/selectedFirst";

interface Props<T> {
  title: string;
  data: T[];
  /**
   * A function is read when the list opens rather than when it is asked for:
   * the same list, still closing by then, applies its choice in between.
   */
  initialValues: T[] | (() => T[]);
  /** `matchAll` comes along where the list offers it. */
  set: (value: T[], matchAll?: boolean) => void;
  renderItemLabel: (item: T) => string;
  multiple?: boolean;
  /**
   * Whether an entry of the grid must match every value picked, not just one.
   * Undefined for a list that has no such choice. A function as above.
   */
  matchAll?: boolean | (() => boolean | undefined);
  onClose: () => void;
  /** A single choice that means something when it is pressed again. */
  onPressSelected?: (item: T) => void;
  /** Marks what is selected, in place of the check mark. */
  selectedBadge?: {
    label: string;
    icon: ComponentProps<typeof Ionicons>["name"];
  };
}

const SEARCH_THRESHOLD = 15;
const GROUP_RADIUS = 16;
const GROUP_GAP = 14;
const ROW_INSET = 16;
const MARK_SIZE = 26;

const HeaderAction = ({
  label,
  filled = false,
  disabled = false,
  onPress,
}: {
  label: string;
  filled?: boolean;
  disabled?: boolean;
  onPress: () => void;
}) => (
  // Never narrower than a quarter of the row, and equal, so the title between
  // the two actions stays centred and gives way first.
  <View
    style={{
      flexGrow: 1,
      flexShrink: 0,
      flexBasis: "25%",
      alignItems: filled ? "flex-end" : "flex-start",
    }}
  >
    <TouchableOpacity
      accessibilityRole='button'
      disabled={disabled}
      hitSlop={8}
      onPress={onPress}
      style={
        filled && {
          backgroundColor: Colors.primary,
          borderRadius: 18,
          paddingHorizontal: 16,
          paddingVertical: 7,
        }
      }
    >
      <Text
        // Some translations are several long words.
        numberOfLines={filled ? 1 : 2}
        adjustsFontSizeToFit
        minimumFontScale={0.75}
        style={
          filled
            ? { fontSize: 15, fontWeight: "600", color: Colors.white }
            : {
                fontSize: 16,
                color: disabled ? SheetColors.idle : SheetColors.text,
              }
        }
      >
        {label}
      </Text>
    </TouchableOpacity>
  </View>
);

/** The two ways several picks can be combined, as one switch. */
const MatchControl = ({
  matchAll,
  onChange,
}: {
  matchAll: boolean;
  onChange: (matchAll: boolean) => void;
}) => {
  const { t } = useTranslation();
  return (
    <View
      accessibilityRole='radiogroup'
      style={{
        flexDirection: "row",
        marginBottom: 12,
        padding: 3,
        borderRadius: 10,
        backgroundColor: SheetColors.field,
      }}
    >
      {[false, true].map((all) => {
        const selected = all === matchAll;
        return (
          <TouchableOpacity
            key={String(all)}
            accessibilityRole='radio'
            accessibilityState={{ checked: selected }}
            onPress={() => onChange(all)}
            style={{
              flex: 1,
              alignItems: "center",
              padding: 6,
              borderRadius: 8,
              backgroundColor: selected
                ? SheetColors.fieldSelected
                : "transparent",
            }}
          >
            <Text
              numberOfLines={1}
              // A translation can be twice as long, and the two share a row.
              adjustsFontSizeToFit
              minimumFontScale={0.75}
              style={{
                fontSize: 14,
                fontWeight: "600",
                color: selected ? SheetColors.text : SheetColors.secondaryText,
              }}
            >
              {all
                ? t("library.filters.match_all")
                : t("library.filters.match_any")}
            </Text>
          </TouchableOpacity>
        );
      })}
    </View>
  );
};

const SearchField = ({
  value,
  onChangeText,
}: {
  value: string;
  onChangeText: (value: string) => void;
}) => {
  const { t } = useTranslation();
  return (
    <View style={{ justifyContent: "center", marginBottom: GROUP_GAP }}>
      <BottomSheetTextInput
        placeholder={t("search.search")}
        placeholderTextColor={SheetColors.secondaryText}
        value={value}
        onChangeText={onChangeText}
        allowFontScaling={false}
        // iOS puts its correction in as the keyboard goes away, and the search
        // is then for another word.
        autoCorrect={false}
        spellCheck={false}
        returnKeyType='done'
        style={{
          height: 44,
          borderRadius: 12,
          paddingVertical: 0,
          paddingHorizontal: 38,
          backgroundColor: SheetColors.field,
          color: SheetColors.text,
          fontSize: 16,
        }}
      />
      <View pointerEvents='none' style={{ position: "absolute", left: 12 }}>
        <Ionicons name='search' size={18} color={SheetColors.secondaryText} />
      </View>
      {value !== "" && (
        <TouchableOpacity
          accessibilityRole='button'
          accessibilityLabel={t("home.settings.search.clear")}
          hitSlop={12}
          onPress={() => onChangeText("")}
          style={{ position: "absolute", right: 12 }}
        >
          <Ionicons
            name='close-circle'
            size={18}
            color={SheetColors.secondaryText}
          />
        </TouchableOpacity>
      )}
    </View>
  );
};

/**
 * Same selection semantics as a deep `isEqual` scan, cheap first: a same-value
 * check covers primitives and shared references, and only object items fall
 * back to structural comparison.
 */
const sameEntry = <T,>(a: T, b: T): boolean => {
  if (Object.is(a, b)) return true;
  return (
    a !== null &&
    b !== null &&
    typeof a === "object" &&
    typeof b === "object" &&
    isEqual(a, b)
  );
};

/**
 * Whether an entry is among `values`. O(1) for primitives and shared
 * references; the deep scan only runs for object entries the caller did not
 * share a reference with.
 */
const entryIn = <T,>(values: T[]): ((entry: T) => boolean) => {
  const set = new Set(values);
  return (entry) =>
    set.has(entry) ||
    (entry !== null &&
      typeof entry === "object" &&
      values.some((value) => isEqual(value, entry)));
};

/**
 * Sheet content for FilterButton, rendered inside the GlobalModal bottom
 * sheet. The GlobalModal stores its content as a static snapshot, so this
 * component owns the selection state locally and hands it back through `set`:
 * a single choice at once, a multiple one when the list closes, because the
 * grid behind the sheet refetches on every change.
 *
 * Uses a virtualized BottomSheetFlatList — filter lists (genres, tags, years)
 * can contain thousands of entries.
 *
 * The sheet sizes itself to this content, and it measures the scrollable's
 * content rather than the view tree: a title sitting next to the list is not
 * counted, and the sheet then opens too short and clips its last rows. So the
 * title, the count and the search box are the list's header instead.
 */
export const FilterSheetContent = <T,>({
  title,
  data,
  initialValues,
  set,
  renderItemLabel,
  multiple = false,
  matchAll: initialMatchAll,
  onClose,
  onPressSelected,
  selectedBadge,
}: Props<T>) => {
  const { t } = useTranslation();
  const padding = useSheetContentPadding();

  const [values, setValues] = useState<T[]>(initialValues);
  const [matchAll, setMatchAll] = useState(initialMatchAll);
  const [openedWith] = useState({ values, matchAll });
  const [search, setSearch] = useState("");
  const isSelected = useMemo(() => entryIn(values), [values]);
  // The first render's order and groups, kept while the list is open: what was
  // selected then is a group of its own on top.
  const [entries] = useState(() => selectedFirst(data, isSelected));
  const [selectedAtOpening] = useState(() => data.filter(isSelected).length);

  // Every way out (Done, a swipe, the backdrop, Android's back) ends with the
  // modal dropping its content, so the unmount is the one place that applies.
  // Null until something is picked, and again once applied.
  const pending = useRef<{ values: T[]; matchAll?: boolean } | null>(null);
  useEffect(
    () => () => {
      const next = pending.current;
      pending.current = null;
      if (!next) return;
      const unchanged =
        next.matchAll === openedWith.matchAll &&
        next.values.length === openedWith.values.length &&
        next.values.every(entryIn(openedWith.values));
      if (unchanged) return;
      if (next.matchAll === undefined) set(next.values);
      else set(next.values, next.matchAll);
    },
    [],
  );

  const showSearch = data.length > SEARCH_THRESHOLD;

  const filteredData = useMemo(() => {
    if (!search || !showSearch) return entries;
    const query = search.toLowerCase();
    return entries.filter((item) =>
      renderItemLabel(item).toLowerCase().includes(query),
    );
  }, [entries, search, showSearch, renderItemLabel]);

  // The sheet is as high as its content, so a search would move it with every
  // letter. The content keeps the height it had, up to what the sheet shows at
  // its ceiling: with any more a few rows could be scrolled under the header.
  const { height: windowHeight } = useWindowDimensions();
  const fullHeight = useRef(0);
  const heldHeight = search
    ? Math.min(
        fullHeight.current,
        windowHeight * SHEET_MAX_HEIGHT_RATIO - SHEET_HANDLE_HEIGHT,
      )
    : 0;
  // A list scrolled down before the search would stay past what is found.
  const list = useRef<BottomSheetFlatListMethods>(null);
  useEffect(() => {
    list.current?.scrollToOffset({ offset: 0, animated: false });
  }, [search]);

  // What a search finds is one group.
  const topGroupSize = search ? 0 : selectedAtOpening;

  const change = (next: T[], nextMatchAll = matchAll) => {
    pending.current = { values: next, matchAll: nextMatchAll };
    setValues(next);
    setMatchAll(nextMatchAll);
  };

  const select = (item: T) => {
    const selected = isSelected(item);
    if (multiple) {
      change(
        selected
          ? values.filter((v) => !sameEntry(v, item))
          : values.concat(item),
      );
    } else {
      if (selected) {
        onPressSelected?.(item);
      } else {
        setValues([item]);
        set([item]);
      }
      setTimeout(() => onClose(), FILTER_SINGLE_CHOICE_CLOSE_DELAY_MS);
    }
  };

  const header = useMemo(
    () => (
      // Opaque: a multiple choice's rows scroll under it. The sheet's top
      // padding is in here, or the header moves up by it once the list scrolls.
      <View
        style={{
          backgroundColor: SheetColors.background,
          paddingTop: padding.paddingTop,
        }}
      >
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "center",
            marginBottom: 16,
          }}
        >
          {multiple && (
            <HeaderAction
              label={t("seerr.clear_selection")}
              disabled={values.length === 0}
              onPress={() => change([])}
            />
          )}
          <View
            style={{ flexShrink: 1, alignItems: "center", marginHorizontal: 8 }}
          >
            <Text
              numberOfLines={2}
              style={{ fontSize: 17, fontWeight: "700", textAlign: "center" }}
            >
              {title}
            </Text>
            {multiple && values.length > 0 ? (
              <Text
                style={{
                  fontSize: 13,
                  fontWeight: "500",
                  color: Colors.accent,
                }}
              >
                {t("library.filters.selected_count", { count: values.length })}
              </Text>
            ) : (
              <Text style={{ fontSize: 13, color: SheetColors.secondaryText }}>
                {t("search.x_items", { count: data.length })}
              </Text>
            )}
          </View>
          {multiple && (
            <HeaderAction
              label={t("custom_headers.done")}
              filled
              onPress={onClose}
            />
          )}
        </View>
        {/* Above the switch: a small phone on its side has room for one row over
            the keyboard, and it is the one being typed into. */}
        {showSearch && <SearchField value={search} onChangeText={setSearch} />}
        {matchAll !== undefined && (
          <MatchControl
            matchAll={matchAll}
            onChange={(all) => change(values, all)}
          />
        )}
      </View>
    ),
    [title, data.length, showSearch, search, multiple, values, matchAll, t],
  );

  return (
    <BottomSheetFlatList
      ref={list}
      data={filteredData}
      keyExtractor={(item, index) => `${renderItemLabel(item)}-${index}`}
      // A tap on a row keeps the keyboard, a tap beside one or a drag does not.
      keyboardShouldPersistTaps='handled'
      keyboardDismissMode='on-drag'
      initialNumToRender={20}
      contentContainerStyle={{
        ...padding,
        paddingTop: 0,
        minHeight: heldHeight,
      }}
      onContentSizeChange={(_width, height) => {
        if (!search) fullHeight.current = height;
      }}
      ListHeaderComponent={header}
      ListEmptyComponent={
        <Text
          style={{
            paddingVertical: 16,
            textAlign: "center",
            color: SheetColors.secondaryText,
          }}
        >
          {t("search.no_results")}
        </Text>
      }
      stickyHeaderIndices={multiple ? [0] : undefined}
      renderItem={({ item, index }) => {
        const selected = isSelected(item);
        const startsGroup = index === 0 || index === topGroupSize;
        const endsGroup =
          index === topGroupSize - 1 || index === filteredData.length - 1;
        return (
          <TouchableOpacity
            accessibilityRole={multiple ? "checkbox" : "radio"}
            accessibilityState={{ checked: selected }}
            onPress={() => select(item)}
            // The list is one flat run of rows, so the ends of a group round
            // themselves, and the second group keeps the distance.
            style={{
              backgroundColor: SheetColors.group,
              paddingLeft: ROW_INSET,
              marginTop: startsGroup && index > 0 ? GROUP_GAP : 0,
              borderTopLeftRadius: startsGroup ? GROUP_RADIUS : 0,
              borderTopRightRadius: startsGroup ? GROUP_RADIUS : 0,
              borderBottomLeftRadius: endsGroup ? GROUP_RADIUS : 0,
              borderBottomRightRadius: endsGroup ? GROUP_RADIUS : 0,
            }}
          >
            <View
              style={{
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 12,
                minHeight: 48,
                paddingVertical: 10,
                paddingRight: ROW_INSET,
                borderBottomWidth: endsGroup ? 0 : 1,
                borderBottomColor: SheetColors.separator,
              }}
            >
              <Text
                style={{
                  flexShrink: 1,
                  fontSize: 16,
                  fontWeight: selected ? "600" : "400",
                  color: SheetColors.text,
                }}
              >
                {renderItemLabel(item)}
              </Text>
              {selected && selectedBadge ? (
                <View
                  style={{
                    height: MARK_SIZE,
                    flexDirection: "row",
                    alignItems: "center",
                    gap: 4,
                    paddingHorizontal: 10,
                    borderRadius: MARK_SIZE / 2,
                    backgroundColor: Colors.primary,
                  }}
                >
                  <Text
                    className='text-white'
                    style={{ fontSize: 13, fontWeight: "600" }}
                  >
                    {selectedBadge.label}
                  </Text>
                  <Ionicons
                    name={selectedBadge.icon}
                    size={13}
                    color={Colors.white}
                  />
                </View>
              ) : (
                <Ionicons
                  name={selected ? "checkmark-circle" : "ellipse-outline"}
                  size={MARK_SIZE}
                  color={selected ? Colors.primary : SheetColors.idle}
                />
              )}
            </View>
          </TouchableOpacity>
        );
      }}
    />
  );
};
