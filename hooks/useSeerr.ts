import { useQuery } from "@tanstack/react-query";
import axios, { type AxiosError, type AxiosInstance } from "axios";
import { atom, useAtom, useAtomValue, useStore } from "jotai";
import { selectAtom } from "jotai/utils";
import inRange from "lodash/inRange";
import { Image as NativeImage } from "react-native";
import {
  SEERR_COOKIES_STORAGE_KEY,
  SEERR_PUBLIC_SETTINGS_STALE_MS,
  SEERR_USER_STORAGE_KEY,
} from "@/constants/Seerr";
import { storage } from "@/utils/mmkv";
import type { Results, User as SeerrUser } from "@/utils/seerr/types";
import "@/augmentations";
import { t } from "i18next";
import { useCallback, useMemo } from "react";
import { toast } from "sonner-native";
import { useNetworkAwareQueryClient } from "@/hooks/useNetworkAwareQueryClient";
import {
  effectiveSettingsAtom,
  pluginSettingsAtom,
  useSettings,
} from "@/utils/atoms/settings";
import {
  customHeadersVersionAtom,
  getIntegrationHeaders,
} from "@/utils/customHeaders";
import { isAbortLikeError } from "@/utils/errors";
import { logAndCaptureError, writeErrorLog, writeToLog } from "@/utils/log";
import { settleSeerrFailure } from "@/utils/seerr/errorReporting";
import { episodeStillUrl, tmdbImageUrl } from "@/utils/seerr/images";
import {
  isMovieOrTvResult,
  mediaTypeOf,
  titleOf,
  yearOf,
} from "@/utils/seerr/media";
import { seerrKeyFor } from "@/utils/seerr/pluginKey";
import { isSeerrQuery, touchedByRequest } from "@/utils/seerr/queries";
import {
  endsSeerrSession,
  lacksSeerrSession,
  sendSeerrRequest,
} from "@/utils/seerr/requestFlow";
import { seerrQueryString } from "@/utils/seerr/search";
import { rememberSeerrSession } from "@/utils/seerr/session";
import { genresOf, slidersOf } from "@/utils/seerr/sliders";
import type {
  CombinedCredit,
  DiscoverSlider,
  GenreSliderItem,
  Issue,
  MediaRequest,
  MediaRequestBody,
  MediaResultsResponse,
  MovieDetails,
  PersonDetails,
  PublicSettings,
  QuotaResponse,
  RequestResultsResponse,
  RTRating,
  SeasonWithEpisodes,
  ServiceCommonServer,
  ServiceCommonServerWithDetails,
  TvDetails,
  UserResultsResponse,
} from "@/utils/seerr/types";
import { IssueStatus, type IssueType } from "@/utils/seerr/types";
import { isVersionBelow } from "@/utils/serverUrl/semver";

interface SearchParams {
  query: string;
  page: number;
  // language: string;
}

interface SearchResults {
  page: number;
  totalPages: number;
  totalResults: number;
  results: Results[];
}

// The app's own placeholder for an image Seerr has none of. The server's
// changed name twice (overseerr_ up to Jellyseerr 2.3, jellyseerr_ up to 2.7,
// seerr_ since Seerr 3), and a name it does not know answers with its HTML
// page, a broken image.
// resolveAssetSource only answers undefined for a source it cannot read, and
// a bundled require() always resolves.
const POSTER_PLACEHOLDER =
  NativeImage.resolveAssetSource(
    require("@/assets/images/seerr-poster-placeholder.png"),
  )?.uri ?? "";

// Aborted at every sign-out, with the requests of the session it ends: the
// session cookie is the system's, taken from each answer it reads, and Seerr
// sends one with every answer (rolling sessions). A late one put the previous
// account's cookie over the next one's, which then acted in Seerr as them.
let sessionRequests = new AbortController();

export const clearSeerrStorageData = () => {
  storage.remove(SEERR_USER_STORAGE_KEY);
  storage.remove(SEERR_COOKIES_STORAGE_KEY);
};

export enum Endpoints {
  STATUS = "/status",
  API_V1 = "/api/v1",
  SEARCH = "/search",
  REQUEST = "/request",
  MEDIA = "/media",
  PERSON = "/person",
  COMBINED_CREDITS = "/combined_credits",
  MOVIE = "/movie",
  RATINGS = "/ratings",
  ISSUE = "/issue",
  USER = "/user",
  SERVICE = "/service",
  TV = "/tv",
  SETTINGS = "/settings",
  PUBLIC = "/public",
  QUOTA = "/quota",
  NETWORK = "/network",
  STUDIO = "/studio",
  GENRE_SLIDER = "/genreslider",
  DISCOVER = "/discover",
  DISCOVER_TRENDING = `${DISCOVER}/trending`,
  DISCOVER_MOVIES = `${DISCOVER}/movies`,
  DISCOVER_TV = DISCOVER + TV,
  DISCOVER_TV_NETWORK = DISCOVER + TV + NETWORK,
  DISCOVER_MOVIES_STUDIO = `${DISCOVER}${MOVIE}s${STUDIO}`,
  AUTH_JELLYFIN = "/auth/jellyfin",
  AUTH_JELLYFIN_QUICK_CONNECT_INITIATE = `${AUTH_JELLYFIN}/quickconnect/initiate`,
  AUTH_JELLYFIN_QUICK_CONNECT_AUTHENTICATE = `${AUTH_JELLYFIN}/quickconnect/authenticate`,
  USER_JELLYFIN = `${USER}/jellyfin`,
}

export type DiscoverEndpoint =
  | Endpoints.DISCOVER_TV_NETWORK
  | Endpoints.DISCOVER_TRENDING
  | Endpoints.DISCOVER_MOVIES
  | Endpoints.DISCOVER_TV;

export type TestResult =
  | {
      isValid: true;
      requiresPass: boolean;
    }
  | {
      isValid: false;
    };

const truncateForLog = (value: unknown): string | undefined => {
  if (value === null || value === undefined) return undefined;
  try {
    const text = typeof value === "string" ? value : JSON.stringify(value);
    return text.slice(0, 500);
  } catch {
    return String(value).slice(0, 500);
  }
};

export class SeerrApi {
  axios: AxiosInstance;
  /** Proxy auth headers for a Seerr behind an access gateway. */
  private customHeaders: Record<string, string>;
  /** Admin API key: authenticates every call without a session cookie. */
  private apiKey?: string;
  /**
   * The session this client was made in. Once it has ended the client sends
   * nothing more, so a sign-in in several steps stops where it was cut.
   */
  private session = sessionRequests.signal;
  /**
   * API-key calls act as the key's owner, so requests must carry the Seerr id
   * of the signed-in user to be attributed to them.
   */
  actAsUserId?: number;
  /**
   * Whether the server keeps an image cache (cacheImages, in its public settings): its images
   * then load through it, as in Seerr's own app. See withImageCache.
   */
  cacheImages = false;

  /**
   * `stillCurrent` is whether the stored session is still the client's: for one
   * that signs an account in, while that account is the one signed in to the
   * app; for useSeerr's, until another replaces it. After that the client
   * neither writes nor clears it. `onSessionExpired` is called once the
   * session is erased because Seerr no longer gets its cookie.
   */
  constructor(
    baseUrl: string,
    customHeaders?: Record<string, string>,
    apiKey?: string,
    private stillCurrent: () => boolean = () => true,
    private onSessionExpired?: () => void,
  ) {
    this.axios = axios.create({
      baseURL: baseUrl,
      withCredentials: true,
      withXSRFToken: true,
      xsrfHeaderName: "XSRF-TOKEN",
    });
    this.customHeaders = customHeaders ?? {};
    this.apiKey = apiKey;

    this.setInterceptors();
  }

  /** Whether an answer to this client may touch the stored session. */
  private ownsStoredSession(): boolean {
    return !this.session.aborted && this.stillCurrent();
  }

  private storeCookies(setCookie: string[] | undefined) {
    if (!this.ownsStoredSession()) return;
    storage.setAny(
      SEERR_COOKIES_STORAGE_KEY,
      setCookie?.flatMap((c) => c.split("; ")) ?? [],
    );
  }

  // `quiet` is for a caller the user did not prompt, a sign-in testing the
  // plugin's address: a Seerr out of reach from where the user is would
  // otherwise toast over the home screen. The failures are logged either way.
  async test({ quiet = false }: { quiet?: boolean } = {}): Promise<TestResult> {
    const user = storage.get<SeerrUser>(SEERR_USER_STORAGE_KEY);
    const cookies = storage.get<string[]>(SEERR_COOKIES_STORAGE_KEY);

    if (user && cookies) {
      return Promise.resolve({
        isValid: true,
        requiresPass: false,
      });
    }

    return await this.axios
      .get(Endpoints.API_V1 + Endpoints.STATUS)
      .then((response) => {
        const { status, headers, data } = response;
        if (inRange(status, 200, 299)) {
          if (data.version && isVersionBelow(data.version, "2.0.0")) {
            writeErrorLog(
              `Seerr version ${data.version} is below the required 2.0.0`,
            );
            if (!quiet) {
              toast.error(t("seerr.toasts.seerr_does_not_meet_requirements"));
            }
            // Return rather than throw: the catch below exists for transport
            // failures and would stack a second, misleading "could not test
            // the server URL" toast on top of this precise one.
            return {
              isValid: false,
              requiresPass: false,
            };
          }

          // Even with none sent: useSeerr builds its client on the list being
          // there, see rememberSeerrSession.
          this.storeCookies(headers["set-cookie"]);
          return {
            isValid: true,
            requiresPass: true,
          };
        }
        if (!quiet) toast.error(t("seerr.toasts.seerr_test_failed"));
        writeErrorLog(
          `Seerr returned a ${status} for url:\n${response.config.url}`,
          response.data,
        );
        return {
          isValid: false,
          requiresPass: false,
        };
      })
      .catch((e) => {
        const msg = t("seerr.toasts.failed_to_test_seerr_server_url");
        if (!quiet && !isAbortLikeError(e)) toast.error(msg);
        console.error(msg, e);
        return {
          isValid: false,
          requiresPass: false,
        };
      });
  }

  async login(username: string, password: string): Promise<SeerrUser> {
    return this.axios
      ?.post<SeerrUser>(Endpoints.API_V1 + Endpoints.AUTH_JELLYFIN, {
        username,
        password,
        email: username,
      })
      .then((response) => {
        const user = response?.data;
        if (!user) throw Error("Login failed");
        this.remember(user);
        return user;
      });
  }

  /**
   * Passwordless sign-in: resolve the Seerr account linked to a Jellyfin user
   * through GET /user/jellyfin/{jellyfinUserId}. Needs the admin API key; the
   * route 404s on Seerr servers that predate it.
   */
  async loginWithApiKey(jellyfinUserId: string): Promise<SeerrUser> {
    return this.axios
      .get<SeerrUser>(
        `${Endpoints.API_V1}${Endpoints.USER_JELLYFIN}/${jellyfinUserId}`,
      )
      .then(({ data }) => {
        if (!data) throw Error("Login failed");
        if (this.stillCurrent()) storage.setAny(SEERR_USER_STORAGE_KEY, data);
        return data;
      });
  }

  /**
   * One GET, for the cookies. Seerr with CSRF protection on hands out its token
   * on every response and expects it back on every POST, so a client that has
   * only ever POSTed never gets one. The response interceptor stores whatever
   * arrives, which is why nothing is read here.
   */
  async prime(): Promise<void> {
    await this.axios.get(Endpoints.API_V1 + Endpoints.STATUS);
  }

  /**
   * Quick Connect sign-in, first half: Seerr asks its own Jellyfin server for a
   * code, and this device approves it with the token it already holds.
   *
   * Undefined rather than a throw on a 404, which is how a Seerr older than
   * 3.4.0 says it has no such route. Only a 404 counts: a server that is down
   * must not be mistaken for one that is merely old, and a 200 whose body has
   * no code or secret is a broken 3.4.0, not a missing route, so it throws
   * rather than reading as an absent one in the log.
   */
  async initiateQuickConnect(): Promise<
    { code: string; secret: string } | undefined
  > {
    try {
      const { data } = await this.axios.post<{ code: string; secret: string }>(
        Endpoints.API_V1 + Endpoints.AUTH_JELLYFIN_QUICK_CONNECT_INITIATE,
      );
      if (data?.code && data?.secret) return data;
      throw new Error("Quick Connect initiate returned no code or secret");
    } catch (e) {
      if (axios.isAxiosError(e) && e.response?.status === 404) return undefined;
      throw e;
    }
  }

  /**
   * Quick Connect sign-in, second half: the approved secret becomes an ordinary
   * Seerr session for the Jellyfin user who approved it.
   *
   * A session per device, which is the part an API key acting as its owner
   * could never give: two devices sharing one key share one identity, and the
   * only thing separating them is a header the client fills in itself.
   *
   * Nothing is stored here, unlike the other two sign-ins. Three round trips
   * pass between the start of this flow and its end, which is long enough for
   * the user to log out or switch account, so whether the result still belongs
   * to anyone is the caller's to decide.
   */
  async authenticateQuickConnect(secret: string): Promise<SeerrUser> {
    const { data } = await this.axios.post<SeerrUser>(
      Endpoints.API_V1 + Endpoints.AUTH_JELLYFIN_QUICK_CONNECT_AUTHENTICATE,
      { secret },
    );
    if (!data) throw Error("Login failed");
    return data;
  }

  /** Persists a session this client just opened, for an account still there. */
  remember(user: SeerrUser) {
    if (this.stillCurrent()) rememberSeerrSession(storage, user);
  }

  /**
   * The rows of the server's Discover, none when what answered is not a list
   * of them (slidersOf). The body then stays in the local log, truncated, as
   * the one trace of a proxy or a server URL answering in Seerr's place.
   */
  async discoverSettings(): Promise<DiscoverSlider[]> {
    const { data } = await this.axios.get<unknown>(
      Endpoints.API_V1 + Endpoints.SETTINGS + Endpoints.DISCOVER,
    );
    if (!Array.isArray(data)) {
      writeToLog(
        "WARN",
        "Seerr discover settings are not a list",
        truncateForLog(data),
      );
    }
    return slidersOf(data);
  }

  async discover(
    endpoint: DiscoverEndpoint | string,
    params: any,
  ): Promise<SearchResults> {
    return this.axios
      ?.get<SearchResults>(Endpoints.API_V1 + endpoint, { params })
      .then(({ data }) => data);
  }

  /**
   * The genres of a genres row, none when what answered is not a list of
   * them (genresOf), with the body kept in the local log as for the sliders.
   */
  async getGenreSliders(
    endpoint: Endpoints.TV | Endpoints.MOVIE,
    params: any = undefined,
  ): Promise<GenreSliderItem[]> {
    const { data } = await this.axios.get<unknown>(
      Endpoints.API_V1 + Endpoints.DISCOVER + Endpoints.GENRE_SLIDER + endpoint,
      { params },
    );
    if (!Array.isArray(data)) {
      writeToLog(
        "WARN",
        "Seerr genre sliders are not a list",
        truncateForLog(data),
      );
    }
    return genresOf(data);
  }

  /** What the server makes public: whether it shows specials, takes partial requests. */
  async publicSettings(): Promise<PublicSettings | undefined> {
    return this.axios
      ?.get<PublicSettings>(
        `${Endpoints.API_V1}${Endpoints.SETTINGS}${Endpoints.PUBLIC}`,
      )
      .then(({ data }) => data);
  }

  /** A user's quotas. Another user's takes Manage Users and Manage Requests. */
  async userQuota(userId: number): Promise<QuotaResponse | undefined> {
    return this.axios
      ?.get<QuotaResponse>(
        `${Endpoints.API_V1}${Endpoints.USER}/${userId}${Endpoints.QUOTA}`,
      )
      .then(({ data }) => data);
  }

  async search(params: SearchParams): Promise<SearchResults> {
    // Written by hand: axios would send a space as "+", which Seerr refuses.
    return this.axios
      ?.get<SearchResults>(
        `${Endpoints.API_V1}${Endpoints.SEARCH}?${seerrQueryString({ ...params })}`,
      )
      .then(({ data }) => data);
  }

  async request(request: MediaRequestBody): Promise<MediaRequest> {
    const body =
      this.apiKey && this.actAsUserId != null && request.userId == null
        ? { ...request, userId: this.actAsUserId }
        : request;
    return this.axios
      ?.post<MediaRequest>(Endpoints.API_V1 + Endpoints.REQUEST, body)
      .then(({ data }) => data);
  }

  /**
   * What the library gained last, the way Seerr's recently added row asks
   * for it (RecentlyAddedSlider).
   */
  async recentlyAdded(): Promise<MediaResultsResponse> {
    return this.axios
      ?.get<MediaResultsResponse>(Endpoints.API_V1 + Endpoints.MEDIA, {
        params: { filter: "allavailable", take: 20, sort: "mediaAdded" },
      })
      .then(({ data }) => data);
  }

  async getRequest(id: number): Promise<MediaRequest> {
    return this.axios
      ?.get<MediaRequest>(`${Endpoints.API_V1 + Endpoints.REQUEST}/${id}`)
      .then(({ data }) => data);
  }

  async approveRequest(requestId: number): Promise<MediaRequest> {
    return this.axios
      ?.post<MediaRequest>(
        `${Endpoints.API_V1 + Endpoints.REQUEST}/${requestId}/approve`,
      )
      .then(({ data }) => data);
  }

  async declineRequest(requestId: number): Promise<MediaRequest> {
    return this.axios
      ?.post<MediaRequest>(
        `${Endpoints.API_V1 + Endpoints.REQUEST}/${requestId}/decline`,
      )
      .then(({ data }) => data);
  }

  async requests(
    // Seerr's recent requests row: the ones added last.
    params = {
      filter: "all",
      take: 10,
      sort: "added",
      skip: 0,
    },
  ): Promise<RequestResultsResponse> {
    return this.axios
      ?.get<RequestResultsResponse>(Endpoints.API_V1 + Endpoints.REQUEST, {
        params,
      })
      .then(({ data }) => data);
  }

  async movieDetails(id: number) {
    return this.axios
      ?.get<MovieDetails>(`${Endpoints.API_V1 + Endpoints.MOVIE}/${id}`)
      .then((response) => {
        return response?.data;
      });
  }

  async personDetails(id: number | string): Promise<PersonDetails> {
    return this.axios
      ?.get<PersonDetails>(`${Endpoints.API_V1 + Endpoints.PERSON}/${id}`)
      .then((response) => {
        return response?.data;
      });
  }

  async personCombinedCredits(id: number | string): Promise<CombinedCredit> {
    return this.axios
      ?.get<CombinedCredit>(
        `${
          Endpoints.API_V1 + Endpoints.PERSON
        }/${id}${Endpoints.COMBINED_CREDITS}`,
      )
      .then((response) => {
        return response?.data;
      });
  }

  async movieRatings(id: number) {
    return this.axios
      ?.get<RTRating>(
        `${Endpoints.API_V1}${Endpoints.MOVIE}/${id}${Endpoints.RATINGS}`,
      )
      .then(({ data }) => data);
  }

  async tvDetails(id: number) {
    return this.axios
      ?.get<TvDetails>(`${Endpoints.API_V1}${Endpoints.TV}/${id}`)
      .then((response) => {
        return response?.data;
      });
  }

  async tvRatings(id: number) {
    return this.axios
      ?.get<RTRating>(
        `${Endpoints.API_V1}${Endpoints.TV}/${id}${Endpoints.RATINGS}`,
      )
      .then(({ data }) => data);
  }

  async tvSeason(id: number, seasonId: number) {
    return this.axios
      ?.get<SeasonWithEpisodes>(
        `${Endpoints.API_V1}${Endpoints.TV}/${id}/season/${seasonId}`,
      )
      .then((response) => {
        return response?.data;
      });
  }

  async user(params: any) {
    return this.axios
      ?.get<UserResultsResponse>(`${Endpoints.API_V1}${Endpoints.USER}`, {
        params,
      })
      .then(({ data }) => data.results);
  }

  /** A TMDB image at one of TMDB's sizes, or the placeholder poster without a path. */
  imageProxy(path: string | null | undefined, size: string) {
    return (
      tmdbImageUrl(
        this.axios.defaults.baseURL ?? "",
        path,
        size,
        this.cacheImages,
      ) ?? POSTER_PLACEHOLDER
    );
  }

  /** This client, loading its images through the server's image cache. */
  withImageCache(): SeerrApi {
    const api = new SeerrApi(
      this.axios.defaults.baseURL ?? "",
      this.customHeaders,
      this.apiKey,
      this.stillCurrent,
      this.onSessionExpired,
    );
    api.actAsUserId = this.actAsUserId;
    api.cacheImages = true;
    return api;
  }

  /** An episode still, at a thumbnail's size. */
  episodeStill(still: string | null | undefined) {
    return episodeStillUrl(
      this.axios.defaults.baseURL ?? "",
      still,
      this.cacheImages,
    );
  }

  async submitIssue(mediaId: number, issueType: IssueType, message: string) {
    return this.axios
      ?.post<Issue>(Endpoints.API_V1 + Endpoints.ISSUE, {
        mediaId,
        issueType,
        message,
      })
      .then((response) => {
        const issue = response.data;

        if (issue.status === IssueStatus.OPEN) {
          toast.success(t("seerr.toasts.issue_submitted"));
        }
        return issue;
      });
  }

  async service(type: "radarr" | "sonarr") {
    return this.axios
      ?.get<ServiceCommonServer[]>(
        `${Endpoints.API_V1 + Endpoints.SERVICE}/${type}`,
      )
      .then(({ data }) => data);
  }

  async serviceDetails(type: "radarr" | "sonarr", id: number) {
    return this.axios
      ?.get<ServiceCommonServerWithDetails>(
        `${Endpoints.API_V1 + Endpoints.SERVICE}/${type}/${id}`,
      )
      .then(({ data }) => data);
  }

  private setInterceptors() {
    this.axios.interceptors.response.use(
      async (response) => {
        const cookies = response.headers["set-cookie"];
        if (cookies) this.storeCookies(cookies);
        return response;
      },
      (error: AxiosError) => {
        // Cut by a sign-out, which is no failure of Seerr's.
        if (isAbortLikeError(error)) return Promise.reject(error);
        const status = error.response?.status;
        const path = error.config?.url?.split("?")[0];
        if (error.response) {
          // A real server response — one capture covers the entire Seerr
          // surface. Expected answers and retries of a failure already
          // captured are marked instead, so that React Query's own error
          // handler does not report what this one passed over.
          settleSeerrFailure(error, () =>
            logAndCaptureError("Seerr response error", error, {
              status,
              // Relative URLs escape the scheme-anchored scrubber, and search
              // requests put the user's typed query in the query string.
              url: path,
            }),
          );
        } else {
          // No response = connectivity; routine when away from the server,
          // so keep it out of Sentry but in the local log trail.
          writeToLog("WARN", `Seerr unreachable: ${error.toString()}`);
        }
        if (error.response) {
          // Body stays local-only and truncated — a proxy's HTML error page
          // must not bloat the 100-entry log blob.
          writeToLog(
            "DEBUG",
            "Seerr response body",
            truncateForLog(error.response.data),
          );
        }
        const expired = lacksSeerrSession(status, error.response?.data);
        // Only a read refused means the session is gone: a request past the
        // quota is refused with a 403 too, and signed the user out of Seerr.
        // Not the session of an account that has signed in since.
        if (
          (expired || endsSeerrSession(status, error.config?.method, path)) &&
          this.ownsStoredSession()
        ) {
          clearSeerrStorageData();
          if (expired) this.onSessionExpired?.();
        }
        return Promise.reject(error);
      },
    );

    this.axios.interceptors.request.use(
      async (config) => {
        config.signal = this.session;
        // set() rather than index assignment so axios normalizes the name and
        // a differently-cased duplicate cannot be emitted twice.
        for (const [key, value] of Object.entries(this.customHeaders)) {
          config.headers.set(key, value);
        }

        if (this.apiKey) {
          config.headers.set("X-Api-Key", this.apiKey);
        }

        const cookies = storage.get<string[]>(SEERR_COOKIES_STORAGE_KEY);
        if (cookies) {
          const headerName = this.axios.defaults.xsrfHeaderName!;
          const xsrfToken = cookies
            .find((c) => c.includes(headerName))
            ?.split(`${headerName}=`)?.[1];
          if (xsrfToken) {
            config.headers[headerName] = xsrfToken;
          }
        }
        return config;
      },
      (error) => {
        logAndCaptureError("Seerr request setup failed", error);
        // Without re-rejecting, axios would proceed with an undefined config
        // and fail somewhere unrelated.
        return Promise.reject(error);
      },
    );
  }
}

const seerrUserAtom = atom(storage.get<SeerrUser>(SEERR_USER_STORAGE_KEY));

/**
 * What useSeerr builds its client on. Another object at each change, a change
 * back included: the client of an earlier one has been replaced for good.
 */
const seerrClientBasisAtom = selectAtom(
  atom((get) => {
    const { seerrServerUrl, seerrApiKey } = get(effectiveSettingsAtom);
    const plugin = get(pluginSettingsAtom);
    return {
      url: seerrServerUrl,
      apiKey: seerrKeyFor(seerrServerUrl, seerrApiKey, plugin),
      user: get(seerrUserAtom),
      headersVersion: get(customHeadersVersionAtom),
    };
  }),
  (basis) => basis,
  // By identity: the same user signed in again is another session.
  (a, b) =>
    a.url === b.url &&
    a.apiKey === b.apiKey &&
    a.user === b.user &&
    a.headersVersion === b.headersVersion,
);

/**
 * Signs out on screen a session a refused request already erased from the device
 * (`endsSeerrSession`, `lacksSeerrSession`), so that the sign-in, automatic or
 * not, can open another.
 * With an API key nothing has to be opened: the session goes back on the device.
 */
export const endErasedSeerrSessionAtom = atom(null, (get, set) => {
  const user = get(seerrUserAtom);
  if (!user || storage.get(SEERR_USER_STORAGE_KEY)) return;
  if (get(seerrClientBasisAtom).apiKey)
    storage.setAny(SEERR_USER_STORAGE_KEY, user);
  else set(seerrUserAtom, undefined);
});

/** The server's public settings, one query for every reader. */
export const seerrPublicSettingsQuery = (seerrApi: SeerrApi | undefined) => ({
  // Per server: after signing in to another one, its own settings apply.
  queryKey: ["seerr", "settings", "public", seerrApi?.axios.defaults.baseURL],
  queryFn: async () => (await seerrApi?.publicSettings()) ?? null,
  enabled: !!seerrApi,
  staleTime: SEERR_PUBLIC_SETTINGS_STALE_MS,
});

/**
 * The client with the server's image cache applied once its public settings are in. Until
 * then its images load from TMDB, Seerr's default. Another client then, so that the readers
 * that keep an image URL until the client changes build it again.
 */
export const useSeerrImageCache = (client: SeerrApi | undefined) => {
  const { data } = useQuery(seerrPublicSettingsQuery(client));
  const cacheImages = data?.cacheImages ?? false;
  return useMemo(
    () => (client && cacheImages ? client.withImageCache() : client),
    [client, cacheImages],
  );
};

export const useSeerr = () => {
  const { updateSettings } = useSettings();
  const [seerrUser, setSeerrUser] = useAtom(seerrUserAtom);
  const basis = useAtomValue(seerrClientBasisAtom);
  const queryClient = useNetworkAwareQueryClient();
  const jotaiStore = useStore();

  const client = useMemo(() => {
    const { url, apiKey, user } = basis;
    const cookies = storage.get<string[]>(SEERR_COOKIES_STORAGE_KEY);
    if (url && user && (cookies || apiKey)) {
      const api = new SeerrApi(
        url,
        getIntegrationHeaders("seerr", url),
        apiKey,
        // Reads leave together: one refused late, without the headers sent
        // since, erased the session the next client had just been given.
        () => jotaiStore.get(seerrClientBasisAtom) === basis,
        // Now rather than at the next launch: until then every read failed.
        () => jotaiStore.set(endErasedSeerrSessionAtom),
      );
      api.actAsUserId = user.id;
      return api;
    }
    return undefined;
  }, [basis, jotaiStore]);
  const seerrApi = useSeerrImageCache(client);

  const clearAllSeerrData = useCallback(async () => {
    sessionRequests.abort();
    sessionRequests = new AbortController();
    clearSeerrStorageData();
    // The cache outlives the session, on the device for a day: the next
    // Seerr would show this one's quota, seasons and settings.
    queryClient.removeQueries({
      predicate: (query) => isSeerrQuery(query.queryKey),
    });
    setSeerrUser(undefined);
    updateSettings({
      seerrServerUrl: undefined,
      seerrApiKey: undefined,
    });
  }, [queryClient]);

  // Marks what a request, an approval or a decline changed as stale, so each
  // page shows it once the user is back there, and an open sheet's quota at
  // once.
  const refreshAfterRequest = useCallback(
    (title?: { mediaType: string; mediaId: number }) =>
      queryClient.invalidateQueries({
        predicate: (query) => touchedByRequest(title)(query.queryKey),
      }),
    [queryClient],
  );

  // Resolves once Seerr has answered, for a sheet to know the request ended,
  // or at once when the same request is already on its way.
  const requestMedia = useCallback(
    (
      title: string,
      request: MediaRequestBody,
      onSuccess?: () => void,
    ): Promise<void> => {
      if (!seerrApi) return Promise.resolve();
      return sendSeerrRequest({
        key: JSON.stringify(request),
        send: () => seerrApi.request(request),
        refresh: () =>
          refreshAfterRequest({
            mediaType: request.mediaType,
            mediaId: request.mediaId,
          }),
        onOutcome: (outcome) => {
          switch (outcome.kind) {
            case "requested":
              toast.success(t("seerr.toasts.requested_item", { item: title }));
              onSuccess?.();
              break;
            case "declined":
              toast.error(
                t("seerr.toasts.you_dont_have_permission_to_request"),
              );
              break;
            case "failed":
              toast.error(
                t("seerr.toasts.something_went_wrong_requesting_media"),
              );
              break;
            // Seerr's own reason under the app's words, such as "Series
            // Quota exceeded.".
            case "refused":
              toast.error(
                t("seerr.toasts.something_went_wrong_requesting_media"),
                { description: outcome.message },
              );
              break;
          }
        },
      });
    },
    [seerrApi, refreshAfterRequest],
  );

  const seerrRegion = useMemo(
    // streamingRegion and discoverRegion exists. region doesn't
    () => seerrUser?.settings?.discoverRegion || "US",
    [seerrUser],
  );

  const seerrLocale = useMemo(() => {
    return seerrUser?.settings?.locale || "en";
  }, [seerrUser]);

  return {
    seerrApi,
    seerrUser,
    setSeerrUser,
    clearAllSeerrData,
    isSeerrMovieOrTvResult: isMovieOrTvResult,
    getTitle: titleOf,
    getYear: yearOf,
    getMediaType: mediaTypeOf,
    seerrRegion,
    seerrLocale,
    requestMedia,
    refreshAfterRequest,
  };
};
