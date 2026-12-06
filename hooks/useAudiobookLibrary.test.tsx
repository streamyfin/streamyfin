import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { renderHook, waitFor } from "@testing-library/react-native";
import { getDefaultStore } from "jotai";
import { makeApi } from "@/test-utils/jellyfinApi";
import { QueryWrapper } from "@/test-utils/queryWrapper";
import { apiAtom, userAtom } from "@/utils/atoms/api";
import { useAudiobook } from "./useAudiobookLibrary";

jest.mock("@/providers/AudiobookPlayerProvider", () => ({
  useAudiobookPlayer: () => ({ progressRevision: 0 }),
}));
jest.mock("@/providers/NetworkStatusProvider", () => ({
  useNetworkStatus: () => ({ isConnected: true, serverConnected: true }),
}));

const LIBRARY: BaseItemDto = { Id: "library", Type: "CollectionFolder" };
const folder = (Id: string, Name: string, ParentId: string): BaseItemDto => ({
  Id,
  Name,
  Type: "Folder",
  ParentId,
});
const track = (
  Id: string,
  ParentId: string,
  IndexNumber: number,
): BaseItemDto => ({
  Id,
  Name: `Track ${IndexNumber}`,
  Type: "AudioBook",
  ParentId,
  IndexNumber,
  RunTimeTicks: 36_000_000_000,
});

/** A server holding these items, answering the reads a book page makes. */
const serve = (items: BaseItemDto[]) => {
  const api = makeApi();
  const byId = new Map(items.map((item) => [item.Id, item]));
  const ancestors = (id?: string | null): BaseItemDto[] => {
    const parent = byId.get(byId.get(id ?? "")?.ParentId ?? "");
    return parent ? [parent, ...ancestors(parent.Id)] : [LIBRARY];
  };
  api.mock.onGet(/\/Items\/[^/?]+\/Ancestors/).reply((config) => {
    const id = config.url?.match(/\/Items\/([^/?]+)\//)?.[1];
    return [200, ancestors(id)];
  });
  api.mock.onGet(/\/Items\/[^/?]+\?/).reply((config) => {
    const id = config.url?.match(/\/Items\/([^/?]+)\?/)?.[1];
    return [200, byId.get(id)];
  });
  api.mock.onGet(/\/Items\?/).reply((config) => {
    const query = new URL(config.url ?? "", "https://x").searchParams;
    const parentId = query.get("parentId");
    const under = (item: BaseItemDto): boolean =>
      item.ParentId === parentId ||
      (query.get("recursive") === "true" &&
        !!byId.get(item.ParentId ?? "") &&
        under(byId.get(item.ParentId ?? "")!));
    return [200, { Items: items.filter(under) }];
  });
  getDefaultStore().set(apiAtom, api);
  getDefaultStore().set(userAtom, { Id: "user", ServerId: "server" });
};

// Reported on #2532 (D9): the page of a book ripped into disc folders showed
// the disc of the part it opened from.
test("a book's page holds every disc of the book", async () => {
  serve([
    folder("contes", "Contes humoristiques", "root"),
    folder("cd1", "CD 1", "contes"),
    folder("cd2", "CD 2", "contes"),
    track("1-1", "cd1", 1),
    track("1-2", "cd1", 2),
    track("2-1", "cd2", 1),
    track("2-2", "cd2", 2),
  ]);

  const { result } = await renderHook(() => useAudiobook("2-1"), {
    wrapper: QueryWrapper,
  });

  await waitFor(() => expect(result.current.isSuccess).toBe(true));
  expect(result.current.book?.parts.map((part) => part.Id)).toEqual([
    "1-1",
    "1-2",
    "2-1",
    "2-2",
  ]);
  expect(result.current.book?.title).toBe("Contes humoristiques");
});
