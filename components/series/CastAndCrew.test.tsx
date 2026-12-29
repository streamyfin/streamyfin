import type { BaseItemPerson } from "@jellyfin/sdk/lib/generated-client/models";
import { render, screen } from "@testing-library/react-native";
import { CastAndCrew } from "./CastAndCrew";

jest.mock("expo-router", () => ({
  useSegments: () => ["(auth)", "(tabs)", "(home)"],
}));
jest.mock("@/hooks/useAppRouter", () => ({
  __esModule: true,
  default: () => ({ push: () => {} }),
}));
jest.mock("@/providers/JellyfinProvider", () => {
  const { atom } = jest.requireActual("jotai");
  // The cards are built from the api's base path; nothing is requested.
  return { apiAtom: atom({ basePath: "http://server" }) };
});
// Only items mode opens them, and they load most of the app.
jest.mock("@/components/common/TouchableItemRouter", () => ({}));
jest.mock("@/components/common/ItemActionSheetHost", () => ({}));
jest.mock(
  "@shopify/flash-list",
  () => jest.requireActual("@/test-utils/flashList").flashListModule,
);

const TITLE = "item_card.cast_and_crew";

const renderPeople = (people: BaseItemPerson[]) =>
  render(<CastAndCrew item={{ Id: "movie", People: people }} />);

describe("CastAndCrew", () => {
  // Crew members usually come without a Role. Merging two such credits used
  // to join the missing values into the literal text "undefined, undefined".
  test("a person credited twice without a role never reads undefined", async () => {
    await renderPeople([
      { Id: "nolan", Name: "Christopher Nolan", Type: "Director" },
      { Id: "nolan", Name: "Christopher Nolan", Type: "Writer" },
    ]);

    expect(
      screen.getByText(
        "item_card.person_kind.Director, item_card.person_kind.Writer",
      ),
    ).toBeTruthy();
  });

  test("a role next to a credit without one keeps both", async () => {
    await renderPeople([
      { Id: "eastwood", Name: "Clint Eastwood", Type: "Director" },
      { Id: "eastwood", Name: "Clint Eastwood", Type: "Actor", Role: "Walt" },
    ]);

    expect(
      screen.getByText("item_card.person_kind.Director, Walt"),
    ).toBeTruthy();
  });

  test("an actor keeps the character name alone", async () => {
    await renderPeople([
      { Id: "actor", Name: "An Actor", Type: "Actor", Role: "Hero" },
    ]);

    expect(screen.getByText("Hero")).toBeTruthy();
  });

  test("shows the title above the people", async () => {
    await renderPeople([{ Id: "actor", Name: "An Actor", Type: "Actor" }]);

    expect(screen.getByText(TITLE)).toBeTruthy();
    expect(screen.getByText("An Actor")).toBeTruthy();
  });

  // The title used to stay on the page with nothing under it.
  test("draws nothing for an item without people", async () => {
    await renderPeople([]);

    expect(screen.toJSON()).toBeNull();
  });

  test("keeps the title over the placeholders while the people load", async () => {
    await render(<CastAndCrew item={{ Id: "movie", People: [] }} loading />);

    expect(screen.getByText(TITLE)).toBeTruthy();
  });
});
