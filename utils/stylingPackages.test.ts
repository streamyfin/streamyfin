import { readFileSync } from "node:fs";
import { join } from "node:path";

// Each release candidate of NativeWind pins one build of its engine. A mismatch
// installs without a word and only shows as classes that stop applying.
const ROOT = join(__dirname, "..");
const manifest = (path: string) =>
  JSON.parse(readFileSync(join(ROOT, path, "package.json"), "utf8"));

const app = manifest(".");

describe("the styling packages", () => {
  // One release candidate ahead of what NativeWind asks for, on purpose: rc.2
  // costs each element it wraps about half of what rc.1 does. When NativeWind
  // asks for another build, take that one.
  it("runs the engine that was tried with this NativeWind", () => {
    const { peerDependencies } = manifest("node_modules/nativewind");
    expect(peerDependencies["react-native-css"]).toBe("4.0.0-rc.1");
    expect(app.dependencies["react-native-css"]).toBe("4.0.0-rc.2");
  });

  it.each(["nativewind", "react-native-css"])("pins %s exactly", (name) => {
    expect(app.dependencies[name]).toMatch(/^\d/);
  });

  // On by default in NativeWind: every import of react-native then goes through
  // the engine's fixed list, which lacks the names only react-native-tvos has.
  // Nearly every TV screen crashes, and no type error says so.
  it("leaves the imports of react-native alone", () => {
    expect(readFileSync(join(ROOT, "metro.config.js"), "utf8")).toContain(
      "globalClassNamePolyfill: false",
    );
  });

  it("compiles with the PostCSS plugin of the same Tailwind", () => {
    expect(app.devDependencies.tailwindcss).toMatch(/^\d/);
    expect(app.devDependencies["@tailwindcss/postcss"]).toBe(
      app.devDependencies.tailwindcss,
    );
  });
});
