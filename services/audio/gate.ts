/**
 * Whether music plays through the audio session instead of the old player.
 * Development and bench builds only, until the old player is removed (task 16).
 * A store profile refuses the variable at config time (`app.config.ts`).
 *
 * `EXPO_PUBLIC_AUDIO_SESSION=0` closes it in a development build: the session
 * does not cast yet, and a bench of music on a TV still needs the old player.
 */
export const audioSessionRouted = (): boolean => {
  const value = process.env.EXPO_PUBLIC_AUDIO_SESSION;
  return __DEV__ ? value !== "0" : value === "1";
};
