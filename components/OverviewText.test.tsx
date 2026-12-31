import { fireEvent, render, screen } from "@testing-library/react-native";
import { OverviewText } from "./OverviewText";

describe("OverviewText", () => {
  it("shows a biography that comes as HTML without its tags", async () => {
    await render(
      <OverviewText text='<p><strong>Awards:</strong> Best Actor</p><p><a href="https://example.com">Profile</a></p>' />,
    );

    expect(screen.getByText("Awards: Best Actor\nProfile")).toBeTruthy();
    // Short once the tags are gone, so there is nothing more to show.
    expect(screen.queryByText("item_card.show_more")).toBeNull();
  });

  it("shows nothing for a description that is only markup", async () => {
    await render(<OverviewText text='<p><br /></p>' />);

    expect(screen.queryByText("item_card.overview")).toBeNull();
  });

  it("shows a long text in full when tapped", async () => {
    const text = "word ".repeat(40).trim();
    await render(<OverviewText text={text} />);
    expect(screen.queryByText(text)).toBeNull();

    await fireEvent.press(screen.getByText("item_card.show_more"));

    expect(screen.getByText(text)).toBeTruthy();
  });

  it("held to a number of lines, opens on a press and closes on the next", async () => {
    await render(<OverviewText text='A long story' lines={3} />);
    const story = () => screen.getByText("A long story");
    expect(story().props.numberOfLines).toBe(3);

    await fireEvent.press(story());
    expect(story().props.numberOfLines).toBeUndefined();

    await fireEvent.press(story());
    expect(story().props.numberOfLines).toBe(3);
  });
});
