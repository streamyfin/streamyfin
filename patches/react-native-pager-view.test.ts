import { readFileSync } from "node:fs";
import path from "node:path";

// iOS 26 blurs what scrolls under a transparent header, but only for the
// outermost scroll view: with top tabs that is the pager, not the list inside
// it. react-native-pager-view hides that blur on every update, so the title of
// the music and audiobook libraries stood unreadable on the rows behind it. The
// patch shows it, in Apple's soft style.
//
// The patch is keyed to one version and silently stops applying to any other,
// so after a bump the version spec fails first. Regenerate the patch with
// `bun patch react-native-pager-view`, unless upstream has made it an option.

const root = path.dirname(
  require.resolve("react-native-pager-view/package.json"),
);

it("keys the patch to the installed react-native-pager-view", () => {
  const { version } = JSON.parse(
    readFileSync(path.join(root, "package.json"), "utf8"),
  );
  expect(Object.keys(require("@/package.json").patchedDependencies)).toContain(
    `react-native-pager-view@${version}`,
  );
});

it("lets iOS blur the pages under the header", () => {
  const source = readFileSync(path.join(root, "ios/PagerView.swift"), "utf8");
  expect(source).toContain("topEdgeEffect.isHidden = isVertical");
  expect(source).toContain("topEdgeEffect.style = .soft");
});
