import { pluginLines } from "./lintProbes";

const lines = pluginLines([
  {
    dir: "components",
    name: "TVPagingProbe.tsx",
    content: `const scroll = <ScrollView onContentSizeChange={setHeight} onScroll={({ nativeEvent }) => {
  if (nearEnd(nativeEvent)) fetchNextPage({ cancelRefetch: false });
}}>{cards}</ScrollView>;
const size = <ScrollView onContentSizeChange={() => query.fetchNextPage()} />;
const named = <ScrollView onScroll={function load() { fetchNextPage(); }} />;`,
  },
  {
    dir: "components",
    name: "AllowedPagingProbe.tsx",
    content: `const list = <FlatList onScroll={() => fetchNextPage()} />;
const fixed = <ScrollView onScroll={track} onContentSizeChange={(_, h) => setHeight(h)}>{buttons}</ScrollView>;
const other = <ScrollView onScroll={() => track()} onLayout={() => fetchNextPage()} />;
const nested = <ScrollView onScroll={track}><Button onPress={() => fetchNextPage()} /></ScrollView>;
const reference = <ScrollView onScroll={() => log("fetchNextPage()")} />;
const manual = <ScrollView onScroll={fetchNextPage} />;
const icon = <ScrollView accessory={<FlatList onScroll={() => fetchNextPage()} />} />;`,
  },
]);

test("flags inline ScrollView paging on scroll or content size changes", () => {
  expect(lines["TVPagingProbe.tsx"]).toEqual([1, 4, 5]);
});

test("allows virtualized lists, bounded content and unrelated events", () => {
  expect(lines["AllowedPagingProbe.tsx"]).toEqual([]);
});
