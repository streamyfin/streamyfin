import { FontAwesome, Ionicons } from "@expo/vector-icons";
import { skipToken, useQuery } from "@tanstack/react-query";
import { useId, useRef } from "react";
import { Colors } from "@/constants/Colors";
import { useGlobalModal } from "@/providers/GlobalModalProvider";
import { FilterChip } from "./FilterChip";
import { FilterSheetContent } from "./FilterSheetContent";

interface FilterButtonProps<T> {
  id: string;
  values: T[];
  title: string;
  set: (value: T[], matchAll?: boolean) => void;
  renderItemLabel: (item: T) => string;
  multiple?: boolean;
  /** See FilterSheetContent: undefined offers no choice between the two. */
  matchAll?: boolean;
  icon?: "filter" | "sort";
}

// One or the other: a chip given neither would render and never open.
type FilterSource<T> =
  | {
      queryKey: string;
      queryFn: (params: any) => Promise<any>;
      options?: undefined;
    }
  // Options the caller already holds. The query is skipped.
  | { options: T[]; queryKey?: undefined; queryFn?: undefined };

export const FilterButton = <T,>({
  id,
  queryFn,
  options,
  queryKey,
  set,
  values, // selected values
  title,
  renderItemLabel,
  multiple = false,
  matchAll,
  icon = "filter",
}: FilterButtonProps<T> & FilterSource<T>) => {
  const { showModal, hideModal } = useGlobalModal();
  const chipId = useId();

  const { data } = useQuery<T[]>({
    // Not the title, which is in the app's language: after a change of
    // language the chip finds the options it cached, offline too.
    queryKey: ["filters", queryKey, id],
    // Not undefined: React Query logs a missing queryFn on every render, even
    // for a disabled query. The token also disables it.
    queryFn: queryFn ?? skipToken,
    staleTime: 0,
    enabled: !!id && !!queryFn && !!queryKey,
  });
  const filters = options ?? data;

  // Written by the list too, not only by a render: a chip that its page builds
  // again on a choice never renders with it, and an opening list reads it here.
  const latest = useRef({ values, matchAll });
  latest.current = { values, matchAll };
  const apply: typeof set = (...choice) => {
    latest.current = { values: choice[0], matchAll: choice[1] };
    set(...choice);
  };

  const openSheet = () => {
    if (!filters?.length) return;
    showModal(
      <FilterSheetContent<T>
        // The modal swaps its content in place, and the list keeps the rows it
        // opened with: another chip's list must not inherit them. Not keyed by
        // the title, which two chips share in some languages.
        key={chipId}
        title={title}
        data={filters}
        initialValues={() => latest.current.values}
        set={apply}
        renderItemLabel={renderItemLabel}
        multiple={multiple}
        matchAll={() => latest.current.matchAll}
        onClose={hideModal}
      />,
      // No snap points: the sheet grows with its options and stops at the
      // shared ceiling, so a two-entry sort order opens small. While the search
      // box has the keyboard up the sheet stays where it is, and the list in it
      // ends above the keyboard.
      { keyboardBehavior: "extend" },
    );
  };

  const active = values.length > 0;

  return (
    <FilterChip
      title={title}
      icon={
        icon === "filter" ? (
          <Ionicons
            name='filter'
            size={14}
            color={active ? Colors.white : Colors.foreground}
            style={{ opacity: 0.5 }}
          />
        ) : (
          <FontAwesome
            name='sort'
            size={14}
            color={active ? Colors.white : Colors.foreground}
            style={{ opacity: 0.5 }}
          />
        )
      }
      active={values.length > 0}
      dimmed={filters?.length === 0}
      onPress={openSheet}
    />
  );
};
