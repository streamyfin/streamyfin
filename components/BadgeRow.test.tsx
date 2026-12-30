import { render, screen } from "@testing-library/react-native";
import { StyleSheet } from "react-native";
import { registerCSS } from "@/test-utils/registerCSS";
import { ItemHeader } from "./ItemHeader";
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

const classesOf = (node: { props: { className?: string } } | null) =>
  node?.props.className?.split(" ") ?? [];

/** The closest wrapping row around each badge that reads `text`. */
const rowsAround = (text: string) =>
  screen.getAllByText(text).map((badge) => {
    let node = badge.parent;
    while (node && !classesOf(node).includes("flex-wrap")) node = node.parent;
    return node;
  });

const rowOf = (text: string) => classesOf(rowsAround(text)[0]);

/** A row inside another row is only as wide as its badges, unless it grows. */
const isAsWideAsItsBadges = (row: ReturnType<typeof rowsAround>[number]) =>
  classesOf(row?.parent ?? null).includes("flex-row") &&
  !StyleSheet.flatten(row?.props.style)?.flexGrow;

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

// Seen on a phone of 432 dp at density 400: the rating of Sintel went under its
// age. Yoga rounds the badges to whole pixels, so a row exactly as wide as they
// are can come out a hair too narrow and break its line.
test("the ratings of an item have the width left by its actions", async () => {
  registerCSS(".flex-1 { flex: 1; }");
  await render(
    <ItemHeader item={{ OfficialRating: "PG", CommunityRating: 7.3 }} />,
  );

  expect(rowsAround("7.3").map(isAsWideAsItsBadges)).toEqual([false]);
});

test("the video badges have the width of the page, and of the sheet", async () => {
  await render(
    <ItemTechnicalDetails
      source={{ MediaStreams: [{ Type: "Video", Codec: "h264" }] }}
    />,
  );

  expect(rowsAround("h264").map(isAsWideAsItsBadges)).toEqual([false, false]);
});
