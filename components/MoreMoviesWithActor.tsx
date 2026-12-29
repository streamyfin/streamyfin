import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { getLibraryApi } from "@jellyfin/sdk/lib/utils/api";
import { useQuery } from "@tanstack/react-query";
import { useAtom } from "jotai";
import type React from "react";
import { useTranslation } from "react-i18next";
import type { ViewProps } from "react-native";
import { CardRow } from "@/components/cards/CardRow";
import {
  MORE_WITH_ACTOR_LIMIT,
  MORE_WITH_ACTOR_TYPES,
} from "@/constants/CastCrew";
import { apiAtom, userAtom } from "@/providers/JellyfinProvider";
import { withClassName } from "@/utils/withClassName";

interface Props extends ViewProps {
  actorId: string;
  actorName?: string | null;
  currentItem: BaseItemDto;
}

/**
 * What the server sorts a premiere by: the date, or the start of the year for a
 * title that only has that. The server writes every date the same way, in UTC,
 * so the text sorts as the dates do.
 */
const premiereKey = ({ PremiereDate, ProductionYear }: BaseItemDto) =>
  PremiereDate ??
  (ProductionYear ? String(ProductionYear).padStart(4, "0") : "");

/** Newest premiere first, a title with neither date nor year last. */
const byNewestPremiere = (a: BaseItemDto, b: BaseItemDto) =>
  premiereKey(b).localeCompare(premiereKey(a));

const BaseMoreMoviesWithActor: React.FC<Props> = ({
  actorId,
  actorName,
  currentItem,
  ...props
}) => {
  const [api] = useAtom(apiAtom);
  const [user] = useAtom(userAtom);
  const { t } = useTranslation();

  const { data: items } = useQuery({
    queryKey: ["actor", "movies", actorId, currentItem.Id],
    queryFn: async () => {
      if (!api || !user?.Id) return [];
      const libraryApi = getLibraryApi(api);

      // One request per type: a Jellyfin 13.0.0 nightly took 7 seconds to answer
      // a user's request for two types at once, and 0.2 for each on its own.
      const responses = await Promise.all(
        MORE_WITH_ACTOR_TYPES.map((type) =>
          libraryApi.getItems({
            userId: user.Id,
            personIds: [actorId],
            limit: MORE_WITH_ACTOR_LIMIT,
            sortOrder: ["Descending"],
            includeItemTypes: [type],
            recursive: true,
            fields: ["ParentId", "PrimaryImageAspectRatio"],
            sortBy: ["PremiereDate"],
            collapseBoxSetItems: false,
            excludeItemIds: [currentItem.SeriesId || "", currentItem.Id || ""],
          }),
        ),
      );

      const found = responses.flatMap((response) => response.data.Items ?? []);
      const uniqueItems = [
        ...new Map(found.map((item) => [item.Id, item])).values(),
      ];

      return uniqueItems.sort(byNewestPremiere).slice(0, MORE_WITH_ACTOR_LIMIT);
    },
    enabled: !!api && !!user?.Id && !!actorId,
  });

  // No skeleton while it loads: an actor often has nothing else in the library,
  // and a row that appears and then collapses moves the page under the finger.
  return (
    <CardRow
      enableActionSheet
      {...props}
      title={t("item_card.more_with", { name: actorName ?? "" })}
      kind='portrait'
      items={items ?? []}
      hideIfEmpty
    />
  );
};

export const MoreMoviesWithActor = withClassName(BaseMoreMoviesWithActor);
