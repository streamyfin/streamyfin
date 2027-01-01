import { renderHook } from "@testing-library/react-native";
import { createStore, Provider } from "jotai";
import { createElement, type PropsWithChildren } from "react";
import { settingsAtom, TVTypographyScale } from "@/utils/atoms/settings";
import { useTVTextGrowth } from "./TVTypography";

jest.mock(
  "@/providers/JellyfinProvider",
  () =>
    jest.requireActual("@/test-utils/jellyfinProvider").jellyfinProviderModule,
);

const growthAt = async (tvTypographyScale: TVTypographyScale) => {
  const store = createStore();
  store.set(settingsAtom, { tvTypographyScale });
  const { result } = await renderHook(() => useTVTextGrowth(), {
    wrapper: ({ children }: PropsWithChildren) =>
      createElement(Provider, { store }, children),
  });
  return result.current;
};

// Boxes are drawn for 18 point text, and every size is larger than that.
test.each([
  [TVTypographyScale.Small, 1.15],
  [TVTypographyScale.Default, 23 / 18],
  [TVTypographyScale.Large, (23 * 1.15) / 18],
  [TVTypographyScale.ExtraLarge, (23 * 1.3) / 18],
])("at %s, boxes grow by %d", async (scale, growth) => {
  expect(await growthAt(scale)).toBeCloseTo(growth);
});
