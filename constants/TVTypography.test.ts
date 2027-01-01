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

// A box drawn for the default text keeps its size until the text outgrows it.
test.each([
  [TVTypographyScale.Small, 1],
  [TVTypographyScale.Default, 1],
  [TVTypographyScale.Large, 1.2],
  [TVTypographyScale.ExtraLarge, 1.4],
])("at %s, boxes grow by %d", async (scale, growth) => {
  expect(await growthAt(scale)).toBeCloseTo(growth);
});
