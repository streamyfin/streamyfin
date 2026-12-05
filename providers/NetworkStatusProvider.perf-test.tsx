import { act, screen } from "@testing-library/react-native";
import { Text } from "react-native";
import { measureRenders } from "reassure";
import {
  NetworkStatusProvider,
  useNetworkStatus,
} from "@/providers/NetworkStatusProvider";
import { resetPerfRunState } from "@/test-utils/perfRun";
import { createPerfWrapper } from "@/test-utils/queryWrapper";

// NetInfo is native; its listener is captured so the scenario can deliver
// the notifications the OS would.
const mockNetInfoListeners = new Set<
  (state: { isConnected: boolean | null }) => void
>();
jest.mock("@react-native-community/netinfo", () => ({
  __esModule: true,
  default: {
    addEventListener: (
      listener: (state: { isConnected: boolean | null }) => void,
    ) => {
      mockNetInfoListeners.add(listener);
      return () => mockNetInfoListeners.delete(listener);
    },
    fetch: async () => ({ isConnected: true }),
  },
}));
// The probe is the network boundary; the state built around its answer is
// what renders.
jest.mock("@/utils/serverUrl/probes/jellyfin", () => ({
  jellyfinProbe: async () => ({ status: "ok" }),
}));
// Reaching the real module pulls in expo-secure-store.
jest.mock("@/utils/customHeaders", () => ({
  customHeadersVersionAtom: jest.requireActual("jotai").atom(0),
  getJellyfinHeaders: () => ({}),
}));

const CONSUMERS = 20;
// OS notifications repeat the same reachability answer far more often than
// they change it.
const NOTIFICATIONS = 30;

const emitNetInfo = async (isConnected: boolean) => {
  await act(async () => {
    for (const listener of [...mockNetInfoListeners]) listener({ isConnected });
    // The reachability probe resolves off a promise, not a timer.
    await Promise.resolve();
  });
};

// What a connectivity-aware screen looks like: it reads the context and
// shows whether the server answers.
const Reader = ({ index }: { index: number }) => {
  const { serverConnected } = useNetworkStatus();
  return <Text>{`Reader ${index}: ${serverConnected}`}</Text>;
};

describe("NetworkStatusProvider Performance", () => {
  test("redundant network notifications keep consumers quiet", async () => {
    const { Wrapper } = createPerfWrapper();

    await measureRenders(
      <NetworkStatusProvider>
        {Array.from({ length: CONSUMERS }, (_, index) => (
          <Reader key={index} index={index} />
        ))}
      </NetworkStatusProvider>,
      {
        wrapper: Wrapper,
        beforeEach: () => {
          mockNetInfoListeners.clear();
          resetPerfRunState();
        },
        scenario: async () => {
          for (let i = 0; i < NOTIFICATIONS; i++) {
            await emitNetInfo(true);
          }
          await screen.findByText("Reader 0: true");
          // One real transition: offline, then reachable again.
          await emitNetInfo(false);
          await screen.findByText("Reader 0: false");
          await emitNetInfo(true);
          await screen.findByText("Reader 0: true");
        },
      },
    );
  });
});
