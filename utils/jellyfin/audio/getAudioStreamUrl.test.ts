import { makeApi } from "@/test-utils/jellyfinApi";
import { generateAudioProfile } from "@/utils/profiles/audio";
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

  // A download made without a profile (a track's, an album's, a book's) plays
  // through the audio engine: the server is asked what the engine reads.
  test("asks the server with the audio engine's profile when given none", async () => {
    const api = makeApi({
      PlaySessionId: "session-1",
      MediaSources: [{ Id: "media-1", Container: "ogg" }],
    });

    await getAudioStreamUrl(api, "user-1", "item-1");

    const asked = JSON.parse(api.mock.history.post[0].data);
    expect(asked.DeviceProfile).toEqual(generateAudioProfile());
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
