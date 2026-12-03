import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client/models";
import { act, render } from "@testing-library/react-native";
import { ItemActionSheetHost } from "./ItemActionSheetHost";

const mockShows: jest.Mock[] = [];
const mockResolvers: Array<() => void> = [];

jest.mock("@/hooks/useItemActionSheet", () => ({
  useItemActionSheet: () => {
    const show = jest.fn(
      () =>
        new Promise<void>((resolve) => {
          mockResolvers.push(resolve);
        }),
    );
    mockShows.push(show);
    return show;
  },
}));

const item = { Id: "1", Type: "Movie" } as BaseItemDto;

const presentedCount = () =>
  mockShows.reduce((count, show) => count + show.mock.calls.length, 0);

const resolveFirstShow = async () => {
  await act(async () => {
    mockResolvers[0]();
    await Promise.resolve();
  });
};

describe("ItemActionSheetHost", () => {
  beforeEach(() => {
    mockShows.length = 0;
    mockResolvers.length = 0;
  });

  test("calls onClose when the sheet closes, even after re-rendering while open", async () => {
    const onClose = jest.fn();
    const view = await render(
      <ItemActionSheetHost item={item} onClose={onClose} />,
    );

    await view.rerender(<ItemActionSheetHost item={item} onClose={onClose} />);
    await resolveFirstShow();

    expect(presentedCount()).toBe(1);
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

    expect(presentedCount()).toBe(1);
  });
});
