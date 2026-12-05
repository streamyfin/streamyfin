import { act, render, screen } from "@testing-library/react-native";
import { Text } from "react-native";
import {
  type GlobalModalContextType,
  GlobalModalProvider,
  useGlobalModal,
} from "./GlobalModalProvider";

let modal: GlobalModalContextType;

const Probe = () => {
  modal = useGlobalModal();
  return (
    <Text>
      {`${modal.isVisible}:${modal.modalState.content ? "content" : "empty"}`}
    </Text>
  );
};

const mount = () =>
  render(
    <GlobalModalProvider>
      <Probe />
    </GlobalModalProvider>,
  );

describe("GlobalModalProvider", () => {
  it("throws when the context is read outside the provider", async () => {
    const Bad = () => {
      useGlobalModal();
      return null;
    };
    await expect(render(<Bad />)).rejects.toThrow(
      "useGlobalModal must be used within GlobalModalProvider",
    );
  });

  it("shows the modal content and hides it again", async () => {
    await mount();

    expect(screen.getByText("false:empty")).toBeTruthy();

    await act(async () => {
      modal.showModal(<Text>sheet</Text>);
    });
    expect(screen.getByText("true:content")).toBeTruthy();

    await act(async () => {
      modal.hideModal();
      // The content clears on the next animation frame, after the dismiss.
      await new Promise((resolve) => requestAnimationFrame(resolve));
    });
    expect(screen.getByText("false:empty")).toBeTruthy();
  });
});
