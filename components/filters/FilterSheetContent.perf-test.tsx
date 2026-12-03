import { act, fireEvent, screen } from "@testing-library/react-native";
import { measureRenders } from "reassure";
import { FilterSheetContent } from "@/components/filters/FilterSheetContent";
import { resetPerfRunState } from "@/test-utils/perfRun";

const noop = () => {};

// The genres/tags/years lists this sheet renders can run into the thousands.
const ENTRY_COUNT = 1500;
const data = Array.from(
  { length: ENTRY_COUNT },
  (_, index) => `Genre ${index}`,
);

describe("Filter Sheet Performance", () => {
  test("mounts a large list, types a search, and toggles multi-select rows", async () => {
    await measureRenders(
      <FilterSheetContent
        title='Genres'
        data={data}
        initialValues={[]}
        set={noop}
        renderItemLabel={(item) => item}
        multiple
        onClose={noop}
      />,
      {
        beforeEach: resetPerfRunState,
        scenario: async () => {
          const input = await screen.findByPlaceholderText("Search...");

          // A character at a time, as the field reports each keystroke.
          let typed = "";
          for (const char of "Genre 149") {
            typed += char;
            await act(async () => {
              await fireEvent.changeText(input, typed);
            });
          }

          // "Genre 149" matches eleven rows ("Genre 149", "Genre 1490"–"1499").
          for (const label of ["Genre 149", "Genre 1490", "Genre 1495"]) {
            await act(async () => {
              await fireEvent.press(screen.getByText(label));
            });
          }
        },
      },
    );
  });
});
