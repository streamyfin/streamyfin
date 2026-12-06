import { act, screen } from "@testing-library/react-native";
import { Text } from "react-native";
import { measureRenders } from "reassure";
import {
  InactivityProvider,
  useInactivity,
} from "@/providers/InactivityProvider";
import { userAtom } from "@/providers/JellyfinProvider";
import { resetPerfRunState } from "@/test-utils/perfRun";
import { createPerfWrapper } from "@/test-utils/queryWrapper";
import { stubReactNative } from "@/test-utils/reactNative";
import { settingsAtom } from "@/utils/atoms/settings";

jest.mock("@/providers/JellyfinProvider", () => {
  const { atom } = jest.requireActual("jotai") as typeof import("jotai");
  const logout = async () => {};
  const jellyfin = { logout };
  return {
    userAtom: atom<{ Id: string } | null>({ Id: "user-1" }),
    useJellyfin: () => jellyfin,
  };
});
// The provider reads the timeout through useSettings and whether the local
// settings have loaded through settingsAtom, exactly as the app does.
jest.mock("@/utils/atoms/settings", () => {
  const { atom, useAtomValue } = jest.requireActual(
    "jotai",
  ) as typeof import("jotai");
  const settingsAtom = atom<{
    inactivityTimeout?: number;
    marker?: number;
  } | null>(null);
  return {
    InactivityTimeout: { Disabled: 0 },
    settingsAtom,
    useSettings: () => {
      const local = useAtomValue(settingsAtom);
      return {
        settings: { inactivityTimeout: local?.inactivityTimeout ?? 0 },
      };
    },
  };
});

const CONSUMERS = 20;
const TIMEOUT_MS = 60_000;
// Focus moves reset the timer without a commit; the settings write under it
// is the one an unrelated toggle produces.
const RESETS = 30;
const SETTING_WRITES = 15;

let controls: ReturnType<typeof useInactivity>;

// What a TV screen that holds the timer controls looks like: it reads the
// context once and stays mounted.
const Reader = ({ index }: { index: number }) => {
  useInactivity();
  return <Text>{`Reader ${index}`}</Text>;
};

const Controls = () => {
  controls = useInactivity();
  return null;
};

describe("InactivityProvider Performance", () => {
  beforeAll(() => {
    stubReactNative({ isTV: true });
  });

  test("timer resets and unrelated settings updates keep consumers quiet", async () => {
    const { Wrapper, getStore } = createPerfWrapper((store) => {
      store.set(userAtom, { Id: "user-1" } as never);
      store.set(settingsAtom, { inactivityTimeout: TIMEOUT_MS } as never);
    });

    await measureRenders(
      <InactivityProvider>
        {Array.from({ length: CONSUMERS }, (_, index) => (
          <Reader key={index} index={index} />
        ))}
        <Controls />
      </InactivityProvider>,
      {
        wrapper: Wrapper,
        beforeEach: resetPerfRunState,
        scenario: async () => {
          await screen.findByText("Reader 0");
          // D-pad focus resets: the last-activity record moves, nothing
          // renders.
          for (let i = 0; i < RESETS; i++) {
            await act(async () => controls.resetInactivityTimer());
          }
          // Settings the timer does not read: the provider re-renders on the
          // atom write while the context value stays put.
          for (let i = 0; i < SETTING_WRITES; i++) {
            await act(async () => {
              getStore().set(settingsAtom, {
                inactivityTimeout: TIMEOUT_MS,
                marker: i,
              } as never);
            });
          }
        },
      },
    );
  });
});
