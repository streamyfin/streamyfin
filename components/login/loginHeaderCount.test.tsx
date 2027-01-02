// What the add server form says of the headers typed for it, before Connect.
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import i18n from "i18next";
import type React from "react";
import { initReactI18next } from "react-i18next";
import en from "@/translations/en.json";
import type { CustomHeader } from "@/utils/customHeaders";
import { Login } from "./Login";

// The count is only in the translated text.
jest.mock("react-i18next", () =>
  jest.requireActual("@/test-utils/realI18next"),
);
jest.mock("@/providers/JellyfinProvider", () => {
  const { atom } = jest.requireActual("jotai");
  return {
    apiAtom: atom(null),
    userAtom: atom(null),
    pendingAccountSaveAtom: atom(null),
    useJellyfin: () => mockJellyfin,
  };
});
const mockJellyfin = {
  quickConnectStatus: "idle",
  stopQuickConnectPolling: () => {},
};
jest.mock("@/components/JellyfinServerDiscovery", () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock("@/components/PreviousServersList", () => ({
  PreviousServersList: () => null,
}));
type HeaderSheet = React.ReactElement<{
  onChange: (headers: CustomHeader[]) => void;
}>;
const mockSheet: { open?: HeaderSheet } = {};
jest.mock("@/providers/GlobalModalProvider", () => ({
  useGlobalModal: () => ({
    showModal: (sheet: HeaderSheet) => {
      mockSheet.open = sheet;
    },
    hideModal: () => {},
    isVisible: false,
  }),
}));

const header = (key: string, value: string, enabled = true): CustomHeader => ({
  key,
  value,
  enabled,
});

beforeAll(async () => {
  await i18n.use(initReactI18next).init({
    lng: "en",
    resources: { en: { translation: en } },
    interpolation: { escapeValue: false },
  });
});

const type = async (headers: CustomHeader[]) => {
  await render(<Login />);
  await fireEvent.press(screen.getByText("Advanced: custom headers"));
  await act(async () => mockSheet.open?.props.onChange(headers));
};

// "None" next to a header just typed read as a header lost.
test("counts a header whose value holds a character that cannot be sent", async () => {
  await type([header("X-Probe", "clé")]);

  expect(screen.getByText("1 header")).toBeOnTheScreen();
  expect(screen.queryByText("None")).toBeNull();
});

test("counts the headers that can be sent along with those that cannot", async () => {
  await type([header("X-Probe", "clé"), header("X-Other", "plain")]);

  expect(screen.getByText("2 headers")).toBeOnTheScreen();
});

test("says none when no header was typed", async () => {
  await render(<Login />);

  expect(screen.getByText("None")).toBeOnTheScreen();
});

test.each([
  ["left empty", header("", "")],
  ["without a value", header("X-Probe", "")],
  ["without a name", header("", "clé")],
  ["turned off", header("X-Probe", "clé", false)],
])("does not count a row %s", async (_row, blank) => {
  await type([blank]);

  expect(screen.getByText("None")).toBeOnTheScreen();
});
