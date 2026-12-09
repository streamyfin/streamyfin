import { fireEvent, render, screen } from "@testing-library/react-native";
import type { TestInstance } from "test-renderer";
import { channelPlayerHref } from "@/components/livetv/useChannelPress";
import { SearchChannelCard } from "./SearchChannelCard";

const mockRouter = { push: jest.fn() };

jest.mock("expo-router", () => ({
  useSegments: () => ["(auth)", "(tabs)", "(search)"],
}));
jest.mock("@/hooks/useAppRouter", () => ({
  __esModule: true,
  default: () => mockRouter,
}));
jest.mock("@/components/common/TouchableItemRouter", () => ({
  itemRouter: (item: { Id: string }, from: string) =>
    `${from}/items/${item.Id}`,
}));
jest.mock("@/providers/JellyfinProvider", () =>
  jest
    .requireActual("@/test-utils/jellyfinProvider")
    .makeJellyfinAtomsModule({ basePath: "https://jellyfin.example" }),
);

const channel = {
  Id: "channel-1",
  Name: "Das Erste HD",
  Type: "TvChannel" as const,
  ImageTags: { Primary: "logo-tag" },
};

const imageSources = (root: TestInstance | null) =>
  root!
    .queryAll((node) => String(node.props.testID ?? "").startsWith("image "))
    .map((node) => node.props.source);

describe("SearchChannelCard", () => {
  beforeEach(() => mockRouter.push.mockClear());

  // The same channel plays on a tap in the Channels list.
  test("plays the channel on a tap", async () => {
    await render(<SearchChannelCard channel={channel} />);
    fireEvent.press(screen.getByRole("button", { name: "Das Erste HD" }));

    expect(mockRouter.push).toHaveBeenCalledWith(
      channelPlayerHref("channel-1"),
    );
  });

  test("opens the channel's details on a long press", async () => {
    await render(<SearchChannelCard channel={channel} />);
    fireEvent(
      screen.getByRole("button", { name: "Das Erste HD" }),
      "longPress",
    );

    expect(mockRouter.push).toHaveBeenCalledWith("(search)/items/channel-1");
  });

  // Without a width the server sends the logo at its original size.
  test("asks for the logo at the size of its box", async () => {
    const { root } = await render(<SearchChannelCard channel={channel} />);

    expect(imageSources(root)).toEqual([
      expect.stringMatching(
        /Items\/channel-1\/Images\/Primary\?fillWidth=\d+&/,
      ),
    ]);
  });
});
