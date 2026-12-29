/**
 * Gives classes a style for one test: Jest never compiles global.css, so a
 * className is only a prop there until its rule is registered here.
 *
 * Required rather than imported: TypeScript would follow the import to the
 * engine's sources, which do not pass our compiler options.
 */
export const { registerCSS } = require("react-native-css/jest") as {
  registerCSS: (css: string) => void;
};
