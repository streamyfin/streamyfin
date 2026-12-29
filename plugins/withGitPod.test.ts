import type { ExpoConfig } from "expo/config";
import withGitPod from "./withGitPod";

jest.mock("expo/config-plugins", () => ({
  withPodfile: (config: object, action: (mod: object) => object) =>
    action(config),
}));

test("inserts the pod after the complete Expo autolinking call, preserving exclusions", () => {
  const call = '  use_expo_modules!(:exclude => ["expo-location"])';
  const config = {
    name: "test",
    slug: "test",
    modResults: { contents: `target 'test' do\n${call}\nend\n` },
  };
  withGitPod(config as ExpoConfig, {
    podName: "MPVKit",
    podspecUrl: "https://example.com/MPVKit.podspec",
  });
  expect(config.modResults.contents).toBe(
    `target 'test' do\n${call}\n  pod 'MPVKit', :podspec => 'https://example.com/MPVKit.podspec'\nend\n`,
  );
});
