import { pluginLines, pluginScope } from "./lintProbes";

const PLUGIN = "./biome-plugins/no-color-literal.grit";

const FLAGGED = [
  '{ color: "#fff" }',
  "{ color: '#FFFFFF80' }",
  '{ backgroundColor: "rgba(0, 0, 0, 0.5)" }',
  '{ borderColor: "hsl(0, 0%, 50%)" }',
  '["#000000", "transparent"]',
  '{ color: "white" }',
  '{ "color": "red" }',
  "{ 'backgroundColor': 'blue' }",
  '{ backgroundColor: "rebeccapurple" }',
  '{ stroke: "LightSlateGrey" }',
  '{ shadowColor: focused ? "gray" : Colors.black }',
  `\`rgba(255, 255, 255, \${alpha})\``,
  "{ backgroundColor: `#fff` }",
  `{ backgroundColor: \`#ffffff\${alpha}\` }`,
  "<Ionicons color='#fff' />",
  "<Ionicons color='white' />",
  '<Ionicons color={disabled ? "gray" : Colors.foreground} />',
  "<Svg color='red'><Path /></Svg>",
  '<Svg color={disabled ? "gray" : Colors.foreground}><Path /></Svg>',
  "<Image tintColor='black' />",
  "<Path fill='red' />",
  "<Path fill='papayawhip' />",
  "<Text textColor='red' />",
  "<Text subtitleColor='blue' />",
  "{ color: `red` }",
  '<Button style={{ color: "red" }} />',
  '<Button {...{ style: { color: "red" } }} />',
  '<Button {...{ style: { "color": "red" } }}>{label}</Button>',
  '<Button {...{ color: "red", style: { color: "red" } }} />',
  '<Button {...{ color: "red" }} style={{ color: "red" }} />',
  '<Button {...{ "color": "purple", style: { color: "red" } }}>{label}</Button>',
  '<Button {...({ color: "purple", style: { color: "red" } } as const)} />',
  '<Button {...({ style: { "color": "red" } } as const)} />',
  '<Button icon={<Icon {...{ color: "red" }} />} />',
  "<Button icon={<Icon color='red' />} />",
  '<Button {...makeProps({ color: "red" })} />',
  '<ListItem {...{ textColor: "blue", style: { color: "red" } }} />',
  '<ListItem {...{ style: { textColor: "red" } }} />',
  '<ListItem {...{ style: { "subtitleColor": "red" } }}>{label}</ListItem>',
  '<ListItem {...{ color: "red" }} />',
  '<ListItem icon={<Text {...{ textColor: "red" }} />} />',
  "<ListItem icon={<Text subtitleColor='red' />} />",
  "<Ionicons color={`white`} />",
  "<View className='bg-neutral-900' />",
  "<View className='flex text-red-500 p-2' />",
  "<View className='bg-[#121212]' />",
  "<View className='ring-offset-red-500' />",
  "<View className='bg-[red]' />",
  "<View className='bg-[rebeccapurple]' />",
  "<View className='text-[color:LightGoldenRodYellow] bg-[auto]' />",
  "<View className='bg-[color:red]' />",
  "<View className='border-t-purple-600/40' />",
  '<View className={on ? "bg-green-600" : "bg-surface"} />',
  `<View className={\`p-2 text-gray-400 \${size}\`} />`,
];

const ALLOWED = [
  "{ color: Colors.foreground }",
  '{ backgroundColor: "transparent" }',
  '{ name: "white" }',
  '{ alignItems: "center" }',
  '{ backgroundColor: variant === "purple" ? Colors.primary : Colors.surface }',
  "<Path fill='none' />",
  "<Button color='purple' />",
  "<Button color='white'>{label}</Button>",
  '<Button {...{ color: "purple" }} />',
  '<Button {...{ color: "purple" }}>{label}</Button>',
  '<Button {...{ "color": "purple" }} />',
  '<Button {...({ color: "purple" })} />',
  '<Button {...({ color: "purple" } as const)} />',
  '<Button {...({ color: "purple" }!)} />',
  '<Button {...(({ "color": "purple" } as const) satisfies ButtonProps)}>{label}</Button>',
  "<Button {...{ 'color': 'red', style: { color: Colors.white } }}>{label}</Button>",
  "{ name: `red` }",
  "{ color: `red-${shade}` }",
  "<ListItem textColor='red' />",
  '<ListItem subtitleColor={locked ? "red" : undefined} />',
  "<ListItemContent subtitleColor='red' />",
  '<ListItem {...{ textColor: "blue", subtitleColor: "red" }} />',
  '<ListItem {...{ "textColor": "red" }} />',
  "<ListItem {...{ 'subtitleColor': 'red' }}>{label}</ListItem>",
  "<View className='bg-surface text-foreground-muted' />",
  "<View className='bg-white/10 border-primary bg-transparent' />",
  "<View className='rounded-lg border-2 text-xs' />",
  "<View className='bg-[var(--surface)]' />",
  "<View className='bg-[var(--token)]' />",
  "<View className='bg-[transparent] fill-[none]' />",
  "<View className='text-[color:var(--foreground)]' />",
  '"#hashtag is not a color"',
  '"/watch/#123-episode"',
  "`#hashtag is not a color`",
  `\`#\${index}\``,
];

// One case per line, so a diagnostic's line number names its case.
const ALL = [...FLAGGED, ...ALLOWED];
const content = `export const cases = [\n${ALL.map((source) => `  ${source},`).join("\n")}\n];\n`;
const LITERAL = 'export const tint = "#123456";\n';

const lines = pluginLines(
  [
    { dir: "components", name: "ColorProbe.tsx", content },
    { dir: "components", name: "ColorProbe.test.tsx", content: LITERAL },
    { dir: "hooks", name: "useColorProbe.ts", content: LITERAL },
    { dir: "providers", name: "ColorProbeProvider.tsx", content: LITERAL },
    { dir: "utils", name: "colorProbe.ts", content: LITERAL },
    { dir: "utils/subtitles", name: "subtitleProbe.ts", content: LITERAL },
  ],
  ["utils/atoms/primaryColor.ts"],
);

const lineOf = (source: string) => ALL.indexOf(source) + 2;

describe("no-color-literal", () => {
  it.each(FLAGGED)("flags %s", (source) => {
    expect(lines["ColorProbe.tsx"]).toContain(lineOf(source));
  });

  it.each(ALLOWED)("allows %s", (source) => {
    expect(lines["ColorProbe.tsx"]).not.toContain(lineOf(source));
  });

  it.each(["useColorProbe.ts", "ColorProbeProvider.tsx", "colorProbe.ts"])(
    "covers %s",
    (name) => {
      expect(lines[name]).toEqual([1]);
    },
  );

  it("leaves specs and colors that are data alone", () => {
    expect(lines["ColorProbe.test.tsx"]).toEqual([]);
    expect(lines["subtitleProbe.ts"]).toEqual([]);
    expect(lines["primaryColor.ts"]).toEqual([]);
  });

  // Read from the config, since a probe cannot go in app/.
  it("covers app/ too", () => {
    const { files, entry } = pluginScope(PLUGIN);
    expect(files).toContain(
      "{app,components,hooks,providers,utils,services}/**/*.{ts,tsx}",
    );
    expect(entry.includes[0]).toBe("**");
  });
});
