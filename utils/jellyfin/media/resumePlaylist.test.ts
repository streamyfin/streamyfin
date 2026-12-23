import { CACHE, fakeFiles } from "@/test-utils/fileSystem";
import { makeApi } from "@/test-utils/jellyfinApi";
import { localResumePlaylist, streamRequestUrl } from "./resumePlaylist";

const VIDEO = "https://jellyfin.example.com/videos/item-1";
const MASTER = `${VIDEO}/master.m3u8?ApiKey=SECRET_TOKEN`;
const LOCAL = `${CACHE}/resume-playlist/session-1`;

const master = (extra = "") => `#EXTM3U
${extra}#EXT-X-STREAM-INF:BANDWIDTH=4000000
main.m3u8?ApiKey=SECRET_TOKEN
`;

/** Four segments of `seconds`, as Jellyfin lists a whole film. */
const media = (seconds = 3, head = "") => `#EXTM3U
#EXT-X-PLAYLIST-TYPE:VOD
#EXT-X-TARGETDURATION:${seconds}
#EXT-X-MEDIA-SEQUENCE:0
${head}${[0, 1, 2, 3].map((n) => `#EXTINF:${seconds}.000000, nodesc\nhls1/main/${n}.ts?runtimeTicks=${n}\n`).join("")}#EXT-X-ENDLIST
`;

const MP4_HEADER = '#EXT-X-MAP:URI="hls1/main/-1.mp4?a=1"\n';

const serve = (mediaPlaylist: string, masterPlaylist = master()) => {
  const api = makeApi();
  api.mock.onGet(MASTER).reply(200, masterPlaylist);
  api.mock
    .onGet(`${VIDEO}/main.m3u8?ApiKey=SECRET_TOKEN`)
    .reply(200, mediaPlaylist);
  api.mock.onGet(/hls1/).reply(206, "G");
  return api;
};

const open = (api: ReturnType<typeof makeApi>, startSeconds = 7.5) =>
  localResumePlaylist(api, MASTER, "session-1", startSeconds);

beforeEach(() => fakeFiles.clear());

// FFmpeg opens a complete playlist by its first segment, whatever the start, and
// Jellyfin then converted the film's beginning before the part to resume.
describe("localResumePlaylist", () => {
  test("starts the playlist at the resume point and leaves it open, which is when FFmpeg reads the start", async () => {
    expect(await open(serve(media()))).toBe(`${LOCAL}/master.m3u8`);

    const written = fakeFiles.content(`${LOCAL}/main.m3u8`)!;
    expect(written).toContain("#EXT-X-PLAYLIST-TYPE:EVENT\n");
    expect(written).toContain("#EXT-X-START:TIME-OFFSET=7.5\n");
    expect(written).not.toContain("VOD");
    expect(written).not.toContain("#EXT-X-ENDLIST");
  });

  test("keeps every segment, by its full address", async () => {
    await open(serve(media()));

    const segments = fakeFiles
      .content(`${LOCAL}/main.m3u8`)!
      .split("\n")
      .filter((line) => line && !line.startsWith("#"));
    expect(segments).toEqual(
      [0, 1, 2, 3].map((n) => `${VIDEO}/hls1/main/${n}.ts?runtimeTicks=${n}`),
    );
  });

  // Asking twice for a segment that is not ready makes the server start over.
  test("leaves the segments to the player", async () => {
    const api = serve(media());
    await open(api);

    expect(api.mock.history.get.map(({ url }) => url)).toEqual([
      MASTER,
      `${VIDEO}/main.m3u8?ApiKey=SECRET_TOKEN`,
    ]);
  });

  // The header of MP4 segments makes the server convert from the film's start,
  // unless a conversion that already wrote it is running.
  test("waits for the MP4 segment that holds the resume point before the player asks for the header", async () => {
    const api = serve(media(3, MP4_HEADER));
    let answer = () => {};
    api.mock.onGet(/hls1/).reply(
      () =>
        new Promise((resolve) => {
          answer = () => resolve([206, "G"]);
        }),
    );
    let opened = false;
    const opening = open(api).then((uri) => {
      opened = true;
      return uri;
    });
    await new Promise((resolve) => setTimeout(resolve, 20));

    const last = api.mock.history.get.at(-1)!;
    expect(last.url).toBe(`${VIDEO}/hls1/main/2.ts?runtimeTicks=2`);
    expect(last.headers?.Range).toBe("bytes=0-0");
    // Another User-Agent would get a conversion mpv cannot use.
    expect(last.headers?.["User-Agent"]).toBe("libmpv");
    expect(opened).toBe(false);

    answer();
    expect(await opening).toBe(`${LOCAL}/master.m3u8`);
  });

  test("still opens an MP4 playlist when that segment fails", async () => {
    const api = serve(media(3, MP4_HEADER));
    api.mock.onGet(/hls1/).reply(500);

    expect(await open(api)).toBe(`${LOCAL}/master.m3u8`);
  });

  test("gives the MP4 header and the subtitle renditions their full address", async () => {
    await open(
      serve(
        media(3, MP4_HEADER),
        master(
          '#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="subs",URI="item-1/Subtitles/3/subtitles.m3u8?a=1"\n',
        ),
      ),
    );

    expect(fakeFiles.content(`${LOCAL}/main.m3u8`)).toContain(
      `#EXT-X-MAP:URI="${VIDEO}/hls1/main/-1.mp4?a=1"`,
    );
    const top = fakeFiles.content(`${LOCAL}/master.m3u8`)!;
    expect(top).toContain(
      `URI="${VIDEO}/item-1/Subtitles/3/subtitles.m3u8?a=1"`,
    );
    expect(top).toContain("\nmain.m3u8\n");
  });

  // A copied video is cut on its own keyframes: the listed times are not the real
  // ones, and starting on them would shift the clock and the subtitles.
  test("leaves a copied video on the server's playlist", async () => {
    const api = serve(media(6));

    expect(await open(api)).toBeNull();
    expect(fakeFiles.remaining()).toEqual([]);
    expect(api.mock.history.get).toHaveLength(2);
  });

  test("leaves a playlist that is still growing on the server", async () => {
    expect(
      await open(serve(media().replace("#EXT-X-ENDLIST\n", ""))),
    ).toBeNull();
  });

  // Each quality of a master is opened, so a second one would still ask for the start.
  test("leaves a master that lists several streams on the server", async () => {
    const second = "#EXT-X-STREAM-INF:BANDWIDTH=1\nother.m3u8\n";

    expect(await open(serve(media(), master() + second))).toBeNull();
  });

  test("reads the playlists of a Windows server", async () => {
    const crlf = (text: string) => text.replaceAll("\n", "\r\n");

    expect(await open(serve(crlf(media()), crlf(master())))).not.toBeNull();
    expect(fakeFiles.content(`${LOCAL}/main.m3u8`)).toContain(
      `\n${VIDEO}/hls1/main/3.ts?runtimeTicks=3\n`,
    );
  });

  test("falls back to the server's playlist when it cannot be read", async () => {
    const api = makeApi();
    api.mock.onGet(MASTER).networkError();

    expect(await open(api)).toBeNull();
  });

  test("still starts when the segment asked ahead fails", async () => {
    const api = serve(media());
    api.mock.onGet(/hls1/).networkError();

    expect(await open(api)).toBe(`${LOCAL}/master.m3u8`);
  });

  // The film on screen may be loaded again while the next one is prepared.
  test("keeps the playlist of the film on screen", async () => {
    const onScreen = `${CACHE}/resume-playlist/session-0/main.m3u8`;
    fakeFiles.add(`${CACHE}/resume-playlist`, onScreen);
    await open(serve(media()));

    expect(fakeFiles.remaining()).toContain(onScreen);
  });
});

// The segments of a local playlist still come from the server, through its proxy.
describe("streamRequestUrl", () => {
  const SERVER = "https://jellyfin.example.com";

  test("is the server for a local resume playlist", () => {
    expect(streamRequestUrl(`${LOCAL}/master.m3u8`, SERVER)).toBe(SERVER);
  });

  test("is the stream's own address otherwise", () => {
    expect(streamRequestUrl("https://tuner.example.com/1", SERVER)).toBe(
      "https://tuner.example.com/1",
    );
  });
});
