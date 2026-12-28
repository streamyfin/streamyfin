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

interface Props extends ViewProps {
  actorId: string;
  actorName?: string | null;
  currentItem: BaseItemDto;
}

/**
 * Newest premiere first, one without a date last. The server writes every date
 * the same way, in UTC, so the text sorts as the dates do.
 */
const byNewestPremiere = (a: BaseItemDto, b: BaseItemDto) =>
  (b.PremiereDate ?? "").localeCompare(a.PremiereDate ?? "");

export const MoreMoviesWithActor: React.FC<Props> = ({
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

      // One request per type: Jellyfin takes seconds to answer a user's request
      // for two types at once, and a fraction of one for each on its own.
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
