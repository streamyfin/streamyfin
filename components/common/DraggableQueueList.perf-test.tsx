import { act, fireEvent, screen } from "@testing-library/react-native";
import { useCallback, useState } from "react";
import { measureRenders } from "reassure";
import {
  DraggableQueueList,
  type QueueRow,
} from "@/components/common/DraggableQueueList";
import { dragRow } from "@/test-utils/drax";
import { resetPerfRunState } from "@/test-utils/perfRun";
import { createPerfWrapper } from "@/test-utils/queryWrapper";

// A drag needs gestures and layout Jest does not have; the double keeps what
// the list observes of drax, and `dragRow` plays a drag through it.
jest.mock(
  "react-native-drax",
  () => jest.requireActual("@/test-utils/drax").draxModule,
);
// Decoding is native; the element stays so its renders count.
jest.mock(
  "@/components/common/ServerImage",
  () => jest.requireActual("@/test-utils/serverImage").serverImageModule,
);

const ROW_COUNT = 100;

const makeRows = (): QueueRow[] =>
  Array.from({ length: ROW_COUNT }, (_, index) => ({
    key: `track-${index}`,
    title: `Track ${index}`,
    subtitle: `Artist ${index % 7}`,
    imageUrl: `https://jellyfin.example.com/Items/album-${index % 5}/Images/Primary`,
  }));

interface DriverProps {
  scrollable: boolean;
}

/**
 * The queue owner: it holds the rows and the playing index the way
 * `QueueView` on the now-playing screen does, so presses, removes and drags
 * run the whole update path rather than a frozen list.
 */
const QueueDriver = ({ scrollable }: DriverProps) => {
  const [rows, setRows] = useState<QueueRow[]>(makeRows);
  const [currentIndex, setCurrentIndex] = useState(0);

  const handleMove = useCallback((from: number, to: number) => {
    setRows((prev) => {
      const next = [...prev];
      const [moved] = next.splice(from, 1);
      next.splice(to, 0, moved);
      return next;
    });
  }, []);

  return (
    <DraggableQueueList
      rows={rows}
      currentIndex={currentIndex}
      icon='musical-note'
      header='Up next'
      emptyText='Queue is empty'
      scrollable={scrollable}
      testID='queue'
      onPressRow={setCurrentIndex}
      onRemoveRow={(index) =>
        setRows((prev) => prev.filter((_, i) => i !== index))
      }
      onMoveRow={handleMove}
    />
  );
};

describe("DraggableQueueList Performance", () => {
  test("scrollable queue presses, removes, and drags rows", async () => {
    const { Wrapper } = createPerfWrapper();

    await measureRenders(<QueueDriver scrollable />, {
      wrapper: Wrapper,
      beforeEach: resetPerfRunState,
      scenario: async () => {
        // FlashList lays out a window of rows; press the ones on screen.
        await screen.findByText("Track 0");
        for (const index of [1, 3, 5]) {
          await act(async () => {
            fireEvent.press(screen.getByTestId(`queue-row-track-${index}`));
          });
        }

        // Removing moves the playing marker onto a later key.
        await act(async () => {
          fireEvent.press(screen.getByTestId("queue-remove-track-0"));
        });
        await screen.findByText("Track 1");

        // A drag through the list runs the reorder path end to end; drax
        // reports the reorder a frame after the drop, so the timers advance.
        await act(async () => {
          const drag = dragRow(1, 8);
          await jest.advanceTimersByTimeAsync(20);
          await drag;
        });
      },
    });
  });

  test("non-scrollable queue lays out every row and handles edits", async () => {
    const { Wrapper } = createPerfWrapper();

    await measureRenders(<QueueDriver scrollable={false} />, {
      wrapper: Wrapper,
      beforeEach: resetPerfRunState,
      scenario: async () => {
        // No windowing here: the last row is in the tree at mount.
        await screen.findByText("Track 99");

        for (const index of [10, 40, 80]) {
          await act(async () => {
            fireEvent.press(screen.getByTestId(`queue-row-track-${index}`));
          });
        }

        await act(async () => {
          const drag = dragRow(5, 50);
          await jest.advanceTimersByTimeAsync(20);
          await drag;
        });
        await act(async () => {
          fireEvent.press(screen.getByTestId("queue-remove-track-99"));
        });
      },
    });
  });
});
