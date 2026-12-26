import { act, screen } from "@testing-library/react-native";
import { memo } from "react";
import { Text } from "react-native";
import { measureRenders } from "reassure";
import { JELLYFIN_TICKS_PER_SECOND } from "@/constants/Jellyfin";
import { SyncPlayProvider, useSyncPlay } from "@/providers/SyncPlayProvider";
import { resetPerfRunState } from "@/test-utils/perfRun";
import { createPerfWrapper } from "@/test-utils/queryWrapper";
import type { SyncPlayGroup } from "@/utils/syncplay/types";

// The socket is the boundary; the handlers the provider subscribes are
// captured so the scenario can deliver the frames the server would.
const mockWsHandlers = new Map<string, Set<(data: unknown) => void>>();
const mockWsContext = {
  isConnected: true,
  subscribe: (type: string, handler: (data: unknown) => void) => {
    const handlers = mockWsHandlers.get(type) ?? new Set();
    handlers.add(handler);
    mockWsHandlers.set(type, handlers);
    return () => handlers.delete(handler);
  },
};
jest.mock("@/providers/WebSocketProvider", () => ({
  useWebSocketContext: () => mockWsContext,
}));
jest.mock("@/utils/syncplay/availability", () => ({
  isSyncPlayAvailable: () => true,
}));
jest.mock("@/providers/JellyfinProvider", () => ({
  apiAtom: jest.requireActual("jotai").atom(
    // The clock sync after a join reads the server's UTC time; everything
    // else answers with the same body unused.
    jest.requireActual("@/test-utils/jellyfinApi").makeApi({
      RequestReceptionTime: "2026-06-01T00:00:00Z",
      ResponseTransmissionTime: "2026-06-01T00:00:01Z",
    }),
  ),
  userAtom: jest
    .requireActual("jotai")
    .atom({ Id: "user-1", Policy: { SyncPlayAccess: "All" } }),
}));

const CONSUMERS = 15;
// Screens that never join a group still mount under the provider.
const UNRELATED = 10;
const GROUP_UPDATES = 20;
const COMMANDS = 10;
const CLOCK_EPOCH = Date.parse("2026-06-01T00:00:00Z");
const QUEUE_ITEM = {
  ItemId: "item-0",
  PlaylistItemId: "playlist-0",
};

const GROUP: SyncPlayGroup = {
  GroupId: "group-1",
  GroupName: "Movie Night",
  Participants: ["user-1"],
  State: "Idle",
  LastUpdatedAt: "2026-01-01T00:00:00Z",
};

const emit = async (type: string, data: unknown) => {
  await act(async () => {
    for (const handler of [...(mockWsHandlers.get(type) ?? [])]) handler(data);
  });
};

// What the SyncPlay panel looks like: it reads the context and shows the
// group it would join.
const Subscriber = ({ index }: { index: number }) => {
  const { group, groupState } = useSyncPlay();
  return (
    <Text>{`Sub ${index}: ${group?.GroupName ?? "none"} ${groupState ?? "-"}`}</Text>
  );
};

// A screen that never touches the context: it renders once, at mount.
const Unrelated = memo(({ index }: { index: number }) => (
  <Text>{`Unrelated ${index}`}</Text>
));

let syncPlay: ReturnType<typeof useSyncPlay>;
const Controls = () => {
  syncPlay = useSyncPlay();
  return null;
};

describe("SyncPlayProvider Performance", () => {
  test("group updates and command bursts re-render only the subscribers", async () => {
    const { Wrapper } = createPerfWrapper();

    await measureRenders(
      <SyncPlayProvider>
        {Array.from({ length: CONSUMERS }, (_, index) => (
          <Subscriber key={`s${index}`} index={index} />
        ))}
        {Array.from({ length: UNRELATED }, (_, index) => (
          <Unrelated key={`u${index}`} index={index} />
        ))}
        <Controls />
      </SyncPlayProvider>,
      {
        wrapper: Wrapper,
        beforeEach: () => {
          mockWsHandlers.clear();
          resetPerfRunState();
          jest.setSystemTime(CLOCK_EPOCH);
        },
        scenario: async () => {
          await screen.findByText("Sub 0: none -");
          await act(async () => {
            await syncPlay.joinGroup(GROUP.GroupId!);
          });
          await emit("SyncPlayGroupUpdate", {
            Type: "GroupJoined",
            GroupId: GROUP.GroupId,
            Data: GROUP,
          });
          await screen.findByText("Sub 0: Movie Night Idle");
          const playerState = {
            itemId: QUEUE_ITEM.ItemId as string | null,
            positionTicks: 0,
            isPlaying: true,
            isReady: true,
            isBuffering: false,
          };
          syncPlay.registerPlayer({
            getState: () => playerState,
            pause: () => {
              playerState.isPlaying = false;
            },
            resume: () => {
              playerState.isPlaying = true;
            },
            seek: (positionTicks) => {
              playerState.positionTicks = positionTicks;
            },
            stop: () => {
              playerState.itemId = null;
              playerState.isPlaying = false;
            },
          });
          await emit("SyncPlayGroupUpdate", {
            Type: "PlayQueue",
            GroupId: GROUP.GroupId,
            Data: {
              LastUpdate: new Date(Date.now()).toISOString(),
              Playlist: [QUEUE_ITEM],
              PlayingItemIndex: 0,
              IsPlaying: true,
            },
          });
          // Live group churn: member and state updates land one by one.
          for (let i = 0; i < GROUP_UPDATES; i++) {
            await emit("SyncPlayGroupUpdate", {
              Type: "GroupUpdate",
              GroupId: GROUP.GroupId,
              Data: {
                ...GROUP,
                State: i % 2 ? "Playing" : "Paused",
                Participants: ["user-1", `user-${i}`],
              },
            });
          }
          // Playback commands: scheduled against the clock, a burst replaces
          // the pending one before a Stop ends the session.
          const emittedAt = new Date(Date.now()).toISOString();
          const clearTimeoutSpy = jest.spyOn(globalThis, "clearTimeout");
          try {
            for (let i = 0; i < COMMANDS; i++) {
              await emit("SyncPlayCommand", {
                GroupId: GROUP.GroupId,
                PlaylistItemId: QUEUE_ITEM.PlaylistItemId,
                Command: i % 2 ? "Pause" : "Unpause",
                When: new Date(Date.now() + 5_000 + i * 100).toISOString(),
                EmittedAt: emittedAt,
                PositionTicks: i * JELLYFIN_TICKS_PER_SECOND,
              });
            }
            await emit("SyncPlayCommand", {
              GroupId: GROUP.GroupId,
              Command: "Stop",
              When: new Date(Date.now() + 5_000 + COMMANDS * 100).toISOString(),
              EmittedAt: emittedAt,
            });
            expect(clearTimeoutSpy).toHaveBeenCalledTimes(COMMANDS);
          } finally {
            clearTimeoutSpy.mockRestore();
          }
        },
      },
    );
  });
});
