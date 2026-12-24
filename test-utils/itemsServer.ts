import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { CanceledError } from "axios";
import { makeApi } from "./jellyfinApi";

/** One `GET /Items` the server was sent. */
export interface SeenItemsRequest {
  params: URLSearchParams;
  /** Whether the app gave up on it before the answer. */
  aborted: boolean;
}

const fold = (value: string) =>
  value
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

/** A filter the server reads as "any of these". */
const hasAnyOf = (wanted: string[], own: string[] | null | undefined) =>
  wanted.length === 0 ||
  wanted.some((value) => own?.some((name) => fold(name) === fold(value)));

/**
 * `makeApi()` with a `GET /Items` that filters, sorts and pages `library` the
 * way Jellyfin does: genres and tags each match any of the names given, an
 * optional field is only there when asked for, a random order is a new one on
 * every request, and an item in `unreadable` is dropped after the page was cut,
 * which leaves that page short. With a `pageSize` it does what Jellyfin does
 * not: its pages have that many items whatever the limit.
 *
 * `seen` lists the requests in order. After `hold()`, answers wait for the
 * function it returned (only those it is given a test for), and a request
 * cancelled meanwhile fails as one does. After `fail()`, the requests it is
 * given a test for are answered 503, until the function it returned is called.
 */
export const makeItemsServer = (
  library: BaseItemDto[],
  {
    unreadable = [],
    pageSize,
  }: { unreadable?: string[]; pageSize?: number } = {},
) => {
  const api = makeApi();
  const seen: SeenItemsRequest[] = [];
  let gate: Promise<void> | undefined;
  let isHeld = (_params: URLSearchParams) => true;
  let isFailing = (_params: URLSearchParams) => false;

  const answer = (params: URLSearchParams) => {
    const ids = params.get("ids") ? params.getAll("ids") : [];
    const from = params.get("nameStartsWithOrGreater")?.toLowerCase();
    const below = params.get("nameLessThan")?.toLowerCase();
    const found = library.filter(
      (item) =>
        (ids.length === 0 || ids.includes(item.Id ?? "")) &&
        hasAnyOf(params.getAll("genres"), item.Genres) &&
        hasAnyOf(params.getAll("tags"), item.Tags) &&
        hasAnyOf(params.getAll("years"), [String(item.ProductionYear)]) &&
        (!from || (item.Name ?? "").toLowerCase() >= from) &&
        (!below || (item.Name ?? "").toLowerCase() < below),
    );
    if (params.get("sortBy") === "Random") {
      const turn = (seen.length * 7) % Math.max(found.length, 1);
      found.push(...found.splice(0, turn));
    } else if (params.get("sortOrder") === "Descending") {
      found.reverse();
    }

    const start = Number(params.get("startIndex") ?? 0);
    const limit = pageSize ?? Number(params.get("limit") ?? found.length);
    const fields = params.getAll("fields");
    const page = found
      .slice(start, start + limit)
      .filter((item) => !unreadable.includes(item.Id ?? ""))
      .map(({ Genres, Tags, MediaSources, ...item }) => ({
        ...item,
        ...(fields.includes("Genres") ? { Genres } : {}),
        ...(fields.includes("Tags") ? { Tags } : {}),
        ...(fields.includes("MediaSources") ? { MediaSources } : {}),
      }));
    return {
      Items: page,
      // Without a count the server reports the length of the page.
      TotalRecordCount:
        params.get("enableTotalRecordCount") === "false"
          ? page.length
          : found.length,
    };
  };

  api.mock.onGet(/\/Items\?/).reply(async (config) => {
    const request: SeenItemsRequest = {
      params: new URL(config.url ?? "").searchParams,
      aborted: false,
    };
    seen.push(request);
    if (gate && isHeld(request.params)) {
      const cancelled = new Promise<never>((_, reject) =>
        config.signal?.addEventListener?.("abort", () => {
          request.aborted = true;
          reject(new CanceledError());
        }),
      );
      await Promise.race([gate, cancelled]);
    }
    if (isFailing(request.params)) return [503, {}];
    return [200, answer(request.params)];
  });

  return {
    api,
    seen,
    /** The requests for a list, without the counts. */
    lists: () => seen.filter(({ params }) => params.get("limit") !== "0"),
    /** The requests that only ask how many items there are. */
    counts: () => seen.filter(({ params }) => params.get("limit") === "0"),
    fail: (matching: (params: URLSearchParams) => boolean) => {
      isFailing = matching;
      return () => {
        isFailing = () => false;
      };
    },
    hold: (matching = (_params: URLSearchParams) => true) => {
      isHeld = matching;
      let release = () => {};
      gate = new Promise((resolve) => {
        release = () => {
          gate = undefined;
          resolve();
        };
      });
      return release;
    },
  };
};
