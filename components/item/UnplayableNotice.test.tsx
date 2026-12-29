import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { render, screen } from "@testing-library/react-native";
import { StyleSheet } from "react-native";
import { UnplayableNotice } from "./UnplayableNotice";

jest.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

describe("UnplayableNotice", () => {
  test("says an item with no file has no playable source, as an alert", async () => {
    const item: BaseItemDto = {
      Id: "gelato",
      Type: "Movie",
      LocationType: "Virtual",
    };
    await render(<UnplayableNotice item={item} />);

    expect(screen.getByRole("alert")).toBeTruthy();
    expect(screen.getByText("player.no_playable_source")).toBeTruthy();
  });

  test("says a type Streamyfin cannot play is not supported", async () => {
    const item: BaseItemDto = {
      Id: "book",
      Type: "Book",
      LocationType: "FileSystem",
    };
    await render(<UnplayableNotice item={item} />);

    expect(screen.getByText("player.unsupported_item_type")).toBeTruthy();
  });

  // withClassName hands a caller's className over as style.
  test("keeps the spacing its caller gives it", async () => {
    const item: BaseItemDto = { Id: "book", Type: "Book" };
    await render(<UnplayableNotice item={item} style={{ marginBottom: 8 }} />);

    expect(StyleSheet.flatten(screen.getByRole("alert").props.style)).toEqual(
      expect.objectContaining({ marginBottom: 8 }),
    );
  });
});
