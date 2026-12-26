import { pluginLines, pluginScope } from "./lintProbes";

const PLUGIN = "./biome-plugins/no-nativewind-viewport-size.grit";
const CASES = [
  "<View className='w-screen items-center' />;",
  '<View className="items-center h-screen" />;',
  '<View className="landscape:w-screen md:!h-screen" />;',
  '<View className={wide ? "w-screen" : "w-full"} />;',
  `<View className={\`items-center \${wide ? "h-screen" : "h-full"}\`} />;`,
  `<View className={\`w-screen \${alignment}\`} />;`,
  "<View className='flex-1 w-full h-full' />;",
  "<View className='custom-w-screen h-screen-label' />;",
  "<View className=\"data-[example='w-screen']:flex\" />;",
  '<View accessibilityLabel="w-screen" />;',
].join("\n");

const lines = pluginLines([
  { dir: "components", name: "ViewportSizeProbe.tsx", content: CASES },
  { dir: "components/tv", name: "TVViewportSizeProbe.tsx", content: CASES },
  { dir: "components", name: "ViewportSizeProbe.test.tsx", content: CASES },
]);

describe("no-nativewind-viewport-size", () => {
  it("flags width and height viewport classes in native UI", () => {
    expect(lines["ViewportSizeProbe.tsx"]).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it("applies the same rule to TV", () => {
    expect(lines["TVViewportSizeProbe.tsx"]).toEqual(
      lines["ViewportSizeProbe.tsx"],
    );
  });

  it("leaves specs alone", () => {
    expect(lines["ViewportSizeProbe.test.tsx"]).toEqual([]);
  });

  it("covers app routes", () => {
    expect(pluginScope(PLUGIN).entry.includes).toEqual([
      "{app,components,hooks,providers}/**",
    ]);
  });
});
