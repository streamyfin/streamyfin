import type { Api } from "@jellyfin/sdk";
import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { getLibraryApi } from "@jellyfin/sdk/lib/utils/api";
import { PERSON_TITLE_TYPES } from "@/constants/CastCrew";

/**
 * What the server sorts a premiere by: the date, or the start of the year for a
 * title that only has that. The server writes every date the same way, in UTC,
 * so the text sorts as the dates do.
 */
const premiereKey = ({ PremiereDate, ProductionYear }: BaseItemDto) =>
  PremiereDate ??
  (ProductionYear ? String(ProductionYear).padStart(4, "0") : "");

/**
 * Two lists the server sorted, as one. Each keeps the order it came in: sorted
 * again here, titles the server has as equal could change places between two
 * pages, and the row would miss one.
 */
const mergeNewestFirst = (a: BaseItemDto[], b: BaseItemDto[]) => {
  const merged: BaseItemDto[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    merged.push(premiereKey(b[j]) > premiereKey(a[i]) ? b[j++] : a[i++]);
  }
  return [...merged, ...a.slice(i), ...b.slice(j)];
};

/**
 * A page of the movies and series a person is in, as one list, newest first.
 *
 * One request per type: a Jellyfin 13.0.0 took 7 seconds to answer a user's
 * request for two types at once, and 0.2 for each on its own.
 *
 * How many of each type the pages before this one hold is only known once they
 * are merged, so each type is asked for from its start to the end of this page.
 */
export const getPersonTitles = async ({
  api,
  userId,
  personId,
  startIndex = 0,
  limit,
  excludeItemIds,
}: {
  api: Api;
  userId: string;
  personId: string;
  startIndex?: number;
  limit: number;
  excludeItemIds?: string[];
}): Promise<BaseItemDto[]> => {
  const libraryApi = getLibraryApi(api);
  const end = startIndex + limit;

  const responses = await Promise.all(
    PERSON_TITLE_TYPES.map((type) =>
      libraryApi.getItems({
        userId,
        personIds: [personId],
        limit: end,
        sortOrder: ["Descending", "Descending", "Ascending"],
        includeItemTypes: [type],
        recursive: true,
        fields: ["ParentId", "PrimaryImageAspectRatio"],
        sortBy: ["PremiereDate", "ProductionYear", "SortName"],
        collapseBoxSetItems: false,
        excludeItemIds,
      }),
    ),
  );

  const found = responses
    .map((response) => response.data.Items ?? [])
    .reduce(mergeNewestFirst, []);
  const uniqueItems = [
    ...new Map(found.map((item) => [item.Id, item])).values(),
  ];

  return uniqueItems.slice(startIndex, end);
};
