// A video playlist is the library page, opened in the tab it was tapped from.
// That page's own route exists in the Library tab only, so opening it from
// Search or Home switched tabs, and back landed on the library list.
export { default } from "@/app/(auth)/(tabs)/(libraries,pinned)/[libraryId]";
