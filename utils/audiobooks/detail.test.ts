import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { JELLYFIN_TICKS_PER_SECOND } from "@/constants/Jellyfin";
import { makeApi } from "@/test-utils/jellyfinApi";
import { bookFromParts } from "@/utils/audiobooks/books";
import { readBookParts, withBookDetail } from "@/utils/audiobooks/detail";

// The SDK puts the query in the URL.
const ITEMS = /^https:\/\/jellyfin\.example\.com\/Items\?/;
/** Kestrel's and nginx's default limit on a request line. */
const MAX_REQUEST_LINE = 8192;

const api = makeApi();

/** A file of a per track rip, with the 32 character id the server gives. */
const part = (index: number): BaseItemDto => ({
  Id: index.toString(16).padStart(32, "0"),
  Name: `Track ${index}`,
  Type: "AudioBook",
  ParentId: "folder",
  IndexNumber: index,
  RunTimeTicks: 60 * JELLYFIN_TICKS_PER_SECOND,
});

beforeEach(() => {
  api.mock.reset();
  api.mock.resetHistory();
  // The server: the items asked for, with their chapters; a request line
  // past its limit refused.
  api.mock.onGet(ITEMS).reply((config) => {
    const url = config.url ?? "";
    if (url.length > MAX_REQUEST_LINE) return [414];
    const ids = new URL(url).searchParams.getAll("ids");
    return [
      200,
      {
        Items: ids.map((Id) => ({
          Id,
          Chapters: [{ Name: Id, StartPositionTicks: 0 }],
        })),
      },
    ];
  });
});

// Found reviewing the D1 fix: every part's id went into one request.
test("reads the detail of a book of hundreds of files", async () => {
  const book = bookFromParts(Array.from({ length: 300 }, (_, i) => part(i)));

  const detailed = await withBookDetail(api, "user", book);

  expect(detailed.parts.every((p) => p.Chapters?.[0]?.Name === p.Id)).toBe(
    true,
  );
  for (const request of api.mock.history.get ?? []) {
    expect(request.url?.length).toBeLessThanOrEqual(MAX_REQUEST_LINE);
  }
});

// The resume check of the audio session has no JS timer: its limit rides the request.
test("puts the time limit it is given on each request", async () => {
  const book = bookFromParts([part(1), part(2)]);

  await readBookParts(api, "user", book, { timeout: 2_000 });

  const requests = api.mock.history.get ?? [];
  expect(requests.length).toBeGreaterThan(0);
  for (const request of requests) expect(request.timeout).toBe(2_000);
});
