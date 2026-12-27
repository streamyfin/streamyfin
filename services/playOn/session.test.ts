import {
  GeneralCommandType,
  type SessionInfoDto,
} from "@jellyfin/sdk/lib/generated-client/models";
import { RECEIVER_NEXT_ITEM_WAIT_MS } from "@/constants/Cast";
import { PLAY_ON_BETWEEN_ITEMS_MS, PLAY_ON_HANG_MS } from "@/constants/PlayOn";
import {
  deviceHangs,
  type FollowedDevice,
  followDevice,
  mayControlSession,
  NOT_FOLLOWED,
  phaseOfDevice,
  playOnCapabilities,
  playOnDevices,
  playRequestOfDevice,
  recordOfDevice,
  sessionOfDevice,
} from "./session";

const TICKS = 10_000_000;

const session = (more: SessionInfoDto = {}): SessionInfoDto => ({
  Id: "session-1",
  DeviceId: "tablet",
  DeviceName: "Kitchen",
  Client: "Jellyfin Web",
  SupportedCommands: [],
  ...more,
});

const playing = (
  positionSec: number,
  { state = {}, ...more }: SessionInfoDto & { state?: object } = {},
): SessionInfoDto =>
  session({
    NowPlayingItem: {
      Id: "film",
      Name: "Film",
      Type: "Movie",
      MediaType: "Video",
      RunTimeTicks: 600 * TICKS,
    },
    PlayState: { PositionTicks: positionSec * TICKS, CanSeek: true, ...state },
    LastPlaybackCheckIn: "2026-01-01T00:00:00Z",
    ...more,
  });

const phaseOf = (
  followed: FollowedDevice,
  now: number,
  { stopAsked = false, isLast = false } = {},
) => phaseOfDevice(followed, now, { stopAsked, isLast });

const follow = (...answers: [number, SessionInfoDto | null][]) =>
  answers.reduce<FollowedDevice>(
    (followed, [at, answer]) => followDevice(followed, answer, at),
    NOT_FOLLOWED,
  );

describe("the list of devices", () => {
  test("leaves this device out and orders by name, whichever was active last", () => {
    const devices = playOnDevices(
      [
        session({ DeviceId: "here", DeviceName: "This phone" }),
        session({ DeviceId: "tv", DeviceName: "Living room" }),
        session({ DeviceId: "tablet", DeviceName: "bedroom", Client: null }),
      ],
      "here",
      "en",
    );
    expect(devices).toEqual([
      { id: "playon:tablet", name: "bedroom", client: null, volume: false },
      {
        id: "playon:tv",
        name: "Living room",
        client: "Jellyfin Web",
        volume: false,
      },
    ]);
  });

  test("keeps two devices of one name in one order", () => {
    const ids = (order: string[]) =>
      playOnDevices(
        order.map((DeviceId) => session({ DeviceId })),
        "here",
        "en",
      ).map(({ id }) => id);
    expect(ids(["a", "b"])).toEqual(ids(["b", "a"]));
  });

  test("shows a device signed in twice once, and controls its session that plays", () => {
    const sessions = [session(), playing(5, { Id: "session-2" })];
    expect(playOnDevices(sessions, "here", "en")).toHaveLength(1);
    expect(sessionOfDevice(sessions, "playon:tablet")?.Id).toBe("session-2");
    expect(sessionOfDevice(sessions, "playon:other")).toBeNull();
  });

  // The row and the presses are of one session, in whatever order the server lists them.
  test("says of it what the session that is controlled takes", () => {
    const both = [
      session({ SupportedCommands: [] }),
      playing(5, { Id: "session-2", SupportedCommands: ["SetVolume"] }),
    ];
    for (const sessions of [both, [...both].reverse()])
      expect(playOnDevices(sessions, "here", "en")).toMatchObject([
        { volume: true },
      ]);
  });
});

describe("whom the user may control", () => {
  const user = { Id: "me" };
  test.each<[string, SessionInfoDto, object, boolean]>([
    ["their own device", { UserId: "me" }, {}, true],
    ["someone else's", { UserId: "other" }, {}, false],
    [
      "someone else's with the right to",
      { UserId: "other" },
      { Policy: { EnableRemoteControlOfOtherUsers: true } },
      true,
    ],
    [
      "someone else's they were added to",
      { UserId: "other", AdditionalUsers: [{ UserId: "me" }] },
      {},
      true,
    ],
    ["this device", { UserId: "me", DeviceId: "here" }, {}, false],
    [
      "one with no control connection",
      { UserId: "me", SupportsRemoteControl: false },
      {},
      false,
    ],
  ])("%s", (_name, more, policy, expected) => {
    expect(
      mayControlSession(
        session({ SupportsRemoteControl: true, ...more }),
        { ...user, ...policy },
        "here",
      ),
    ).toBe(expected);
  });
});

test("offers only what the device says it takes", () => {
  expect(playOnCapabilities(session())).toMatchObject({
    seek: false,
    volume: false,
    mute: false,
    navigate: false,
    text: false,
    message: false,
  });
  const capabilities = playOnCapabilities(
    playing(0, {
      SupportedCommands: [
        GeneralCommandType.SetVolume,
        // Half of what muting takes.
        GeneralCommandType.Mute,
        GeneralCommandType.SetSubtitleStreamIndex,
        GeneralCommandType.SendString,
      ],
    }),
  );
  expect(capabilities).toMatchObject({
    seek: true,
    skip: true,
    volume: true,
    mute: false,
    audioTracks: false,
    subtitleTracks: true,
    text: true,
  });
});

describe("what the device plays", () => {
  test("nothing before it played anything", () => {
    const followed = follow([0, session()]);
    expect(phaseOf(followed, 0)).toBe("none");
    expect(recordOfDevice(followed)).toMatchObject({
      itemId: null,
      title: null,
      volume: null,
      goesOnHere: false,
    });
  });

  test("its item, position, tracks and volume", () => {
    const followed = follow([
      0,
      playing(30, {
        state: {
          IsPaused: true,
          IsMuted: true,
          VolumeLevel: 40,
          AudioStreamIndex: 1,
          SubtitleStreamIndex: 3,
          PlayMethod: "Transcode",
        },
      }),
    ]);
    expect(phaseOf(followed, 0)).toBe("paused");
    expect(recordOfDevice(followed)).toMatchObject({
      itemId: "film",
      title: "Film",
      playMethod: "Transcode",
      positionSec: 30,
      durationSec: 600,
      audioIndex: 1,
      subtitleIndex: 3,
      volume: 0.4,
      muted: true,
      goesOnHere: true,
    });
  });

  test.each<[string, number, boolean, number, string]>([
    // Others follow, or may: the next one can take a slow server some seconds to start.
    ["the end of an item", 595, false, RECEIVER_NEXT_ITEM_WAIT_MS, "ended"],
    ["the end of the last", 595, true, PLAY_ON_BETWEEN_ITEMS_MS, "ended"],
    ["the middle of one", 100, false, PLAY_ON_BETWEEN_ITEMS_MS, "stopped"],
  ])("plays nothing for a while after %s", (_name, at, isLast, wait, after) => {
    const followed = follow([0, playing(at)], [1_000, session()]);
    expect(phaseOf(followed, 1_000 + wait - 1, { isLast })).toBe("between");
    expect(phaseOf(followed, 1_000 + wait, { isLast })).toBe(after);
    // What it played stays, for a play to go on with.
    expect(recordOfDevice(followed).itemId).toBe("film");
  });

  test("a stop asked from here has no next item to wait for", () => {
    const followed = follow([0, playing(100)], [1_000, session()]);
    expect(phaseOf(followed, 1_000, { stopAsked: true })).toBe("stopped");
  });

  test("the next item ends the wait", () => {
    const next = playing(0);
    const followed = follow(
      [0, playing(595)],
      [1_000, session()],
      [2_000, { ...next, NowPlayingItem: { Id: "next" } }],
    );
    expect(phaseOf(followed, 2_000)).toBe("playing");
    expect(recordOfDevice(followed).itemId).toBe("next");
  });

  test("keeps what is known while the server's answer misses the device", () => {
    const followed = follow([0, playing(10)], [1_000, null], [2_000, null]);
    expect(followed.missingSince).toBe(1_000);
    expect(recordOfDevice(followed).positionSec).toBe(10);
    expect(followDevice(followed, playing(20), 3_000).missingSince).toBeNull();
  });
});

describe("a device that hangs", () => {
  // The server moves the position on by itself: only the check-in tells.
  test("is one whose check-in stands still while it says it plays", () => {
    const followed = follow([0, playing(10)], [PLAY_ON_HANG_MS, playing(55)]);
    expect(deviceHangs(followed, PLAY_ON_HANG_MS - 1)).toBe(false);
    expect(deviceHangs(followed, PLAY_ON_HANG_MS)).toBe(true);
  });

  test("is not one that checks in", () => {
    const followed = follow(
      [0, playing(10)],
      [
        PLAY_ON_HANG_MS,
        playing(55, { LastPlaybackCheckIn: "2026-01-01T00:00:45Z" }),
      ],
    );
    expect(deviceHangs(followed, PLAY_ON_HANG_MS)).toBe(false);
  });

  test("is not one paused, however long, nor one that just went on from it", () => {
    const paused = playing(10, { state: { IsPaused: true } });
    const followed = follow([0, paused], [PLAY_ON_HANG_MS, paused]);
    expect(deviceHangs(followed, 2 * PLAY_ON_HANG_MS)).toBe(false);
    const again = followDevice(followed, playing(10), 2 * PLAY_ON_HANG_MS);
    expect(deviceHangs(again, 2 * PLAY_ON_HANG_MS)).toBe(false);
  });
});

describe("continuing here", () => {
  const requestOf = (answer: SessionInfoDto) => {
    const { played } = follow([0, answer]);
    return played && playRequestOfDevice(played);
  };

  test("takes the version, the tracks and the position", () => {
    expect(
      requestOf(
        playing(61.5, {
          state: {
            MediaSourceId: "version-2",
            AudioStreamIndex: 2,
            SubtitleStreamIndex: -1,
          },
        }),
      ),
    ).toEqual({
      itemId: "film",
      mediaSourceId: "version-2",
      audioIndex: 2,
      subtitleIndex: -1,
      playbackPositionTicks: 61.5 * TICKS,
    });
  });

  test("leaves tracks the device does not name to this phone's settings", () => {
    expect(requestOf(playing(1))).toMatchObject({
      audioIndex: undefined,
      subtitleIndex: undefined,
    });
  });

  test("is nothing for live TV", () => {
    expect(
      requestOf(playing(1, { state: { LiveStreamId: "live" } })),
    ).toBeNull();
  });
});
