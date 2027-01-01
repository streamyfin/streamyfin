import { render, screen } from "@testing-library/react-native";
import { StyleSheet } from "react-native";
import { ItemTechnicalDetailsSheet } from "./ItemTechnicalDetails";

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

test.each(["h264", "aac", "srt"])(
  "the %s badges of a file stay close to the line above",
  async (codec) => {
    await render(
      <ItemTechnicalDetailsSheet
        ref={null}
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

// Yoga rounds the badges to whole pixels, so a row exactly as wide as they are can
// come out a hair too narrow and break its line.
test("the video badges have the width of the sheet", async () => {
  await render(
    <ItemTechnicalDetailsSheet
      ref={null}
      source={{ MediaStreams: [{ Type: "Video", Codec: "h264" }] }}
    />,
  );

  expect(rowsAround("h264").map(isAsWideAsItsBadges)).toEqual([false]);
});
