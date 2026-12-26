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
 * cancelled meanwhile fails as one does.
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
  let fails: ((params: URLSearchParams) => boolean) | undefined;

  const answer = (params: URLSearchParams) => {
    const ids = params.get("ids") ? params.getAll("ids") : [];
    const from = params.get("nameStartsWithOrGreater")?.toLowerCase();
    const found = library.filter(
      (item) =>
        (ids.length === 0 || ids.includes(item.Id ?? "")) &&
        hasAnyOf(params.getAll("genres"), item.Genres) &&
        hasAnyOf(params.getAll("tags"), item.Tags) &&
        hasAnyOf(params.getAll("years"), [String(item.ProductionYear)]) &&
        (!from || (item.Name ?? "").toLowerCase() >= from),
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
      let cancel = () => {};
      const cancelled = new Promise<never>((_, reject) => {
        cancel = () => {
          request.aborted = true;
          reject(new CanceledError());
        };
      });
      config.signal?.addEventListener?.("abort", cancel);
      await Promise.race([gate, cancelled]);
      // Answered from here on: a later cancel is not this request's.
      config.signal?.removeEventListener?.("abort", cancel);
    }
    if (fails?.(request.params)) {
      fails = undefined;
      return [503];
    }
    return [200, answer(request.params)];
  });

  return {
    api,
    seen,
    /** The requests for a list, without the counts. */
    lists: () => seen.filter(({ params }) => params.get("limit") !== "0"),
    /** The requests that only ask how many items there are. */
    counts: () => seen.filter(({ params }) => params.get("limit") === "0"),
    /** Answers the next request like this one with an error, once. */
    failOnce: (matching: (params: URLSearchParams) => boolean) => {
      fails = matching;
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
