import { act, screen } from "@testing-library/react-native";
import { createStore } from "jotai";
import { measureRenders } from "reassure";
import { SyncPlayPanel } from "@/components/syncplay/SyncPlayPanel";
import { apiAtom } from "@/providers/JellyfinProvider";
import { SyncPlayProvider, useSyncPlay } from "@/providers/SyncPlayProvider";
import type { makeApi } from "@/test-utils/jellyfinApi";
import { resetPerfRunState } from "@/test-utils/perfRun";
import { createPerfWrapper } from "@/test-utils/queryWrapper";
import type { SyncPlayGroup } from "@/utils/syncplay/types";

// The socket is the boundary; the handlers the provider subscribes are
// captured so the scenario can deliver the frames the server would.
const mockWsHandlers = new Map<string, Set<(data: unknown) => void>>();
jest.mock("@/providers/WebSocketProvider", () => ({
  useWebSocketContext: () => ({
    isConnected: true,
    subscribe: (type: string, handler: (data: unknown) => void) => {
      const handlers = mockWsHandlers.get(type) ?? new Set();
      handlers.add(handler);
      mockWsHandlers.set(type, handlers);
      return () => handlers.delete(handler);
    },
  }),
}));
jest.mock("@/utils/syncplay/availability", () => ({
  isSyncPlayAvailable: () => true,
}));

const QUEUE = Array.from({ length: 50 }, (_, index) => ({
  ItemId: `item-${index}`,
  PlaylistItemId: `playlist-${index}`,
}));

jest.mock("@/providers/JellyfinProvider", () => {
  // The api is made inside the factory: the spec's imports of the provider
  // tree evaluate the factory before the spec body runs, so a spec-scope
  // api would still be undefined here.
  const api = jest.requireActual("@/test-utils/jellyfinApi").makeApi();
  // The clock sync after a join answers GetUtcTime; the queue's title
  // lookup answers /Items with the library names the panel draws.
  api.mock.onGet(/GetUtcTime/).reply(200, {
    RequestReceptionTime: "2026-06-01T00:00:00Z",
    ResponseTransmissionTime: "2026-06-01T00:00:01Z",
  });
  api.mock.onGet(/\/Items/).reply(200, {
    Items: Array.from({ length: 50 }, (_, index) => ({
      Id: `item-${index}`,
      Name: `Queued Title ${index}`,
      Type: "Movie",
    })),
    TotalRecordCount: 50,
  });
  // Join, Ready and the rest of the session's writes.
  api.mock.onPost().reply(200, {});
  return {
    apiAtom: jest.requireActual("jotai").atom(api),
    userAtom: jest
      .requireActual("jotai")
      .atom({ Id: "user-1", Policy: { SyncPlayAccess: "All" } }),
  };
});
// The queue rows drag on drax; the double keeps them plain rows.
jest.mock(
  "react-native-drax",
  () => jest.requireActual("@/test-utils/drax").draxModule,
);

const GROUP: SyncPlayGroup = {
  GroupId: "group-1",
  GroupName: "Movie Night",
  Participants: ["user-1"],
  State: "Playing",
  LastUpdatedAt: "2026-01-01T00:00:00Z",
};

const emit = async (type: string, data: unknown) => {
  await act(async () => {
    for (const handler of [...(mockWsHandlers.get(type) ?? [])]) handler(data);
  });
};

let syncPlay: ReturnType<typeof useSyncPlay>;
const Controls = () => {
  syncPlay = useSyncPlay();
  return null;
};

const flushQueries = async () => {
  for (let i = 0; i < 5; i++) {
    await act(async () => {
      await jest.advanceTimersByTimeAsync(50);
    });
  }
};

describe("SyncPlayPanel Performance", () => {
  test("an active group's 50-item queue takes live group and command events", async () => {
    const { Wrapper } = createPerfWrapper();

    await measureRenders(
      <SyncPlayProvider>
        <SyncPlayPanel />
        <Controls />
      </SyncPlayProvider>,
      {
        wrapper: Wrapper,
        beforeEach: () => {
          mockWsHandlers.clear();
          (
            createStore().get(apiAtom) as ReturnType<typeof makeApi>
          ).mock.resetHistory();
          resetPerfRunState();
        },
        scenario: async () => {
          await act(async () => {
            await syncPlay.joinGroup(GROUP.GroupId!);
          });
          await emit("SyncPlayGroupUpdate", {
            Type: "GroupJoined",
            GroupId: GROUP.GroupId,
            Data: GROUP,
          });
          // The queue the server hands a joined group.
          await emit("SyncPlayGroupUpdate", {
            Type: "PlayQueue",
            GroupId: GROUP.GroupId,
            Data: {
              LastUpdate: "2026-06-01T00:00:00Z",
              Playlist: QUEUE,
              PlayingItemIndex: 0,
              IsPlaying: true,
            },
          });
          // Titles land once the item lookup resolves — the now-playing
          // header and the queue row both name the current item.
          await screen.findAllByText("Queued Title 0");
          await flushQueries();

          // Live group churn: member and state updates one by one.
          for (let i = 0; i < 12; i++) {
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
          // Playback commands: a burst replaces the pending one.
          for (let i = 0; i < 8; i++) {
            await emit("SyncPlayCommand", {
              GroupId: GROUP.GroupId,
              PlaylistItemId: QUEUE[0].PlaylistItemId,
              Command: i % 2 ? "Pause" : "Unpause",
              When: "2030-01-01T00:00:00Z",
              EmittedAt: "2026-06-01T00:00:00Z",
              PositionTicks: i * 10_000_000,
            });
          }
          // A queue update mid-session reorders the rows.
          await emit("SyncPlayGroupUpdate", {
            Type: "PlayQueue",
            GroupId: GROUP.GroupId,
            Data: {
              LastUpdate: "2026-06-01T01:00:00Z",
              Playlist: [...QUEUE].reverse(),
              PlayingItemIndex: 3,
              IsPlaying: true,
            },
          });
          await screen.findByText("Queued Title 49");
        },
      },
    );
  });
});
