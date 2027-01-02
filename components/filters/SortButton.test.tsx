import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { type ReactNode, useState } from "react";
import {
  SortByOption,
  type SortOption,
  SortOrderOption,
} from "@/utils/atoms/filters";
import { SortButton } from "./SortButton";

let mockShowSheet: (sheet: ReactNode) => void;
jest.mock("@/providers/GlobalModalProvider", () => ({
  useGlobalModal: () => ({
    showModal: (sheet: ReactNode) => mockShowSheet(sheet),
    hideModal: () => {},
  }),
}));

const OPTIONS: SortOption[] = [
  { key: SortByOption.Default, labelKey: "Default" },
  { key: SortByOption.SortName, labelKey: "Name" },
  { key: SortByOption.DateCreated, labelKey: "Date Added" },
  { key: SortByOption.Random, labelKey: "Random" },
];

/** A page that opens on a sort, with the list of sorts open under its chip. */
const Page = ({ opensOn, isPlaylist }: PageProps) => {
  const [sort, setSort] = useState({
    sortBy: opensOn,
    sortOrder: SortOrderOption.Ascending,
  });
  const [sheet, setSheet] = useState<ReactNode>(null);
  mockShowSheet = setSheet;
  return (
    <>
      <SortButton
        sort={sort}
        options={OPTIONS}
        defaultSortBy={opensOn}
        isPlaylist={isPlaylist}
        onChange={setSort}
      />
      {sheet}
    </>
  );
};
interface PageProps {
  opensOn: SortByOption;
  isPlaylist?: boolean;
}

const chip = () =>
  screen.getByRole("button", { name: /^library\.filters\.sort_by/ });
/** The chip as a screen reader has it: the sort, its direction, in use. */
const said = () => {
  const [, sort, direction] = chip().props.accessibilityLabel.split(", ");
  return [
    sort,
    direction?.replace("library.filters.", "") ?? "no direction",
    chip().props.accessibilityState.selected ? "in use" : "as opened",
  ].join(", ");
};
const pick = async (index: number) => {
  await act(async () => {
    fireEvent.press(screen.getAllByRole("radio")[index]);
  });
};
// The list has the sort it opened with on top, then the others in order.
const [CURRENT, , DATE_ADDED, RANDOM] = [0, 1, 2, 3];

const open = async (props: PageProps) => {
  await render(<Page {...props} />);
  await fireEvent.press(chip());
};

test("says how the list is sorted, and is in use once that changes", async () => {
  await open({ opensOn: SortByOption.SortName });
  expect(said()).toBe("Name, asc, as opened");

  await pick(DATE_ADDED);
  expect(said()).toBe("Date Added, desc, in use");

  await pick(CURRENT);
  expect(said()).toBe("Name, asc, as opened");
});

test("turns the sort around when it is pressed again", async () => {
  await open({ opensOn: SortByOption.SortName });

  expect(screen.getByText("library.filters.asc_short")).toBeTruthy();
  await pick(CURRENT);
  expect(screen.getByText("library.filters.desc_short")).toBeTruthy();
  expect(said()).toBe("Name, desc, in use");
  await pick(CURRENT);
  expect(said()).toBe("Name, asc, as opened");
});

test("has no direction for a shuffle", async () => {
  await open({ opensOn: SortByOption.SortName });

  await pick(RANDOM);
  expect(screen.queryByText(/_short$/)).toBeNull();
  expect(said()).toBe("Random, no direction, in use");
  await pick(RANDOM);
  expect(said()).toBe("Random, no direction, in use");
});

test("has no direction for a playlist in its own order", async () => {
  await open({ opensOn: SortByOption.Default, isPlaylist: true });

  await pick(CURRENT);
  expect(said()).toBe("Default, no direction, as opened");
});
