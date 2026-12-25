import { createStore } from "jotai";
import { clearMmkv } from "@/test-utils/mmkv";
import {
  audioPanelUpAtom,
  playerPanelPinnedAtom,
  playerPanelShownAtom,
  remotePanelUpAtom,
} from "./playerPanel";

beforeEach(clearMmkv);

test("the panel is kept open until it is closed", () => {
  expect(createStore().get(playerPanelPinnedAtom)).toBe(true);
});

test("a panel closed stays closed once the app starts again", () => {
  const store = createStore();
  store.set(playerPanelPinnedAtom, false);

  expect(store.get(playerPanelPinnedAtom)).toBe(false);
  expect(createStore().get(playerPanelPinnedAtom)).toBe(false);

  store.set(playerPanelPinnedAtom, true);
  expect(createStore().get(playerPanelPinnedAtom)).toBe(true);
});

test.each([
  [false, false, false],
  [true, false, true],
  [false, true, true],
])("audio panel %s, remote panel %s: a panel shows %s", (audio, tv, shown) => {
  const store = createStore();
  store.set(audioPanelUpAtom, audio);
  store.set(remotePanelUpAtom, tv);

  expect(store.get(playerPanelShownAtom)).toBe(shown);
});
