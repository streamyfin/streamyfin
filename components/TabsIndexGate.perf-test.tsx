import { act } from "@testing-library/react-native";
import { getDefaultStore } from "jotai";
import { createContext, type ReactNode, useState } from "react";
import { measureRenders } from "reassure";
import TabLayout from "@/app/(auth)/(tabs)/_layout";
import { resetPerfRunState } from "@/test-utils/perfRun";
import { QueryWrapper } from "@/test-utils/queryWrapper";
import { userAtom } from "@/utils/atoms/api";

// The route's segments drive the layout through `useSegments`. A context
// stands in for the router's segment store so the scenario can navigate the
// way Expo Router notifies at runtime: consumers re-render, the elements
// above them do not. `scripts/reassure-baseline.ts` copies this file onto the
// base branch, so it must not import anything that branch lacks — the layout
// is imported, never `TabsIndexGate`.
const mockSegmentsContext = createContext<string[]>([
  "(auth)",
  "(tabs)",
  "(home)",
]);
jest.mock("expo-router", () => {
  const { useContext: readContext } = require("react");
  return {
    ...jest.requireActual("@/test-utils/expoRouter").expoRouterModule,
    useSegments: () => readContext(mockSegmentsContext),
    Redirect: () => null,
    Stack: () => null,
  };
});

jest.mock("@/components/tv/TVNavBar", () => ({ TVNavBar: () => null }));
jest.mock("@/components/music/MiniPlayerBar", () => ({
  MiniPlayerBar: () => null,
}));
// The tab of a library reads the state of the navigator around the tabs, and
// there is none here.
jest.mock("expo-router/react-navigation", () => ({
  ...jest.requireActual("expo-router/react-navigation"),
  useNavigationState: () => undefined,
}));
jest.mock("@/utils/atoms/settings", () =>
  jest.requireActual("@/test-utils/settings").makeSettingsModule(),
);

// The native tab bar is not in Jest: lightweight stand-ins that still render
// the labels, so a layout re-render keeps the cost of translation and JSX.
jest.mock("expo-router/native-tabs", () => {
  const { createElement } = require("react");
  const { Text, View } = require("react-native");
  const Trigger = ({ children }: { children?: ReactNode }) =>
    createElement(View, null, children);
  Trigger.Label = ({ children }: { children?: ReactNode }) =>
    createElement(Text, null, children);
  Trigger.Icon = () => null;
  const NativeTabs = ({ children }: { children?: ReactNode }) =>
    createElement(View, null, children);
  NativeTabs.Trigger = Trigger;
  return { NativeTabs };
});

let setSegments: (segments: string[]) => void = () => {};
const SegmentsDriver = ({ children }: { children: ReactNode }) => {
  const [segments, update] = useState<string[]>(["(auth)", "(tabs)", "(home)"]);
  setSegments = update;
  return (
    <mockSegmentsContext.Provider value={segments}>
      {children}
    </mockSegmentsContext.Provider>
  );
};

// A realistic mix of tab switches and pushes inside a tab.
const ROUTES = [
  ["(auth)", "(tabs)", "(home)"],
  ["(auth)", "(tabs)", "(home)", "items", "page"],
  ["(auth)", "(tabs)", "(search)"],
  ["(auth)", "(tabs)", "(libraries)", "items", "page"],
  ["(auth)", "(tabs)", "(more)"],
];
const NAVIGATIONS = 14;

describe("TabLayout performance", () => {
  // A navigation used to re-render this layout and recreate every tab trigger.
  test("navigating between tabs and pages", async () => {
    // The driver sits inside the measured UI on purpose: Reassure renders
    // `<Wrapper><Profiler>{ui}</Profiler></Wrapper>`, so a wrapper would put
    // the segment updates above the Profiler and count no navigation commits
    // at all, on this branch and on the baseline alike.
    await measureRenders(
      <SegmentsDriver>
        <TabLayout />
      </SegmentsDriver>,
      {
        // The tab of a library reads the user's libraries.
        wrapper: QueryWrapper,
        beforeEach: () => {
          setSegments = () => {};
          resetPerfRunState();
          // Signed out, the layout mounts no tabs.
          getDefaultStore().set(userAtom, { Id: "user-1" });
        },
        scenario: async () => {
          for (let cycle = 0; cycle < NAVIGATIONS; cycle++) {
            for (const route of ROUTES) {
              await act(async () => {
                setSegments(route);
              });
            }
          }
        },
      },
    );
  });
});
