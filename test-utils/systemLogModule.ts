/**
 * `@/modules/system-log` for every unit spec, mapped in `jest.config.js`
 * (`moduleNameMapper`). The real module needs the native one; `write` is a
 * `jest.fn()`, so a spec reads the lines the app log sent to the system log.
 */
export const write = jest.fn();
