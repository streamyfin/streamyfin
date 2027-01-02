import {
  RESUME_PLAYLIST_MIN_LEFT_SECONDS,
  RESUME_PLAYLIST_STALL_MS,
} from "@/constants/Playback";
import { CACHE, fakeFiles, fileSystemModule } from "@/test-utils/fileSystem";
import { makeApi } from "@/test-utils/jellyfinApi";
import { localResumePlaylist, streamRequestUrl } from "./resumePlaylist";

const VIDEO = "https://jellyfin.example.com/videos/item-1";
const MASTER = `${VIDEO}/master.m3u8?ApiKey=SECRET_TOKEN`;
const MEDIA = `${VIDEO}/main.m3u8?ApiKey=SECRET_TOKEN`;
const LOCAL = `${CACHE}/resume-playlist/session-1`;

const master = (extra = "") => `#EXTM3U
${extra}#EXT-X-STREAM-INF:BANDWIDTH=4000000
main.m3u8?ApiKey=SECRET_TOKEN
`;

/** The segments of a whole film as Jellyfin lists them, the last one shorter when `last` says so. */
const media = (seconds = 3, head = "", count = 8, last = seconds) => `#EXTM3U
#EXT-X-PLAYLIST-TYPE:VOD
#EXT-X-VERSION:3
#EXT-X-TARGETDURATION:${Math.ceil(seconds)}
#EXT-X-MEDIA-SEQUENCE:0
${head}${Array.from({ length: count }, (_, n) => `#EXTINF:${(n === count - 1 ? last : seconds).toFixed(6)}, nodesc\nhls1/main/${n}.ts?runtimeTicks=${n}\n`).join("")}#EXT-X-ENDLIST
`;

const MP4_HEADER = '#EXT-X-MAP:URI="hls1/main/-1.mp4?a=1"\n';

const serve = (mediaPlaylist: string, masterPlaylist = master()) => {
  const api = makeApi();
  api.mock.onGet(MASTER).reply(200, masterPlaylist);
  api.mock.onGet(MEDIA).reply(200, mediaPlaylist);
  api.mock.onGet(/hls1/).reply(206, "G");
  return api;
};

const open = (
  api: ReturnType<typeof makeApi>,
  startSeconds = 7.5,
  signal?: AbortSignal,
) => localResumePlaylist(api, MASTER, "session-1", startSeconds, signal);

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
      Array.from(
        { length: 8 },
        (_, n) => `${VIDEO}/hls1/main/${n}.ts?runtimeTicks=${n}`,
      ),
    );
  });

  // Asking twice for a segment that is not ready makes the server start over.
  test("leaves the segments to the player", async () => {
    const api = serve(media());
    await open(api);

    expect(api.mock.history.get.map(({ url }) => url)).toEqual([MASTER, MEDIA]);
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
    // Without one, Cloudflare could keep a 404 and give it to the player next.
    expect(last.headers?.Authorization).toBe('MediaBrowser Token=""');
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

  // The server keeps a whole number of frames in each segment, so a fractional
  // frame rate makes them a little longer than 3 s.
  describe.each([
    { fps: 23.976, seconds: 3.003, atTwoHours: 2397 },
    // Segment 2400 starts at two hours.
    { fps: 24, seconds: 3, atTwoHours: 2399 },
    { fps: 25, seconds: 3, atTwoHours: 2399 },
    { fps: 29.97, seconds: 3.003, atTwoHours: 2397 },
    { fps: 59.94, seconds: 3.003, atTwoHours: 2397 },
  ])("a film converted at $fps fps", ({ seconds, atTwoHours }) => {
    const COUNT = 2500;
    const LAST = COUNT - 1;

    test.each([
      { where: "near its start", start: 10, segment: 3 },
      {
        where: "where a segment starts",
        start: Number((43 * seconds).toFixed(3)),
        segment: 42,
      },
      // 129.129 / 3.003 comes out just under 43, 132.132 / 3.003 at 44.
      {
        where: "where the next one starts",
        start: Number((44 * seconds).toFixed(3)),
        segment: 43,
      },
      { where: "two hours in", start: 7200, segment: atTwoHours },
      {
        where: "with just enough left",
        start: LAST * seconds + 2.724 - RESUME_PLAYLIST_MIN_LEFT_SECONDS - 0.5,
        segment: LAST - 3,
      },
    ])("resumes $where", async ({ start, segment }) => {
      const ts = serve(media(seconds, "", COUNT, 2.724));
      expect(await open(ts, start)).toBe(`${LOCAL}/master.m3u8`);
      expect(fakeFiles.content(`${LOCAL}/main.m3u8`)).toContain(
        `#EXT-X-START:TIME-OFFSET=${start}\n`,
      );

      const mp4 = serve(media(seconds, MP4_HEADER, COUNT, 2.724));
      expect(await open(mp4, start)).toBe(`${LOCAL}/master.m3u8`);
      expect(mp4.mock.history.get.at(-1)?.url).toBe(
        `${VIDEO}/hls1/main/${segment}.ts?runtimeTicks=${segment}`,
      );
    });
  });

  // A copied video is cut on its own keyframes: the listed times are not the real
  // ones, and starting on them would shift the clock and the subtitles.
  test.each([
    ["at the times asked", media(6)],
    ["on regular keyframes", media(6.006)],
    [
      "on irregular keyframes",
      media(6.006).replace("#EXTINF:6.006000", "#EXTINF:3.003000"),
    ],
  ])("leaves a video copied %s on the server's playlist", async (_, copied) => {
    const api = serve(copied);

    expect(await open(api)).toBeNull();
    expect(fakeFiles.remaining()).toEqual([]);
    expect(api.mock.history.get).toHaveLength(2);
  });

  test("leaves a playlist that is still growing on the server", async () => {
    expect(
      await open(serve(media().replace("#EXT-X-ENDLIST\n", ""))),
    ).toBeNull();
  });

  // Without that line the copy would get no resume point, and stay open for nothing.
  test.each([
    ["has no type", ""],
    ["is of another type", "#EXT-X-PLAYLIST-TYPE:EVENT\n"],
  ])("leaves a playlist that %s on the server", async (_, type) => {
    const untagged = media().replace("#EXT-X-PLAYLIST-TYPE:VOD\n", type);

    expect(await open(serve(untagged))).toBeNull();
    expect(fakeFiles.remaining()).toEqual([]);
  });

  // The app itself asks for these addresses: a playlist must not choose the server.
  describe("a playlist that leads to another server", () => {
    const ELSEWHERE = "https://elsewhere.example.com";

    test("is not followed from the master", async () => {
      const api = serve(
        media(),
        master().replace("main.m3u8", `${ELSEWHERE}/main.m3u8`),
      );
      api.mock.onGet(/elsewhere/).reply(200, media());

      expect(await open(api)).toBeNull();
      expect(api.mock.history.get.map(({ url }) => url)).toEqual([MASTER]);
    });

    test("is not asked for its segment", async () => {
      const api = serve(
        media(3, MP4_HEADER).replaceAll("\nhls1/", `\n${ELSEWHERE}/hls1/`),
      );

      expect(await open(api)).toBeNull();
      expect(api.mock.history.get.map(({ url }) => url)).toEqual([
        MASTER,
        MEDIA,
      ]);
    });
  });

  // Jellyfin can sit under a path of its proxy, and a proxy can spell addresses out.
  test.each([
    ["relative", "main.m3u8"],
    ["from the root", "/jellyfin/videos/item-1/main.m3u8"],
    [
      "complete",
      "https://proxy.example.com:443/jellyfin/videos/item-1/main.m3u8",
    ],
  ])("prepares a film behind a proxy, its addresses %s", async (_, address) => {
    const video = "https://proxy.example.com/jellyfin/videos/item-1";
    const api = makeApi();
    api.update({ basePath: "https://proxy.example.com/jellyfin" });
    api.mock
      .onGet(`${video}/master.m3u8`)
      .reply(200, `#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\n${address}\n`);
    api.mock.onGet(`${video}/main.m3u8`).reply(200, media());

    expect(
      await localResumePlaylist(api, `${video}/master.m3u8`, "session-1", 7.5),
    ).toBe(`${LOCAL}/master.m3u8`);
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

  // Its addresses carry the token, and nothing would ever open it.
  test.each([
    { refused: "main.m3u8", writes: 1 },
    { refused: "master.m3u8", writes: 2 },
  ])(
    "leaves nothing behind when a full disk refuses $refused",
    async ({ refused, writes }) => {
      const { File } = fileSystemModule;
      const write = File.prototype.writeSync;
      const full = jest
        .spyOn(File.prototype, "writeSync")
        .mockImplementation(function (
          this: InstanceType<typeof File>,
          content,
        ) {
          if (this.uri.endsWith(refused)) throw new Error("ENOSPC");
          write.call(this, content);
        });

      try {
        expect(await open(serve(media()))).toBeNull();
        expect(full).toHaveBeenCalledTimes(writes);
        expect(fakeFiles.remaining()).toEqual([]);
      } finally {
        full.mockRestore();
      }
    },
  );

  // FFmpeg waits for more segments when the film ends before it has read enough,
  // and nothing closes the playlist until the file has loaded.
  describe.each([
    ["TS", ""],
    ["MP4", MP4_HEADER],
  ])("a film converted to %s", (_, head) => {
    test.each([1, 5, RESUME_PLAYLIST_MIN_LEFT_SECONDS - 0.1])(
      "keeps the server's playlist when %s s are left",
      async (left) => {
        const api = serve(media(3, head));

        expect(await open(api, 24 - left)).toBeNull();
        expect(api.mock.history.get.map(({ url }) => url)).toEqual([
          MASTER,
          MEDIA,
        ]);
      },
    );
  });

  // mpv asks for the same address next and shows its own error. To the app's
  // requests, a 401 means the session is over, and it signs the user out.
  describe.each([
    { what: "master playlist", refused: MASTER, opens: null },
    { what: "media playlist", refused: MEDIA, opens: null },
    {
      what: "MP4 segment",
      refused: /hls1/,
      opens: `${LOCAL}/master.m3u8`,
    },
  ])("a $what the server refuses", ({ refused, opens }) => {
    test("is no failed request of the app", async () => {
      const api = serve(media(3, MP4_HEADER));
      api.mock.onGet(refused).reply(401);
      const failed = jest.fn((error) => Promise.reject(error));
      api.axiosInstance.interceptors.response.use(undefined, failed);

      expect(await open(api)).toBe(opens);
      expect(failed).not.toHaveBeenCalled();
    });
  });

  describe("a server that stops answering", () => {
    beforeEach(() => jest.useFakeTimers());
    afterEach(() => jest.useRealTimers());

    test.each([
      ["master playlist", MASTER],
      ["media playlist", MEDIA],
    ])("on the %s leaves it to the player", async (_, silent) => {
      const api = serve(media());
      // The mock knows nothing of a request given up on: it is refused here.
      api.mock.onGet(silent).reply(
        ({ signal }) =>
          new Promise((_, reject) => {
            signal?.addEventListener?.("abort", () => reject(new Error()));
          }),
      );
      const opened = jest.fn();
      open(api).then(opened);

      await jest.advanceTimersByTimeAsync(RESUME_PLAYLIST_STALL_MS - 1);
      expect(opened).not.toHaveBeenCalled();
      await jest.advanceTimersByTimeAsync(1);
      expect(opened).toHaveBeenCalledWith(null);
    });

    // A long film's playlist weighs megabytes: given up on a slow link, the
    // player would have to download it again.
    test("is not one that sends a long playlist slowly", async () => {
      const api = serve(media());
      api.mock.onGet(MEDIA).reply(async (config) => {
        for (let part = 0; part < 5; part++) {
          await new Promise((resolve) =>
            setTimeout(resolve, RESUME_PLAYLIST_STALL_MS - 1),
          );
          config.onDownloadProgress?.({
            loaded: part,
            bytes: 1,
            lengthComputable: false,
          });
        }
        return [200, media()];
      });
      const opened = jest.fn();
      open(api).then(opened);

      await jest.advanceTimersByTimeAsync(RESUME_PLAYLIST_STALL_MS * 5);
      expect(opened).toHaveBeenCalledWith(`${LOCAL}/master.m3u8`);
    });
  });

  test("still starts when the segment asked ahead fails", async () => {
    const api = serve(media(3, MP4_HEADER));
    api.mock.onGet(/hls1/).networkError();

    expect(await open(api)).toBe(`${LOCAL}/master.m3u8`);
    expect(api.mock.history.get.at(-1)?.url).toBe(
      `${VIDEO}/hls1/main/2.ts?runtimeTicks=2`,
    );
  });

  // The server goes on converting a film nobody watches until it notices.
  describe("left while it is prepared", () => {
    const prepare = (head = MP4_HEADER) => {
      const api = serve(media(3, head));
      let answer = () => {};
      api.mock.onGet(/hls1/).reply(
        () =>
          new Promise((resolve) => {
            answer = () => resolve([206, "G"]);
          }),
      );
      api.mock.onDelete().reply(204);
      const leaving = new AbortController();
      const opening = open(api, 7.5, leaving.signal);
      return { api, leaving, opening, answer: () => answer() };
    };
    const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

    test("ends the conversion of this playback only", async () => {
      const { api, leaving } = prepare();
      await settle();
      leaving.abort();
      await settle();

      const [stop, ...others] = api.mock.history.delete;
      expect(others).toEqual([]);
      expect(stop.url).toBe(
        "https://jellyfin.example.com/Videos/ActiveEncodings",
      );
      expect(stop.params).toEqual({
        deviceId: "device-1",
        playSessionId: "session-1",
      });
      expect(stop.headers?.Authorization).toContain("SECRET_TOKEN");
      // Refused, it must not end the session either.
      expect(stop.validateStatus?.(401)).toBe(true);
    });

    // Jellyfin starts a conversion even for a request that was cancelled: one
    // that started just after the first stop has to be ended too.
    test("ends a conversion that started after it was left", async () => {
      const { api, leaving, opening, answer } = prepare();
      await settle();
      leaving.abort();
      answer();
      await opening;
      await settle();

      expect(api.mock.history.delete).toHaveLength(2);
    });

    test("asks for nothing more when it was left before", async () => {
      const { api, leaving, opening } = prepare();
      leaving.abort();

      expect(await opening).toBeNull();
      expect(api.mock.history.get.map(({ url }) => url)).not.toContain(MEDIA);
      expect(api.mock.history.delete).toEqual([]);
    });

    // A slow server could keep the request going until it was given up on.
    test.each([
      { playlist: "master", silent: MASTER, asked: [MASTER] },
      { playlist: "media", silent: MEDIA, asked: [MASTER, MEDIA] },
    ])(
      "stops reading the $playlist playlist at once",
      async ({ silent, asked }) => {
        const api = serve(media());
        const cancelled = jest.fn();
        api.mock.onGet(silent).reply(
          ({ signal }) =>
            new Promise((_, reject) => {
              signal?.addEventListener?.("abort", () => {
                cancelled();
                reject(new Error());
              });
            }),
        );
        const leaving = new AbortController();
        const opened = jest.fn();
        open(api, 7.5, leaving.signal).then(opened);
        await settle();
        expect(api.mock.history.get.map(({ url }) => url)).toEqual(asked);

        leaving.abort();
        await settle();

        expect(cancelled).toHaveBeenCalledTimes(1);
        expect(opened).toHaveBeenCalledWith(null);
      },
    );

    test("reads nothing for a film already left", async () => {
      const api = serve(media());

      expect(await open(api, 7.5, AbortSignal.abort())).toBeNull();
      expect(api.mock.history.get).toEqual([]);
    });

    test.each([
      { segments: "TS", head: "" },
      { segments: "MP4", head: MP4_HEADER },
    ])(
      "writes no $segments playlist when it was left before",
      async ({ head }) => {
        const { leaving, opening } = prepare(head);
        leaving.abort();

        expect(await opening).toBeNull();
        expect(fakeFiles.content(`${LOCAL}/main.m3u8`)).toBeUndefined();
        expect(fakeFiles.content(`${LOCAL}/master.m3u8`)).toBeUndefined();
      },
    );

    test("leaves the conversion of a film that opened alone", async () => {
      const { api, leaving, opening, answer } = prepare();
      await settle();
      answer();
      await opening;
      leaving.abort();
      await settle();

      expect(api.mock.history.delete).toEqual([]);
    });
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
