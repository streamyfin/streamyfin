import { type AxiosAdapter, AxiosError } from "axios";
import { SeerrApi } from "@/hooks/useSeerr";
import {
  isMovieOrTvResult,
  mediaTypeOf,
  titleOf,
  yearOf,
} from "@/utils/seerr/media";
import { Permission } from "@/utils/seerr/permissions";
import type { User as SeerrUser } from "@/utils/seerr/types";

/**
 * The user the double signs in as: may see the recently added row, another's
 * requests and the advanced request options, so every slide and modal takes
 * its real path rather than the hidden one.
 */
export const SEERR_USER = {
  id: 1,
  displayName: "Requester",
  permissions:
    Permission.ADMIN |
    Permission.MANAGE_REQUESTS |
    Permission.REQUEST |
    Permission.REQUEST_MOVIE |
    Permission.REQUEST_TV |
    Permission.REQUEST_ADVANCED |
    Permission.REQUEST_VIEW |
    Permission.RECENT_VIEW,
  settings: { discoverRegion: "US", locale: "en" },
} as unknown as SeerrUser;

/**
 * What a spec's adapter is asked, url and query included, and what it hands
 * back: undefined answers a 404, as a route the spec did not stub would.
 */
export type SeerrReply = (asked: {
  method?: string;
  url?: string;
  params?: Record<string, unknown>;
}) => { status?: number; data?: unknown } | undefined;

/**
 * A real `SeerrApi` whose transport answers what the spec says, as the
 * GenreSlide test's `answering` does, so the client's interceptors and
 * response parsing run. A route the reply does not know answers 404.
 */
export const makeSeerrApi = (reply: SeerrReply): SeerrApi => {
  const api = new SeerrApi("https://seerr.example");
  const adapter: AxiosAdapter = async (config) => {
    const answered = reply({
      method: config.method,
      url: config.url,
      params: config.params,
    });
    const status = answered ? (answered.status ?? 200) : 404;
    const response = {
      data: answered?.data ?? {},
      status,
      statusText: answered ? "OK" : "Not Found",
      headers: {},
      config,
    };
    const validateStatus =
      config.validateStatus ?? ((code: number) => code >= 200 && code < 300);
    if (!validateStatus(status)) {
      throw new AxiosError(
        `Request failed with status code ${status}`,
        status >= 400 && status < 500
          ? AxiosError.ERR_BAD_REQUEST
          : AxiosError.ERR_BAD_RESPONSE,
        config,
        undefined,
        response,
      );
    }
    return response;
  };
  api.axios.defaults.adapter = adapter;
  return api;
};

/**
 * A `useSeerr` for a spec to stand in with, behind
 * `jest.mock("@/hooks/useSeerr", () => ({ ...requireActual, useSeerr }))`.
 *
 * The object is built once: the hook runs on every render, and one that
 * answered a fresh `requestMedia`/`seerrApi` each time would re-run the
 * effects that depend on them forever.
 */
export const makeUseSeerr = (
  seerrApi: SeerrApi,
  seerrUser: SeerrUser = SEERR_USER,
) => {
  const value = {
    seerrApi,
    seerrUser,
    setSeerrUser: () => {},
    clearAllSeerrData: async () => {},
    isSeerrMovieOrTvResult: isMovieOrTvResult,
    getTitle: titleOf,
    getYear: yearOf,
    getMediaType: mediaTypeOf,
    seerrRegion: "US",
    seerrLocale: "en",
    requestMedia: async () => {},
    refreshAfterRequest: () => {},
  };
  return () => value;
};
