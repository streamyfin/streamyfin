import { mediaTypeOf } from "./media";
import { hasPermission, Permission } from "./permissions";
import { unrequestedSeasons } from "./seasons";
import {
  MediaRequestStatus,
  MediaStatus,
  MediaType,
  type MovieDetails,
  type MovieResult,
  type PersonCreditCast,
  type QualityProfile,
  type RootFolder,
  type ServarrTag,
  type ServiceCommonServerWithDetails,
  type TvDetails,
  type TvResult,
} from "./types";

/** Where a title stands that leaves nothing to ask for. */
const SETTLED = new Set([
  MediaStatus.AVAILABLE,
  MediaStatus.BLOCKLISTED,
  MediaStatus.PENDING,
  MediaStatus.PROCESSING,
]);

/**
 * Whether someone holding `permissions` may ask for `item`.
 *
 * The permission depends on the kind of title, read from the title itself.
 * Reading it from `mediaInfo` took every title Seerr had never seen, the ones
 * a request is for, for a series.
 */
export const canRequest = (
  item:
    | MovieResult
    | TvResult
    | MovieDetails
    | TvDetails
    | PersonCreditCast
    | undefined,
  permissions: number,
): boolean => {
  if (!item) return false;

  const media = item.mediaInfo;
  const asked = media?.requests?.some(
    (r) =>
      r.status === MediaRequestStatus.PENDING ||
      r.status === MediaRequestStatus.APPROVED,
  );
  if (asked || (media?.status !== undefined && SETTLED.has(media.status))) {
    return false;
  }

  return hasPermission(
    [
      Permission.REQUEST,
      mediaTypeOf(item) === MediaType.MOVIE
        ? Permission.REQUEST_MOVIE
        : Permission.REQUEST_TV,
    ],
    permissions,
    { type: "or" },
  );
};

/**
 * Whether someone holding `permissions` may request for another user.
 *
 * Seerr refuses a request that names its user, even the caller's own id,
 * from anyone without Manage Users and Manage Requests together, and reads
 * another user's quota under the same two. Its own request modal only lists
 * the users for them (AdvancedRequester).
 */
export const canRequestForOthers = (permissions: number): boolean =>
  hasPermission(
    [Permission.MANAGE_USERS, Permission.MANAGE_REQUESTS],
    permissions,
  );

export const canRequestTv = (permissions: number): boolean =>
  hasPermission([Permission.REQUEST, Permission.REQUEST_TV], permissions, {
    type: "or",
  });

/**
 * Whether a series offers Seerr's "Request more" (RequestButton): Seerr knows
 * it and has not blocklisted it, the user may request series, and a season it
 * could still request is left (TvDetails, isSeasonSetComplete). While Seerr
 * does not know the series, or only knows it as deleted with nothing pending,
 * its plain Request is the one offered, as canRequest has it.
 */
export const canRequestMore = (
  series: TvDetails | undefined,
  permissions: number,
  { specials = false }: { specials?: boolean } = {},
): boolean => {
  const media = series?.mediaInfo;
  if (!series || !media || media.status === MediaStatus.UNKNOWN) return false;
  if (media.status === MediaStatus.BLOCKLISTED) return false;
  if (
    media.status === MediaStatus.DELETED &&
    !media.requests?.some((r) => r.status === MediaRequestStatus.PENDING)
  ) {
    return false;
  }
  if (!canRequestTv(permissions)) {
    return false;
  }
  return unrequestedSeasons(series, { specials }).length > 0;
};

/**
 * What a title's page offers, on the phone and the TV alike (RequestButton):
 * Request on a title Seerr does not know, Request more on a series it knows
 * with seasons left to ask for. A season's own request button follows it too.
 */
export const requestOffer = (
  title:
    | MovieResult
    | TvResult
    | MovieDetails
    | TvDetails
    | PersonCreditCast
    | undefined,
  mediaType: MediaType | undefined,
  permissions: number,
  { specials = false }: { specials?: boolean } = {},
): { canRequest: boolean; requestMore: boolean; offersRequest: boolean } => {
  const asNew = canRequest(title, permissions);
  const more =
    mediaType === MediaType.TV &&
    canRequestMore(title as TvDetails, permissions, { specials });
  return { canRequest: asNew, requestMore: more, offersRequest: asNew || more };
};

/**
 * The profile, folder and tags a request starts from, as in Seerr's own form
 * (AdvancedRequester): a server with no profile or folder set for anime gives
 * an anime those of any other series, but no tags. A setting naming an entry
 * the server no longer has gives none.
 */
export const requestDefaults = (
  service: ServiceCommonServerWithDetails | undefined,
  isAnime: boolean,
): {
  profile: QualityProfile | undefined;
  folder: RootFolder | undefined;
  tags: ServarrTag[];
} => {
  const server = service?.server;
  const profileId =
    (isAnime && server?.activeAnimeProfileId) || server?.activeProfileId;
  const directory =
    (isAnime && server?.activeAnimeDirectory) || server?.activeDirectory;
  const tagIds = isAnime ? server?.activeAnimeTags : server?.activeTags;
  return {
    profile: service?.profiles.find((profile) => profile.id === profileId),
    folder: service?.rootFolders.find((folder) => folder.path === directory),
    tags: service?.tags.filter((tag) => tagIds?.includes(tag.id)) ?? [],
  };
};

/**
 * The tags a request carries: the server's default tags until one is
 * toggled in the request sheet, the picked ones from then on, none included.
 */
export const requestTagIds = (
  picked: number[] | undefined,
  defaults: ServarrTag[],
): number[] => picked ?? defaults.map((tag) => tag.id);

/** The labels of the tags `ids` names, in the server's order, or undefined for none. */
export const requestTagsLabel = (
  tags: ServarrTag[],
  ids: number[],
): string | undefined =>
  tags
    .filter((tag) => ids.includes(tag.id))
    .map((tag) => tag.label)
    .join(", ") || undefined;
