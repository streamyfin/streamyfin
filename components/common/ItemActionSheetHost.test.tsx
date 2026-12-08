import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { act, render } from "@testing-library/react-native";
import { ItemActionSheetHost } from "./ItemActionSheetHost";

const mockResolvers: Array<() => void> = [];
const mockShow = jest.fn(
  () =>
    new Promise<void>((resolve) => {
      mockResolvers.push(resolve);
    }),
);

// A new function on every render, as the real hook hands back.
jest.mock("@/hooks/useItemActionSheet", () => ({
  useItemActionSheet: () => () => mockShow(),
}));

const item = { Id: "1", Type: "Movie" } as BaseItemDto;

const resolveFirstShow = async () => {
  await act(async () => {
    mockResolvers[0]();
    await Promise.resolve();
  });
};

describe("ItemActionSheetHost", () => {
  beforeEach(() => {
    mockShow.mockClear();
    mockResolvers.length = 0;
  });

  test("calls onClose when the sheet closes, even after re-rendering while open", async () => {
    const onClose = jest.fn();
    const view = await render(
      <ItemActionSheetHost item={item} onClose={onClose} />,
    );

    await view.rerender(<ItemActionSheetHost item={item} onClose={onClose} />);
    await resolveFirstShow();

    expect(mockShow).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  test("does not call onClose after unmount", async () => {
    const onClose = jest.fn();
    const view = await render(
      <ItemActionSheetHost item={item} onClose={onClose} />,
    );

    await view.unmount();
    await resolveFirstShow();

    expect(onClose).not.toHaveBeenCalled();
  });

  test("presents once even when re-rendered", async () => {
    const onClose = jest.fn();
    const view = await render(
      <ItemActionSheetHost item={item} onClose={onClose} />,
    );

    await view.rerender(<ItemActionSheetHost item={item} onClose={onClose} />);
    await view.rerender(<ItemActionSheetHost item={item} onClose={onClose} />);

    expect(mockShow).toHaveBeenCalledTimes(1);
  });
});
