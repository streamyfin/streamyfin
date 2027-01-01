import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Platform, TouchableOpacity } from "react-native";
import { View } from "react-native-css/components";
import { seasonLabel } from "@/utils/seasonLabel";
import { findRememberedSeason } from "@/utils/seasonSelection";
import { Text } from "../common/Text";
import { PlatformDropdown } from "../PlatformDropdown";

type Props = {
  item: BaseItemDto;
  seasons: BaseItemDto[];
  initialSeasonIndex?: number;
  state: SeasonIndexState;
  onSelect: (season: BaseItemDto) => void;
  /** Closes the open list as this dropdown goes (Android). */
  closeOnUnmount?: boolean;
};

type SeasonKeys = {
  id: keyof BaseItemDto;
  title: keyof BaseItemDto;
  index: keyof BaseItemDto;
};

export type SeasonIndexState = {
  [seriesId: string]: number | string | null | undefined;
};

// Always use IndexNumber for Season objects (not keys.index which is for the item)
const sortByIndex = (a: BaseItemDto, b: BaseItemDto) =>
  Number(a.IndexNumber) - Number(b.IndexNumber);

export const SeasonDropdown: React.FC<Props> = ({
  item,
  seasons,
  initialSeasonIndex,
  state,
  onSelect,
  closeOnUnmount,
}) => {
  const isTv = Platform.isTV;
  const [open, setOpen] = useState(false);
  // The hook's t changes with the language, which renames the options.
  const { t } = useTranslation();

  const keys = useMemo<SeasonKeys>(
    () =>
      item.Type === "Episode"
        ? {
            id: "ParentId",
            title: "SeasonName",
            index: "ParentIndexNumber",
          }
        : {
            id: "Id",
            title: "Name",
            index: "IndexNumber",
          },
    [item],
  );

  const seasonIndex = useMemo(
    () => state[(item[keys.id] as string) ?? ""],
    [state, item, keys],
  );

  const optionGroups = useMemo(() => {
    const selectedSeason = findRememberedSeason(seasons, seasonIndex);
    return [
      {
        options:
          seasons?.sort(sortByIndex).map((season: any) => {
            const title = seasonLabel(t, season.Name, season.IndexNumber);
            return {
              type: "radio" as const,
              label: title,
              value: season.Id || season.IndexNumber,
              selected: season === selectedSeason,
              onPress: () => onSelect(season),
            };
          }) || [],
      },
    ];
  }, [seasons, seasonIndex, onSelect, t]);

  // biome-ignore lint/correctness/useExhaustiveDependencies(onSelect): picks a season when none is remembered, not on each new onSelect
  useEffect(() => {
    if (isTv) return;
    if (seasons && seasons.length > 0 && seasonIndex === undefined) {
      let initialIndex: number | undefined;

      if (initialSeasonIndex !== undefined) {
        // Use the provided initialSeasonIndex if it exists in the seasons
        const seasonExists = seasons.some(
          (season: any) => season[keys.index] === initialSeasonIndex,
        );
        if (seasonExists) {
          initialIndex = initialSeasonIndex;
        }
      }

      if (initialIndex === undefined) {
        // Fall back to the previous logic if initialIndex is not set
        const season1 = seasons.find((season: any) => season[keys.index] === 1);
        const season0 = seasons.find((season: any) => season[keys.index] === 0);
        const firstSeason = season1 || season0 || seasons[0];
        onSelect(firstSeason);
      }

      if (initialIndex !== undefined) {
        const initialSeason = seasons.find(
          (season: any) => season[keys.index] === initialIndex,
        );
        if (initialSeason) onSelect(initialSeason!);
        else throw Error("Initial index could not be found!");
      }
    }
  }, [seasons, seasonIndex, initialSeasonIndex, keys]);

  if (isTv) return null;

  return (
    <PlatformDropdown
      groups={optionGroups}
      open={open}
      onOpenChange={setOpen}
      trigger={
        <TouchableOpacity onPress={() => setOpen(true)}>
          <View className='bg-neutral-900 rounded-2xl border-neutral-900 border px-3 py-2 flex flex-row items-center justify-between'>
            {/* Named as in the list, from one whole-sentence key: nothing
                until a season is on screen. */}
            <Text>
              {seasonIndex === undefined || seasonIndex === null
                ? null
                : seasonLabel(
                    t,
                    findRememberedSeason(seasons, seasonIndex)?.Name,
                    seasonIndex,
                  )}
            </Text>
          </View>
        </TouchableOpacity>
      }
      title={t("item_card.seasons")}
      bottomSheetConfig={{ closeOnUnmount }}
    />
  );
};
