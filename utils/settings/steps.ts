/**
 * The values of a number setting: one step from where it is, and the list a TV
 * opens. Pure, like the registry its bounds come from.
 */
import type { SettingControl } from "./types";

export type StepperControl = Extract<
  SettingControl<unknown>,
  { readonly kind: "stepper" }
>;

/** Without the noise of adding decimals: 1.1 + 0.1 is 1.2, not 1.2000000000000002. */
const tidy = (value: number, step: number): number =>
  Number(value.toFixed(String(step).split(".")[1]?.length ?? 0));

/**
 * One step up or down, or null when the bound on that side is reached. A value
 * stored outside the bounds comes back inside with the step toward them.
 */
export const stepFrom = (
  { min, max, step }: StepperControl,
  value: number | undefined,
  direction: 1 | -1,
): number | null => {
  const current = value ?? min;
  if (direction > 0 ? current >= max : current <= min) return null;
  const next = tidy(current + direction * step, step);
  return Math.min(max, Math.max(min, next));
};

/**
 * Every value a list offers, in order. The current one is among them even off
 * the steps or outside the bounds, and as it is stored: a list opens on it.
 */
export const stepValues = (
  { min, max, step }: StepperControl,
  current: number | undefined,
): number[] => {
  // A hair more than the division gives: 2.9 / 0.1 is 28.999999999999996.
  const count = Math.floor((max - min) / step + 1e-9);
  const values = Array.from({ length: count + 1 }, (_, index) =>
    tidy(min + index * step, step),
  );
  if (values[count] < max) values.push(max);
  if (current === undefined) return values;
  const isCurrent = (value: number) => Math.abs(value - current) < 1e-9;
  return values.some(isCurrent)
    ? values.map((value) => (isCurrent(value) ? current : value))
    : [...values, current].sort((a, b) => a - b);
};
