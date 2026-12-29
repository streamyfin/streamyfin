import path from "node:path";

// With NativeWind 5, Metro resolves every `react-native` import to
// react-native-css/components, a fixed list of names. The six that only react-native-tvos exports were missing:
// `TVFocusGuideView` was undefined, and nearly every TV screen crashed with
// "Element type is invalid". No type error shows it, since TypeScript still
// reads the real react-native. Any name a later react-native adds is caught the
// same way.
//
// The patch is keyed to one react-native-css version and silently stops applying
// to any other, so after a bump the version spec fails first. If the others pass
// with the patch entry removed, upstream has the names: delete the patch.
const root = path.dirname(require.resolve("react-native-css/package.json"));

it("keys the patch to the installed react-native-css", () => {
  const patched = Object.keys(
    require("@/package.json").patchedDependencies,
  ).filter((key) => key.startsWith("react-native-css@"));
  const { version } = require("react-native-css/package.json");
  expect(patched).toEqual([`react-native-css@${version}`]);
});

// The names only: reading the values would load every component.
const names = (file: string) => Object.keys(jest.requireActual(file));

describe.each(["commonjs", "module"])("react-native-css dist/%s", (build) => {
  const list = names(path.join(root, "dist", build, "components/index.cjs"));

  it("hands over every name react-native exports", () => {
    const missing = names("react-native").filter((n) => !list.includes(n));
    expect(missing).toEqual([]);
  });

  it("hands over react-native's own TV components", () => {
    const { TVFocusGuideView } = jest.requireActual("react-native");
    const components = jest.requireActual(
      path.join(root, "dist", build, "components/index.cjs"),
    );
    expect(TVFocusGuideView).toBeDefined();
    expect(components.TVFocusGuideView).toBe(TVFocusGuideView);
  });
});
