import { measureAsyncFunction } from "reassure";
import { JELLYFIN_TICKS_PER_SECOND } from "@/constants/Jellyfin";
import { SYNCPLAY_CLOCK_FAST_INTERVAL_MS } from "@/constants/SyncPlay";
import { SyncPlayController } from "./controller";
import type {
  SyncPlayGroup,
  SyncPlayPlayerState,
  SyncPlayQueue,
  SyncPlayTransport,
} from "./types";

// A SyncPlay session's steady state: the group join handshake, the fast
// clock-offset samples that follow it, the queue and command traffic of an
// active watch party, and the drift check that runs on every progress tick.
// Transport and player are in-memory adapters, so the measure is the
// controller's protocol and state work, not the network.

const epoch = Date.parse("2026-10-05T12:00:00Z");
const iso = (offset = 0) => new Date(Date.now() + offset).toISOString();
const settle = async () => {
  for (let i = 0; i < 8; i++) await Promise.resolve();
};

// Timestamps are epoch literals, not iso(): these are evaluated at module
// load, before the test pins the clock.
const group: SyncPlayGroup = {
  GroupId: "group-1",
  GroupName: "Watch party",
  Participants: ["Alice"],
  State: "Playing",
  LastUpdatedAt: new Date(epoch).toISOString(),
};

const QUEUE_ITEMS = 24;
const queue: SyncPlayQueue = {
  LastUpdate: new Date(epoch + 1_000).toISOString(),
  Playlist: Array.from({ length: QUEUE_ITEMS }, (_, index) => ({
    ItemId: `item-${index}`,
    PlaylistItemId: `pl-${index}`,
  })),
  PlayingItemIndex: 0,
  IsPlaying: true,
  Reason: "NewPlaylist",
  RepeatMode: "RepeatNone",
  ShuffleMode: "Sorted",
};

const transport: SyncPlayTransport = {
  listGroups: async () => [group],
  getGroup: async () => group,
  createGroup: async () => group,
  joinGroup: async () => {},
  leaveGroup: async () => {},
  getTime: async () => ({
    RequestReceptionTime: iso(4),
    ResponseTransmissionTime: iso(8),
  }),
  ping: async () => {},
  playItems: async () => {},
  queueItems: async () => {},
  removePlaylistItems: async () => {},
  movePlaylistItem: async () => {},
  setPlaylistItem: async () => {},
  setRepeatMode: async () => {},
  setShuffleMode: async () => {},
  setIgnoreWait: async () => {},
  pause: async () => {},
  unpause: async () => {},
  seek: async () => {},
  stop: async () => {},
  next: async () => {},
  previous: async () => {},
  ready: async () => {},
  buffering: async () => {},
};

// Roughly a thirty-item burst of group updates, queue edits, playback
// requests and progress ticks — a busy minute of a watch party.
const DRIFT_TICKS = 10;
const SESSIONS = 30;

test("syncplay session: join, clock sync, command burst, drift ticks", async () => {
  jest.setSystemTime(epoch);

  await measureAsyncFunction(
    async () => {
      for (let session = 0; session < SESSIONS; session++) {
        const state: SyncPlayPlayerState = {
          itemId: null,
          positionTicks: 0,
          isPlaying: false,
          isReady: false,
          isBuffering: false,
        };
        let seeks = 0;
        const controller = new SyncPlayController(transport, () => {});
        controller.setConnected(true);
        controller.registerPlayer({
          getState: () => state,
          pause: () => {
            state.isPlaying = false;
          },
          resume: () => {
            state.isPlaying = true;
          },
          seek: (positionTicks) => {
            state.positionTicks = positionTicks;
            seeks++;
          },
          stop: () => {
            state.itemId = null;
            state.isPlaying = false;
          },
        });
        controller.registerLauncher(async (request) => {
          state.itemId = request.itemId;
          state.positionTicks = request.startPositionTicks;
          state.isReady = true;
          state.isPlaying = true;
        });

        // Join handshake: request, server's GroupJoined (starts the clock
        // sync), and the fast offset samples it schedules.
        await controller.joinGroup(group.GroupId);
        controller.handleGroupUpdate({
          GroupId: group.GroupId,
          Type: "GroupJoined",
          Data: group,
        });
        await settle();
        for (let ping = 0; ping < 3; ping++) {
          await jest.advanceTimersByTimeAsync(SYNCPLAY_CLOCK_FAST_INTERVAL_MS);
          await settle();
        }

        // The queue arrives; the launcher puts the playing item on the
        // player.
        controller.handleGroupUpdate({
          GroupId: group.GroupId,
          Type: "PlayQueue",
          Data: queue,
        });
        await settle();

        // A burst of user requests: queue edits, a track switch, seeks.
        await controller.queueItems(["pl-5", "pl-6", "pl-7"], "Queue");
        await controller.requestPlaylistItem("pl-2");
        await controller.requestSeek(120 * JELLYFIN_TICKS_PER_SECOND);
        await controller.movePlaylistItem("pl-9", 1);
        await controller.setRepeatMode("RepeatAll");

        // A coordinated Unpause lands already late, so the controller takes
        // the catch-up path rather than scheduling it ahead.
        controller.handleCommand({
          GroupId: group.GroupId,
          PlaylistItemId: "pl-0",
          When: iso(-1_000),
          EmittedAt: iso(2_000),
          PositionTicks: 300 * JELLYFIN_TICKS_PER_SECOND,
          Command: "Unpause",
        });
        await jest.advanceTimersByTimeAsync(0);
        const seeksAfterUnpause = seeks;
        // Past the post-command grace and, per tick, the correction
        // cooldown; the decoder keeps lagging the group's clock, so every
        // tick reaches the seek.
        jest.setSystemTime(Date.now() + 60_000);
        for (let tick = 0; tick < DRIFT_TICKS; tick++) {
          state.positionTicks -= 20 * JELLYFIN_TICKS_PER_SECOND;
          controller.notifyProgress();
          jest.setSystemTime(Date.now() + 6_000);
        }
        if (seeks - seeksAfterUnpause < DRIFT_TICKS)
          throw new Error("drift never corrected");

        await controller.leaveGroup();
        controller.dispose();
      }
    },
    { beforeEach: () => globalThis.gc?.() },
  );
});
