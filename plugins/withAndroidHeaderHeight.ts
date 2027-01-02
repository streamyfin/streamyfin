import {
  AndroidConfig,
  type ConfigPlugin,
  withAndroidStyles,
} from "expo/config-plugins";

/** What `HEADER_ROW_HEIGHT` in constants/Header.ts lays the pages out for, on Android. */
export const ANDROID_HEADER_HEIGHT = "64dp";

const TOOLBAR_STYLE = "AppToolbar";

type Styles = AndroidConfig.Resources.ResourceXML;

/**
 * Makes the header's Toolbar Material's 64dp. Left to AppCompat it is 56dp, and
 * 48dp on a phone held sideways, while a tablet has 64dp. A Toolbar measures its
 * menu, there even when empty, at exactly maxButtonHeight, and grows to fit it
 * below the status bar. Its minHeight counts the status bar in, so does nothing.
 */
export const setHeaderHeight = (styles: Styles): Styles => {
  const withToolbar = AndroidConfig.Styles.assignStylesValue(styles, {
    add: true,
    parent: {
      name: TOOLBAR_STYLE,
      parent: "Widget.Material3.Toolbar",
    },
    name: "maxButtonHeight",
    value: ANDROID_HEADER_HEIGHT,
  });
  return AndroidConfig.Styles.assignStylesValue(withToolbar, {
    add: true,
    parent: AndroidConfig.Styles.getAppThemeGroup(),
    name: "toolbarStyle",
    value: `@style/${TOOLBAR_STYLE}`,
  });
};

/** For phones and tablets: a TV build keeps the height it has. */
const withAndroidHeaderHeight: ConfigPlugin = (config) =>
  process.env.EXPO_TV === "1"
    ? config
    : withAndroidStyles(config, (modConfig) => {
        modConfig.modResults = setHeaderHeight(modConfig.modResults);
        return modConfig;
      });

export default withAndroidHeaderHeight;
