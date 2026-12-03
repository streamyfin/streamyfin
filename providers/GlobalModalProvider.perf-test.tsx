import { act, screen } from "@testing-library/react-native";
import { Text } from "react-native";
import { measureRenders } from "reassure";
import {
  type GlobalModalContextType,
  GlobalModalProvider,
  useGlobalModal,
} from "@/providers/GlobalModalProvider";
import { resetPerfRunState } from "@/test-utils/perfRun";
import { createPerfWrapper } from "@/test-utils/queryWrapper";

const CONSUMERS = 20;
const TOGGLES = 15;

let modal: GlobalModalContextType | null = null;

// What a screen that shows and reads the sheet looks like: it reads the
// context and renders its visibility.
const Reader = ({ index }: { index: number }) => {
  const { isVisible } = useGlobalModal();
  return <Text>{`Reader ${index}: ${isVisible}`}</Text>;
};

const Controls = () => {
  modal = useGlobalModal();
  return null;
};

describe("GlobalModalProvider Performance", () => {
  test("modal toggles re-render every consumer of the context", async () => {
    const { Wrapper } = createPerfWrapper();

    await measureRenders(
      <GlobalModalProvider>
        {Array.from({ length: CONSUMERS }, (_, index) => (
          <Reader key={index} index={index} />
        ))}
        <Controls />
      </GlobalModalProvider>,
      {
        wrapper: Wrapper,
        beforeEach: resetPerfRunState,
        scenario: async () => {
          await screen.findByText("Reader 0: false");
          for (let i = 0; i < TOGGLES; i++) {
            await act(async () => {
              modal?.showModal(<Text>{`Modal ${i}`}</Text>);
            });
            await act(async () => {
              modal?.hideModal();
              // hideModal clears the content on the next animation frame.
              jest.runOnlyPendingTimers();
            });
          }
          await screen.findByText("Reader 0: false");
        },
      },
    );
  });
});
