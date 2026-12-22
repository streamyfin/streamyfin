import {
  type ConfigPlugin,
  WarningAggregator,
  withInfoPlist,
} from "expo/config-plugins";

/**
 * Declares the external display's scene, so the native player can put the video
 * alone on a monitor, TV or dock while the device keeps the controls, instead of
 * iOS mirroring the whole app letterboxed (#1276).
 *
 * This role serves iOS 26 and earlier, and builds made with an older SDK. An app
 * built with the iOS 27 SDK gets the scene only for the scene accessory the
 * player registers (NativePlayerViewController), and the role is ignored there;
 * see .claude/learned-facts/external-display-needs-scene-accessory.md.
 *
 * The delegate is the mpv-player module's ExternalDisplaySceneDelegate, whose
 * Objective-C name is the one below. It creates no window until a player is up,
 * so the display keeps mirroring the app everywhere else.
 */
export const EXTERNAL_DISPLAY_SCENE_ROLE =
  "UIWindowSceneSessionRoleExternalDisplayNonInteractive";
export const EXTERNAL_DISPLAY_SCENE_CONFIGURATION = {
  UISceneConfigurationName: "External Display",
  UISceneDelegateClassName: "StreamyfinExternalDisplaySceneDelegate",
} as const;

type Plist = Record<string, unknown>;

/**
 * The Info.plist with the external display's role set to our delegate, once.
 * Unchanged without a scene manifest: adding one would move an app still on
 * the app delegate life cycle onto scenes, which only Expo's template may do.
 */
export const addExternalDisplayScene = (plist: Plist): Plist => {
  const manifest = plist.UIApplicationSceneManifest as Plist | undefined;
  if (!manifest) return plist;
  const configurations = (manifest.UISceneConfigurations as Plist) ?? {};
  return {
    ...plist,
    UIApplicationSceneManifest: {
      ...manifest,
      UISceneConfigurations: {
        ...configurations,
        [EXTERNAL_DISPLAY_SCENE_ROLE]: [
          { ...EXTERNAL_DISPLAY_SCENE_CONFIGURATION },
        ],
      },
    },
  };
};

const withExternalDisplayScene: ConfigPlugin = (config) =>
  withInfoPlist(config, (plist) => {
    if (!plist.modResults.UIApplicationSceneManifest) {
      WarningAggregator.addWarningIOS(
        "withExternalDisplayScene",
        "No UIApplicationSceneManifest in Info.plist: the external display scene was not declared, so video mirrors on iOS 26 and earlier.",
      );
      return plist;
    }
    plist.modResults = addExternalDisplayScene(
      plist.modResults as Plist,
    ) as typeof plist.modResults;
    return plist;
  });

export default withExternalDisplayScene;
