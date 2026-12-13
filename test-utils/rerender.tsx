import { fireEvent, screen } from "@testing-library/react-native";
import { type ReactElement, useState } from "react";
import { Button, View } from "react-native";
import { type MeasureRendersOptions, measureRenders } from "reassure";

/**
 * Default parent re-render count for card and list-item micro-benchmarks.
 * High enough to lift 2–3 ms scenarios cleanly above the 1 ms / 10% report
 * noise floor while keeping full-suite runtime reasonable.
 */
export const DEFAULT_PARENT_RERENDER_REPEATS = 25;

export interface MeasureParentRerendersOptions {
  /** Number of parent updates per Reassure run. Defaults to `DEFAULT_PARENT_RERENDER_REPEATS`. */
  repeats?: number;
  wrapper?: MeasureRendersOptions["wrapper"];
  beforeEach?: MeasureRendersOptions["beforeEach"];
  afterEach?: MeasureRendersOptions["afterEach"];
}

/**
 * Measures what `render()` costs when its parent re-renders. `render` is called
 * on every parent render, so the props it builds are as fresh as a screen's
 * would be, and only a component that memoizes well comes out cheap.
 */
export const measureParentRerenders = (
  render: () => ReactElement,
  options?: MeasureParentRerendersOptions,
) => {
  const repeats = options?.repeats ?? DEFAULT_PARENT_RERENDER_REPEATS;

  const Parent = () => {
    const [, setTick] = useState(0);
    return (
      <View>
        <Button
          testID='re-render-button'
          title='Re-render'
          onPress={() => setTick((tick) => tick + 1)}
        />
        {render()}
      </View>
    );
  };

  return measureRenders(<Parent />, {
    wrapper: options?.wrapper,
    beforeEach: options?.beforeEach,
    afterEach: options?.afterEach,
    scenario: async () => {
      await screen.findByTestId("re-render-button");
      for (let i = 0; i < repeats; i++) {
        await fireEvent.press(screen.getByTestId("re-render-button"));
      }
    },
  });
};
