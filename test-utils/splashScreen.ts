/**
 * `expo-splash-screen` for every unit spec, wired in `unitSetup.ts`. The real
 * module drives a native splash screen and pre-draw gate. Every function is a
 * `jest.fn()` so specs can assert when startup or an error boundary releases
 * the splash screen via `jest.mocked(SplashScreen.hideAsync)`.
 */
export const splashScreenModule = {
  preventAutoHideAsync: jest.fn(async () => true),
  setOptions: jest.fn(),
  hide: jest.fn(),
  hideAsync: jest.fn(async () => {}),
};
