import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { useAtom } from "jotai";
import type React from "react";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import type { ViewProps } from "react-native";
import { CARD_LAYOUTS } from "@/components/cards/CardData";
import { CardRow } from "@/components/cards/CardRow";
import useRouter from "@/hooks/useAppRouter";
import { apiAtom } from "@/providers/JellyfinProvider";
import { getRelatedPosterUrl } from "@/utils/jellyfin/image/getItemImageUrl";
import { withClassName } from "@/utils/withClassName";

interface Props extends ViewProps {
  item?: BaseItemDto | null;
}

const BaseCurrentSeries: React.FC<Props> = ({ item, ...props }) => {
  const [api] = useAtom(apiAtom);
  const { t } = useTranslation();
  const router = useRouter();

  // The prebuilt card describes the series this episode belongs to — its
  // name and poster — not the episode itself.
  const cards = useMemo(
    () =>
      item
        ? [
            {
              id: item.Id ?? "series",
              title: item.SeriesName ?? "",
              imageUrl: getRelatedPosterUrl(api, item, "seriesPrimary", {
                width: CARD_LAYOUTS.portrait.cardWidth,
              }),
            },
          ]
        : [],
    [api, item],
  );

  return (
    <CardRow
      {...props}
      title={t("item_card.series")}
      kind='portrait'
      cards={cards}
      onPressId={() =>
        item?.SeriesId && router.push(`/series/${item.SeriesId}` as any)
      }
    />
  );
};

export const CurrentSeries = withClassName(BaseCurrentSeries);
