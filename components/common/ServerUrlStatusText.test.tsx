import { render, screen } from "@testing-library/react-native";
import { StyleSheet } from "react-native";
import type { ServerUrlResolverState } from "@/hooks/useServerUrlResolver";
import { registerCSS } from "@/test-utils/registerCSS";
import { ServerUrlStatusText } from "./ServerUrlStatusText";

const unreachable: ServerUrlResolverState = {
  status: "error",
  reason: "unreachable",
};

describe("ServerUrlStatusText", () => {
  beforeEach(() => {
    registerCSS(`
      .mt-2 { margin-top: 8px; }
      .px-4 { padding-inline: 16px; }
      .text-red-500 { color: #ef4444; }
    `);
  });

  // `withClassName` makes a style of the classes. The component used to read
  // `className`: every caller's spacing was dropped, and the message sat against
  // the edge of the input above it.
  test("keeps the spacing its caller asks for", async () => {
    await render(
      <ServerUrlStatusText state={unreachable} className='mt-2 px-4' />,
    );

    const message = screen.getByText("server_url.unreachable");
    expect(StyleSheet.flatten(message.props.style)).toMatchObject({
      marginTop: 8,
      paddingHorizontal: 16,
    });
  });

  test("keeps its own colour next to the caller's spacing", async () => {
    await render(<ServerUrlStatusText state={unreachable} className='mt-2' />);

    const message = screen.getByText("server_url.unreachable");
    expect(StyleSheet.flatten(message.props.style)).toMatchObject({
      color: "#ef4444",
      marginTop: 8,
    });
  });

  test("names where the address redirects, over the reason it failed", async () => {
    await render(
      <ServerUrlStatusText
        state={{
          status: "error",
          reason: "wrong-service",
          redirectedTo: "https://www.seerr.example.com",
        }}
      />,
    );

    expect(screen.getByText("server_url.redirects_elsewhere")).toBeTruthy();
  });

  test("renders nothing while idle", async () => {
    const view = await render(
      <ServerUrlStatusText state={{ status: "idle" }} className='mt-2' />,
    );

    expect(view.toJSON()).toBeNull();
  });
});
