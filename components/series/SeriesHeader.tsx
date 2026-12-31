import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client";
import { type ReactNode, useMemo } from "react";
import { View } from "react-native-css/components";
import { Text } from "../common/Text";
import { ItemHeader } from "../ItemHeader";
import { ItemCredits } from "../item/ItemCredits";
import { OverviewText } from "../OverviewText";

interface Props {
  item: BaseItemDto;
  logoUrl?: string | null;
  /** The page's color behind the title; null until it is read. */
  pageColor?: string | null;
  /** Between the title and the description: the play buttons. */
  children?: ReactNode;
}

export const SeriesHeader = ({ item, logoUrl, pageColor, children }: Props) => {
  const startYear = useMemo(() => {
    if (item?.StartDate) {
      return new Date(item.StartDate)
        .toLocaleDateString("sv-SE", {
          calendar: "gregory",
          year: "numeric",
        })
        .toString()
        .trim();
    }
    return item.ProductionYear?.toString().trim();
  }, [item]);

  const endYear = useMemo(() => {
    if (item.EndDate) {
      return new Date(item.EndDate)
        .toLocaleDateString("sv-SE", {
          calendar: "gregory",
          year: "numeric",
        })
        .toString()
        .trim();
    }
    return "";
  }, [item]);

  const yearString = useMemo(() => {
    if (startYear && endYear) {
      if (startYear === endYear) return startYear;
      return `${startYear}–${endYear}`;
    }
    if (startYear) {
      return startYear;
    }
    if (endYear) {
      return endYear;
    }
    return "";
  }, [startYear, endYear]);

  return (
    <View className='px-4 pt-2 pb-5'>
      <ItemHeader
        item={item}
        logoUrl={logoUrl}
        pageColor={pageColor}
        years={yearString}
      />
      {children}
      <OverviewText text={item.Overview} lines={3} className='mt-6' />
      {!!item.Genres?.length && (
        <Text className='text-white/70 text-sm mt-4'>
          {item.Genres.join(" · ")}
        </Text>
      )}
      <ItemCredits people={item.People} className='mt-4' />
    </View>
  );
};
