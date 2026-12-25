import { stubReactNative } from "@/test-utils/reactNative";

// Stub react-native at the module boundary — pulled in transitively via the
// track player device profile.
stubReactNative();
jest.mock(
  "expo",
  () => jest.requireActual("@/test-utils/stubModules").expoWithoutNativeModule,
);

import { makeApi } from "@/test-utils/jellyfinApi";
import { getAudioStreamUrl } from "./getAudioStreamUrl";

describe("getAudioStreamUrl", () => {
  test("direct stream URL authenticates with ApiKey", async () => {
    const api = makeApi({
      PlaySessionId: "session-1",
      MediaSources: [{ Id: "media-1", Container: "flac" }],
    });

    const result = await getAudioStreamUrl(api, "user-1", "item-1");

    const url = new URL(result!.url);
    expect(url.searchParams.get("ApiKey")).toBe("SECRET_TOKEN");
  });

  test("asks the server with the device profile it is given", async () => {
    const api = makeApi({
      PlaySessionId: "session-1",
      MediaSources: [
        { Id: "media-1", TranscodingUrl: "/audio/item-1/master.m3u8?a=1" },
      ],
    });
    const profile = { Name: "a book's" };

    const result = await getAudioStreamUrl(api, "user-1", "item-1", profile);

    const asked = JSON.parse(api.mock.history.post[0].data);
    expect(asked.DeviceProfile).toEqual(profile);
    expect(result?.url).toBe(
      "https://jellyfin.example.com/audio/item-1/master.m3u8?a=1",
    );
  });
});
