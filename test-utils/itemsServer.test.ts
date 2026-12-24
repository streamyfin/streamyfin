import { getLibraryApi } from "@jellyfin/sdk/lib/utils/api";
import { makeItemsServer } from "./itemsServer";

test.each([
  ["before", true],
  ["after", false],
])(
  "a request cancelled %s its answer has aborted: %s",
  async (when, aborted) => {
    const server = makeItemsServer([]);
    const release = server.hold();
    const controller = new AbortController();
    const answer = getLibraryApi(server.api)
      .getItems({ limit: 1 }, { signal: controller.signal })
      .catch(() => undefined);
    // Lets the request reach the server.
    await new Promise((resolve) => setTimeout(resolve, 0));

    if (when === "after") {
      release();
      await answer;
    }
    controller.abort();
    await answer;

    expect(server.seen.map((request) => request.aborted)).toEqual([aborted]);
  },
);
