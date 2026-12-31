const values = new Map<string, unknown>();

/**
 * React Native's `Settings` (UserDefaults) for specs, which cannot load its
 * native module. `moduleNameMapper` sends every Jest load of it here, so a
 * spec needs no mock of its own.
 */
export default {
  get: (key: string) => values.get(key),
  set: (settings: Record<string, unknown>) => {
    for (const [key, value] of Object.entries(settings)) values.set(key, value);
  },
};

/** Empties UserDefaults, as deleting the app does. */
export const clearNativeSettings = () => values.clear();
