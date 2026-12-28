import { Ionicons } from "@expo/vector-icons";
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { Colors } from "@/constants/Colors";
import { useGlobalModal } from "@/providers/GlobalModalProvider";
import {
  type SortByOption,
  type SortOption,
  SortOrderOption,
} from "@/utils/atoms/filters";
import {
  hasSortOrder,
  isDefaultSort,
  pickSort,
  type Sort,
} from "@/utils/library/sortOption";
import { FilterChip } from "./FilterChip";
import { FilterSheetContent } from "./FilterSheetContent";

interface Props {
  sort: Sort;
  options: readonly SortOption[];
  /** The sort the page opens on. */
  defaultSortBy: SortByOption;
  /** A playlist's Default sort is its own order, which has no direction. */
  isPlaylist?: boolean;
  onChange: (sort: Sort) => void;
}

/** The chip that says how the list is sorted, and which way. */
export const SortButton: React.FC<Props> = ({
  sort,
  options,
  defaultSortBy,
  isPlaylist = false,
  onChange,
}) => {
  const { t } = useTranslation();
  const { showModal, hideModal } = useGlobalModal();
  const chipId = useId();

  const name =
    options.find(({ key }) => key === sort.sortBy)?.value ?? sort.sortBy;
  const arrow = sortArrow(sort, isPlaylist);
  const active = !isDefaultSort(sort, defaultSortBy, isPlaylist);
  const direction = t(
    sort.sortOrder === SortOrderOption.Descending
      ? "library.filters.desc"
      : "library.filters.asc",
  );

  return (
    <FilterChip
      title={name}
      label={[t("library.filters.sort_by"), name, arrow && direction]
        .filter(Boolean)
        .join(", ")}
      icon={
        arrow && (
          <Ionicons
            name={`arrow-${arrow}`}
            size={14}
            color={active ? Colors.white : Colors.foreground}
          />
        )
      }
      active={active}
      onPress={() =>
        showModal(
          <SortSheet
            // The modal swaps its content in place: see FilterButton.
            key={chipId}
            sort={sort}
            options={options}
            defaultSortBy={defaultSortBy}
            isPlaylist={isPlaylist}
            onChange={onChange}
            onClose={hideModal}
          />,
        )
      }
    />
  );
};

const sortArrow = (sort: Sort, isPlaylist: boolean) => {
  if (!hasSortOrder(sort.sortBy, isPlaylist)) return undefined;
  return sort.sortOrder === SortOrderOption.Descending ? "down" : "up";
};

const SortSheet: React.FC<
  Required<Props> & {
    onClose: () => void;
  }
> = ({
  sort: opened,
  options,
  defaultSortBy,
  isPlaylist,
  onChange,
  onClose,
}) => {
  const { t } = useTranslation();
  // The modal keeps the props it was opened with.
  const [sort, setSort] = useState(opened);
  const [keys] = useState(() => options.map(({ key }) => key));
  const arrow = sortArrow(sort, isPlaylist);

  const pick = (sortBy: SortByOption) => {
    const next = pickSort(sort, sortBy, defaultSortBy, isPlaylist);
    setSort(next);
    onChange(next);
  };

  return (
    <FilterSheetContent
      title={t("library.filters.sort_by")}
      data={keys}
      initialValues={[opened.sortBy]}
      set={([sortBy]) => pick(sortBy)}
      onPressSelected={pick}
      selectedBadge={
        arrow && {
          label: t(
            arrow === "down"
              ? "library.filters.desc_short"
              : "library.filters.asc_short",
          ),
          icon: `arrow-${arrow}`,
        }
      }
      renderItemLabel={(key) =>
        options.find((option) => option.key === key)?.value ?? key
      }
      onClose={onClose}
    />
  );
};
