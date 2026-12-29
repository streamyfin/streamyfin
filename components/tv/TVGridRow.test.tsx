import { render } from "@testing-library/react-native";
import { stubReactNative } from "@/test-utils/reactNative";
import { TVGridRow } from "./TVGridRow";

// Jest's stand-in for the native view has no commands.
const mockSetDestinations = jest.fn();
jest.requireMock(
  "react-native/Libraries/Components/View/ViewNativeComponent",
).Commands = { setDestinations: mockSetDestinations };

beforeEach(() => stubReactNative({ OS: "ios", isTV: true }));

test.each([true, false])(
  "applies autoFocus again when a mounted row changes it from %s",
  async (autoFocus) => {
    const { rerender } = await render(<TVGridRow autoFocus={autoFocus} />);
    await rerender(<TVGridRow autoFocus={autoFocus} />);
    expect(mockSetDestinations).not.toHaveBeenCalled();

    await rerender(<TVGridRow autoFocus={!autoFocus} />);
    expect(mockSetDestinations).toHaveBeenCalledTimes(1);
    expect(mockSetDestinations).toHaveBeenCalledWith(expect.anything(), []);
  },
);
