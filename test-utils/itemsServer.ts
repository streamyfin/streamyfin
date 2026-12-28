import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { CanceledError } from "axios";
import { makeApi } from "./jellyfinApi";

/** One `GET /Items` the server was sent. */
export interface SeenItemsRequest {
  params: URLSearchParams;
  /** Whether the app gave up on it before the answer. */
  aborted: boolean;
}

/** A filter the server reads as "any of these". */
const hasAnyOf = (wanted: string[], own: string[] | null | undefined) =>
  wanted.length === 0 || wanted.some((value) => own?.includes(value));

/**
 * `makeApi()` with a `GET /Items` that filters, sorts and pages `library` the
 * way Jellyfin does: genres, tags and years each match any of those given, an
 * optional field is only there when asked for, a random order is a new one on
 * every request, and items asked for by id come in an order of its own. The
 * library is listed as given, which is its ascending order, and is read on
 * every request, so a spec changes it by changing the array.
 *
 * `seen` lists the requests in order. After `hold()`, answers wait for the
 * function it returned (only those it is given a test for), and a request
 * cancelled meanwhile fails as one does.
 */
export const makeItemsServer = (library: BaseItemDto[]) => {
  const api = makeApi();
  const seen: SeenItemsRequest[] = [];
  let gate: Promise<void> | undefined;
  let isHeld = (_params: URLSearchParams) => true;
  let fails: ((params: URLSearchParams) => boolean) | undefined;

  const answer = (params: URLSearchParams) => {
    const ids = params.getAll("ids");
    const from = params.get("nameStartsWithOrGreater")?.toLowerCase();
    const below = params.get("nameLessThan")?.toLowerCase();
    const found = library.filter((item) => {
      const name = (item.Name ?? "").toLowerCase();
      return (
        (ids.length === 0 || ids.includes(item.Id ?? "")) &&
        hasAnyOf(params.getAll("genres"), item.Genres) &&
        hasAnyOf(params.getAll("tags"), item.Tags) &&
        hasAnyOf(params.getAll("years"), [String(item.ProductionYear)]) &&
        (!from || name >= from) &&
        (!below || name < below)
      );
    });
    if (params.get("sortBy") === "Random") {
      const turn = (seen.length * 7) % Math.max(found.length, 1);
      found.push(...found.splice(0, turn));
    } else if (ids.length > 0 || params.get("sortOrder") === "Descending") {
      found.reverse();
    }

    const start = Number(params.get("startIndex") ?? 0);
    const limit = Number(params.get("limit") ?? found.length);
    const fields = params.getAll("fields");
    const page = found
      .slice(start, start + limit)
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
    const params = new URL(config.url ?? "").searchParams;
    // The language filters travel beside the URL, see languageFilterRequestOptions.
    for (const [name, value] of Object.entries(config.params ?? {})) {
      params.append(name, String(value));
    }
    const request: SeenItemsRequest = { params, aborted: false };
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
