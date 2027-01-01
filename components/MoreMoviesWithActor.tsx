import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { useQuery } from "@tanstack/react-query";
import { useAtom } from "jotai";
import type React from "react";
import { useTranslation } from "react-i18next";
import type { ViewProps } from "react-native";
import { CardRow } from "@/components/cards/CardRow";
import { MORE_WITH_ACTOR_LIMIT } from "@/constants/CastCrew";
import { apiAtom, userAtom } from "@/providers/JellyfinProvider";
import { getPersonTitles } from "@/utils/jellyfin/getPersonTitles";
import { withClassName } from "@/utils/withClassName";

interface Props extends ViewProps {
  actorId: string;
  actorName?: string | null;
  currentItem: BaseItemDto;
}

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
      return getPersonTitles({
        api,
        userId: user.Id,
        personId: actorId,
        limit: MORE_WITH_ACTOR_LIMIT,
        excludeItemIds: [currentItem.SeriesId || "", currentItem.Id || ""],
      });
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
