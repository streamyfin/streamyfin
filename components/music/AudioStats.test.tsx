import { render, screen } from "@testing-library/react-native";
import { AudioStats } from "./AudioStats";

test.each([
  [true, "home.downloads.transcoding"],
  [false, "player.technical_info.direct"],
])(
  "says in the user's language how the file plays, transcoding: %s",
  async (isTranscoding, label) => {
    await render(
      <AudioStats mediaSource={{ Size: 1024 }} isTranscoding={isTranscoding} />,
    );
    expect(screen.getByText(label)).toBeTruthy();
  },
);
