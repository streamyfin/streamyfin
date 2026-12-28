import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import {
  pluginTabBarLibrary,
  resolveTabBarLibrary,
  toTabBarLibrary,
} from "./tabBarLibrary";

const view = (over: BaseItemDto = {}): BaseItemDto => ({
  Id: "music-1",
  Name: "Music",
  Type: "CollectionFolder",
  CollectionType: "music",
  ServerId: "server-a",
  ImageTags: { Primary: "tag" },
  ...over,
});
const MUSIC = toTabBarLibrary(view());

describe("resolveTabBarLibrary", () => {
  test("shows no tab until a library is chosen", () => {
    expect(resolveTabBarLibrary(null, [view()], "server-a")).toBeNull();
    expect(resolveTabBarLibrary(undefined, undefined, "server-a")).toBeNull();
  });

  // The server's list is cached for a day at most. Music that is downloaded
  // still plays after that, and its tab has to be there.
  test("shows the stored library while the server has not answered", () => {
    expect(resolveTabBarLibrary(MUSIC, undefined, "server-a")).toBe(MUSIC);
    expect(resolveTabBarLibrary(MUSIC, null, "server-a")).toBe(MUSIC);
  });

  test("does not show another server's library while it waits", () => {
    expect(resolveTabBarLibrary(MUSIC, undefined, "server-b")).toBeNull();
    expect(resolveTabBarLibrary(MUSIC, undefined, undefined)).toBeNull();
  });

  test("takes the name the server has for it now", () => {
    expect(
      resolveTabBarLibrary(MUSIC, [view({ Name: "Musik" })], "server-a"),
    ).toEqual({ ...MUSIC, Name: "Musik" });
  });

  test("goes when the user does not see the library any more", () => {
    expect(
      resolveTabBarLibrary(MUSIC, [view({ Id: "other" })], "server-a"),
    ).toBeNull();
    expect(resolveTabBarLibrary(MUSIC, [], "server-a")).toBeNull();
  });
});

describe("pluginTabBarLibrary", () => {
  const ID = "f137a2dd21bbc1b99aa5c0f6bf02a805";

  test("takes the id the plugin sends, dashes and capitals or not", () => {
    expect(pluginTabBarLibrary(ID)).toEqual({ Id: ID });
    expect(pluginTabBarLibrary("F137A2DD-21BB-C1B9-9AA5-C0F6BF02A805")).toEqual(
      { Id: ID },
    );
  });

  test.each([undefined, null, "", " ", 7, [ID], { Id: ID }])(
    "reads %p as no library",
    (value) => expect(pluginTabBarLibrary(value)).toBeNull(),
  );

  test("shows the tab once the server lists the library, under its name", () => {
    const picked = pluginTabBarLibrary(ID);
    expect(resolveTabBarLibrary(picked, undefined, "server-a")).toBeNull();
    expect(
      resolveTabBarLibrary(picked, [view({ Id: ID })], "server-a"),
    ).toEqual({ ...MUSIC, Id: ID });
  });
});
