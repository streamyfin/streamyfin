import { Ionicons } from "@expo/vector-icons";
import { BottomSheetFlatList } from "@gorhom/bottom-sheet";
import isEqual from "lodash/isEqual";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, TouchableOpacity, View } from "react-native";
import { Input } from "@/components/common/Input";
import { useSheetContentPadding } from "@/components/common/SheetContent";
import { Text } from "@/components/common/Text";
import { Colors, SheetColors } from "@/constants/Colors";
import { FILTER_SINGLE_CHOICE_CLOSE_DELAY_MS } from "@/constants/Values";
import { selectedFirst } from "@/utils/selectedFirst";

interface Props<T> {
  title: string;
  data: T[];
  initialValues: T[];
  set: (value: T[]) => void;
  renderItemLabel: (item: T) => string;
  multiple?: boolean;
  onClose: () => void;
}

const SEARCH_THRESHOLD = 15;
const ROW_RADIUS = 20;
const CHECKBOX_ICONS = { on: "checkbox", off: "square-outline" } as const;
const RADIO_ICONS = {
  on: "radio-button-on",
  off: "radio-button-off",
} as const;

// Module level so the list does not see a new separator component each render.
const RowSeparator = () => (
  <View
    style={{ height: StyleSheet.hairlineWidth }}
    className='bg-neutral-700'
  />
);

const HeaderAction = ({
  label,
  disabled = false,
  onPress,
}: {
  label: string;
  disabled?: boolean;
  onPress: () => void;
}) => (
  <TouchableOpacity
    accessibilityRole='button'
    disabled={disabled}
    hitSlop={8}
    onPress={onPress}
    className='pl-4 py-1'
  >
    <Text
      className='font-semibold'
      style={{ color: disabled ? SheetColors.idle : Colors.primary }}
    >
      {label}
    </Text>
  </TouchableOpacity>
);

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
  onClose,
}: Props<T>) => {
  const { t } = useTranslation();
  const padding = useSheetContentPadding();

  const [values, setValues] = useState<T[]>(initialValues);
  const [search, setSearch] = useState("");
  const isSelected = useMemo(() => entryIn(values), [values]);
  // The first render's order, kept while the list is open.
  const [entries] = useState(() => selectedFirst(data, isSelected));

  // Every way out (Done, a swipe, the backdrop, Android's back) ends with the
  // modal dropping its content, so the unmount is the one place that applies.
  // Null until something is picked, and again once applied.
  const pending = useRef<T[] | null>(null);
  useEffect(
    () => () => {
      const next = pending.current;
      pending.current = null;
      if (!next) return;
      const unchanged =
        next.length === initialValues.length &&
        next.every(entryIn(initialValues));
      if (!unchanged) set(next);
    },
    [],
  );

  const icons = multiple ? CHECKBOX_ICONS : RADIO_ICONS;
  const showSearch = data.length > SEARCH_THRESHOLD;

  const filteredData = useMemo(() => {
    if (!search || !showSearch) return entries;
    const query = search.toLowerCase();
    return entries.filter((item) =>
      renderItemLabel(item).toLowerCase().includes(query),
    );
  }, [entries, search, showSearch, renderItemLabel]);

  const change = (next: T[]) => {
    pending.current = next;
    setValues(next);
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
      if (!selected) {
        setValues([item]);
        set([item]);
      }
      setTimeout(() => onClose(), FILTER_SINGLE_CHOICE_CLOSE_DELAY_MS);
    }
  };

  const header = useMemo(
    () => (
      // Opaque: a multiple choice's rows scroll under it.
      <View style={{ backgroundColor: SheetColors.background }}>
        <View className='flex flex-row items-center justify-between'>
          <Text className='flex shrink font-bold text-2xl'>{title}</Text>
          {multiple && (
            <HeaderAction label={t("custom_headers.done")} onPress={onClose} />
          )}
        </View>
        <View className='mb-2 flex flex-row items-center'>
          <Text className='text-neutral-500'>
            {t("search.x_items", { count: data.length })}
          </Text>
          {multiple && (
            <>
              <Text className='ml-3 grow text-neutral-500'>
                {t("library.filters.selected_count", { count: values.length })}
              </Text>
              <HeaderAction
                label={t("seerr.clear_selection")}
                disabled={values.length === 0}
                onPress={() => change([])}
              />
            </>
          )}
        </View>
        {showSearch && (
          <Input
            placeholder={t("search.search")}
            className='my-2 border-neutral-800 border'
            value={search}
            onChangeText={setSearch}
            returnKeyType='done'
          />
        )}
      </View>
    ),
    [title, data.length, showSearch, search, multiple, values.length, t],
  );

  return (
    <BottomSheetFlatList
      data={filteredData}
      keyExtractor={(item, index) => `${renderItemLabel(item)}-${index}`}
      keyboardShouldPersistTaps='handled'
      initialNumToRender={20}
      contentContainerStyle={padding}
      ListHeaderComponent={header}
      stickyHeaderIndices={multiple ? [0] : undefined}
      ItemSeparatorComponent={RowSeparator}
      renderItem={({ item, index }) => {
        const selected = isSelected(item);
        // The rounded block used to come from a wrapper around the list; the
        // list now carries its own header, so the ends round themselves.
        const isFirst = index === 0;
        const isLast = index === filteredData.length - 1;
        return (
          <TouchableOpacity
            accessibilityRole={multiple ? "checkbox" : "radio"}
            accessibilityState={{ checked: selected }}
            onPress={() => select(item)}
            style={{
              borderTopLeftRadius: isFirst ? ROW_RADIUS : 0,
              borderTopRightRadius: isFirst ? ROW_RADIUS : 0,
              borderBottomLeftRadius: isLast ? ROW_RADIUS : 0,
              borderBottomRightRadius: isLast ? ROW_RADIUS : 0,
            }}
            className='bg-neutral-800 px-4 py-3 flex flex-row items-center justify-between'
          >
            <Text className='flex shrink'>{renderItemLabel(item)}</Text>
            <Ionicons
              name={selected ? icons.on : icons.off}
              size={24}
              color='white'
            />
          </TouchableOpacity>
        );
      }}
    />
  );
};
