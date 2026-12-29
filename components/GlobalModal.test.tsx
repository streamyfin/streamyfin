import { act, render, screen } from "@testing-library/react-native";
import { getDefaultStore } from "jotai";
import type { ComponentType, PropsWithChildren } from "react";
import { Platform, StyleSheet } from "react-native";
import { stubReactNative } from "@/test-utils/reactNative";
import { audioPanelUpAtom } from "@/utils/atoms/playerPanel";

const mockSheet = jest.fn();
jest.mock("@gorhom/bottom-sheet", () => ({
  BottomSheetModal: (props: { containerComponent?: ComponentType }) => {
    mockSheet(props);
    const Container = props.containerComponent;
    return Container ? <Container /> : null;
  },
}));
jest.mock("@/providers/GlobalModalProvider", () => ({
  useGlobalModal: () => ({
    hideModal: () => {},
    modalState: { content: null },
    modalRef: { current: null },
    isVisible: false,
  }),
}));

type Container = ComponentType<PropsWithChildren> | undefined;

const renderOn = async (os: "ios" | "android", isPad: boolean) => {
  stubReactNative({ OS: os });
  Object.defineProperty(Platform, "isPad", {
    value: isPad,
    configurable: true,
  });
  const { GlobalModal } = require("./GlobalModal");
  await render(<GlobalModal />);
  return mockSheet.mock.lastCall?.[0].containerComponent as Container;
};
const setPanel = (up: boolean) =>
  act(async () => getDefaultStore().set(audioPanelUpAtom, up));

afterEach(async () => {
  await setPanel(false);
  Object.defineProperty(Platform, "isPad", {
    value: false,
    configurable: true,
  });
});

test("on an iPad the sheet leaves the player's panel its room, and takes it back while open", async () => {
  await renderOn("ios", true);
  const end = () =>
    StyleSheet.flatten(screen.getByTestId("global-modal-page").props.style).end;
  expect(end()).toBe(0);

  await setPanel(true);
  expect(end()).toBe(410);

  await setPanel(false);
  expect(end()).toBe(0);
});

test.each([
  ["an iPhone", "ios"],
  ["Android", "android"],
] as const)("%s keeps the sheet's own container", async (_label, os) => {
  expect(await renderOn(os, false)).toBeUndefined();
});
