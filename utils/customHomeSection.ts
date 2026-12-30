import type { Api } from "@jellyfin/sdk";
import {
  type BaseItemDto,
  type BaseItemDtoQueryResult,
  ItemFilter,
  ItemSortBy,
  SortOrder,
} from "@jellyfin/sdk/lib/generated-client/models";
import { getLibraryApi, getShowApi } from "@jellyfin/sdk/lib/utils/api";
import { hasPortraitArtwork } from "@/components/cards/CardData";
import { SQUARE_ARTWORK_RATIO } from "@/constants/Values";
import type {
  HomeSection,
  HomeSectionCustomEndpointResolver,
  HomeSectionItemResolver,
  HomeSectionLatestResolver,
} from "@/utils/atoms/settings";
import { describeValueShape, isJellyfinId } from "@/utils/jellyfin/itemId";
import { writeToLog } from "@/utils/log";
import { rememberHeaderValue } from "@/utils/redactHeaderValues";
import { fetchUpcomingEpisodes } from "@/utils/upcomingEpisodes";

// The sections already logged as left empty, by server, account and place on
// the home, so a home that refreshes on every visit does not write the same
// line each time, and another server or account still gets its own.
const loggedSections = new Set<string>();

/** Forgets the sections logged so far, for specs that each start from none. */
export const resetLoggedHomeSections = () => loggedSections.clear();

const isParentIdName = (name: string) => name.toLowerCase() === "parentid";

/**
 * The parentId Jellyfin binds from a custom endpoint's request: the first one
 * sent, whatever the case of its name. The parameters written in the
 * endpoint's own address are sent first, since axios appends the query after
 * them, and it drops whatever follows a # in the address. A null or undefined
 * value in the query is not sent at all.
 */
export const firstSentParentId = ({
  endpoint,
  query,
}: HomeSectionCustomEndpointResolver): unknown => {
  const address = typeof endpoint === "string" ? endpoint.split("#")[0] : "";
  const queryStart = address.indexOf("?");
  if (queryStart !== -1) {
    const sent = new URLSearchParams(address.slice(queryStart + 1));
    for (const [name, value] of sent) {
      if (isParentIdName(name)) return value;
    }
  }
  if (query && typeof query === "object") {
    for (const [name, value] of Object.entries(query)) {
      if (isParentIdName(name) && value !== undefined && value !== null) {
        return value;
      }
    }
  }
  return undefined;
};

/**
 * Whether Jellyfin can bind a parentId: none, or a blank one, is no library
 * at all, and anything else has to read as an id.
 */
const isBindableParentId = (value: unknown): boolean =>
  value === undefined ||
  value === null ||
  (typeof value === "string" && value.trim() === "") ||
  isJellyfinId(value);

/**
 * What a section shows when the parentId it would send is not an id: nothing,
 * and nothing is asked. The admin types the parentId into the plugin, which
 * passes on whatever it holds (Sentry REACT-NATIVE-1M), and Jellyfin answers
 * one it cannot read with a 400. An empty page also lets the phone home load
 * the sections it holds back until its first two have loaded. Logged once per
 * server, account and section.
 */
const leaveEmpty = (
  api: Api,
  userId: string | undefined,
  index: number,
  parentId: unknown,
): BaseItemDto[] => {
  const shape = describeValueShape(parentId);
  const logKey = JSON.stringify([api.basePath, userId ?? null, index, shape]);
  if (!loggedSections.has(logKey)) {
    loggedSections.add(logKey);
    writeToLog(
      "WARN",
      `Left home section ${index + 1} empty: its parentId (${shape}) is not a Jellyfin id`,
    );
  }
  return [];
};

/**
 * Whether the latest items come grouped, as the admin says or else as the
 * server does it. Grouping a TV library gathers its items by series name, and
 * Jellyfin 12 leaves out the ones without, so a row of series or movies would
 * be empty.
 */
const groupsLatest = ({
  groupItems,
  includeItemTypes,
}: HomeSectionLatestResolver): boolean | undefined => {
  const neverGrouped =
    Boolean(includeItemTypes?.length) &&
    includeItemTypes?.every((kind) => kind === "Series" || kind === "Movie");
  return groupItems ?? (neverGrouped ? false : undefined);
};

const DEFAULT_PAGE_SIZE = 10;

/**
 * How many items fetchCustomHomeSection asks for at a time, by its own order
 * of precedence. A row ends at a page shorter than this, so it has to match
 * the request. The limit of a latest section is its total, which is cut into
 * pages of the default size.
 */
export const homeSectionPageSize = (section: HomeSection): number => {
  if (section.items) return section.items.limit || DEFAULT_PAGE_SIZE;
  if (section.nextUp) return section.nextUp.limit || DEFAULT_PAGE_SIZE;
  if (section.latest) return DEFAULT_PAGE_SIZE;
  return section.upcoming?.limit || DEFAULT_PAGE_SIZE;
};

/**
 * The shape of a section's placeholders, when the kinds of item it asks for
 * all have square covers: albums, say. Undefined leaves the row's own shape,
 * for a landscape row and for a section that names no kinds.
 */
export const homeSectionSkeletonRatio = ({
  orientation,
  items,
  nextUp,
  latest,
}: HomeSection): number | undefined => {
  if (orientation === "horizontal") return undefined;
  // In the order fetchCustomHomeSection picks its request: next up, which is
  // always episodes, goes before latest.
  const kinds = (items ?? (nextUp ? undefined : latest))?.includeItemTypes;
  return kinds?.length && !kinds.some(hasPortraitArtwork)
    ? SQUARE_ARTWORK_RATIO
    : undefined;
};

const drawsUpcoming = ({
  items,
  nextUp,
  latest,
  upcoming,
  custom,
}: HomeSection): boolean => {
  if (items || nextUp || latest) return false;
  return (
    Boolean(upcoming) ||
    /\/shows\/upcoming\b/i.test(String(custom?.endpoint ?? ""))
  );
};

/**
 * The sections of the layout the server's plugin serves, which replace the
 * app's own rows. The Upcoming row somebody turned on comes after them, unless
 * the layout already places one.
 */
export const servedHomeSections = (
  sections: HomeSection[],
  showUpcoming: boolean,
): HomeSection[] =>
  showUpcoming && !sections.some(drawsUpcoming)
    ? [
        ...sections,
        // The home translates the titles of the sections it is served.
        { title: "upcoming.title", orientation: "horizontal", upcoming: {} },
      ]
    : sections;

/**
 * How a section of items is sorted. Without a sort the server goes by name,
 * which mixes up what somebody is in the middle of: a layout that asks for it
 * gets the last watched first, as in the app's own Continue Watching row.
 */
const itemsOrder = ({ filters, sortBy, sortOrder }: HomeSectionItemResolver) =>
  !sortBy?.length && filters?.includes(ItemFilter.IsResumable)
    ? {
        sortBy: [ItemSortBy.DatePlayed],
        sortOrder: sortOrder?.length ? sortOrder : [SortOrder.Descending],
      }
    : { sortBy, sortOrder };

/**
 * One page of a home section the server's plugin describes, for the phone and
 * the TV home alike. Covered by utils/customHomeSection.test.ts.
 */
export const fetchCustomHomeSection = async (
  api: Api,
  {
    section,
    index,
    userId,
    pageParam,
    pageSize,
  }: {
    section: HomeSection;
    /** Where the section sits on the home, for the log. */
    index: number;
    userId?: string;
    pageParam: number;
    pageSize: number;
  },
): Promise<BaseItemDto[]> => {
  if (section.items) {
    if (!isBindableParentId(section.items.parentId)) {
      return leaveEmpty(api, userId, index, section.items.parentId);
    }
    const response = await getLibraryApi(api).getItems({
      userId,
      startIndex: pageParam,
      limit: section.items?.limit || pageSize,
      recursive: true,
      includeItemTypes: section.items?.includeItemTypes,
      ...itemsOrder(section.items),
      filters: section.items?.filters,
      parentId: section.items?.parentId,
      fields: ["PrimaryImageAspectRatio"],
    });
    return response.data.Items || [];
  }
  if (section.nextUp) {
    if (!isBindableParentId(section.nextUp.parentId)) {
      return leaveEmpty(api, userId, index, section.nextUp.parentId);
    }
    const response = await getShowApi(api).getNextUp({
      userId,
      parentId: section.nextUp?.parentId,
      startIndex: pageParam,
      limit: section.nextUp?.limit || pageSize,
      enableImageTypes: ["Primary", "Backdrop", "Thumb"],
      enableResumable: section.nextUp?.enableResumable,
      enableRewatching: section.nextUp?.enableRewatching,
    });
    return response.data.Items || [];
  }
  if (section.latest) {
    if (!isBindableParentId(section.latest.parentId)) {
      return leaveEmpty(api, userId, index, section.latest.parentId);
    }
    // getLatestMedia doesn't support startIndex, so we fetch all and slice client-side
    const allData =
      (
        await getLibraryApi(api).getLatestMedia({
          userId,
          parentId: section.latest?.parentId,
          includeItemTypes: section.latest?.includeItemTypes,
          limit: section.latest?.limit || 10,
          isPlayed: section.latest?.isPlayed,
          groupItems: groupsLatest(section.latest),
          fields: ["PrimaryImageAspectRatio"],
        })
      ).data || [];

    // Simulate pagination by slicing
    return allData.slice(pageParam, pageParam + pageSize);
  }
  if (section.upcoming) {
    const { parentId, limit } = section.upcoming;
    if (!isBindableParentId(parentId)) {
      return leaveEmpty(api, userId, index, parentId);
    }
    return fetchUpcomingEpisodes(api, {
      userId,
      parentId,
      startIndex: pageParam,
      limit: limit || pageSize,
    });
  }
  if (section.custom) {
    const parentId = firstSentParentId(section.custom);
    if (!isBindableParentId(parentId)) {
      return leaveEmpty(api, userId, index, parentId);
    }
    const headers = section.custom.headers || {};
    // Not the user's own, which normalizeCustomHeaders remembers, but as
    // likely to hold a token.
    for (const value of Object.values(headers)) {
      if (value != null) rememberHeaderValue(String(value).trim());
    }
    const response = await api.pluginGet<BaseItemDtoQueryResult>(
      section.custom.endpoint,
      {
        params: {
          ...(section.custom.query || {}),
          userId,
          startIndex: pageParam,
          limit: pageSize,
        },
        headers,
      },
    );
    return response.data.Items || [];
  }
  return [];
};
