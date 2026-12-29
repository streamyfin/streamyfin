import { render, screen } from "@testing-library/react-native";
import { ItemTechnicalDetails } from "./ItemTechnicalDetails";
import { Ratings } from "./Ratings";

// The sheet repeats the rows of the page: showing it covers the audio and the
// subtitle rows too.
jest.mock("@gorhom/bottom-sheet", () => {
  const Shown = ({ children }: { children: React.ReactNode }) => children;
  return {
    BottomSheetModal: Shown,
    BottomSheetBackdrop: () => null,
    BottomSheetScrollView: Shown,
  };
});
jest.mock("@/components/common/BottomSheetModal", () => ({
  BottomSheetModal: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock("./AwardsBadge", () => ({ AwardsBadge: () => null }));
jest.mock("@/hooks/useSeerr", () => ({ useSeerr: () => ({}) }));
jest.mock("./common/GlassSurface", () => ({
  GlassSurface: ({ children }: { children: React.ReactNode }) => children,
}));

/** The classes of the closest wrapping row around a badge. */
const rowOf = (text: string) => {
  let node = screen.getAllByText(text)[0].parent;
  while (node && !node.props.className?.includes("flex-wrap"))
    node = node.parent;
  return node?.props.className.split(" ");
};

// Compared on a phone, screen by screen, when NativeWind 5 came in: every badge
// sat 8 dp lower than before, away from the line above and close to the next.
const RAISED = ["flex-row", "gap-2", "-mt-2", "pb-2"];

test("the ratings of an item stay close to the line above", async () => {
  await render(<Ratings item={{ OfficialRating: "FR-TP" }} className='mb-2' />);

  expect(rowOf("FR-TP")).toEqual(expect.arrayContaining(RAISED));
});

test.each(["h264", "aac", "srt"])(
  "the %s badges of a file stay close to the line above",
  async (codec) => {
    await render(
      <ItemTechnicalDetails
        source={{
          MediaStreams: [
            { Type: "Video", Codec: "h264" },
            { Type: "Audio", Codec: "aac" },
            { Type: "Subtitle", Codec: "srt" },
          ],
        }}
      />,
    );

    expect(rowOf(codec)).toEqual(expect.arrayContaining(RAISED));
  },
);
