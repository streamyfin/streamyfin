import { styled } from "nativewind";
import type { ComponentType } from "react";

/**
 * Lets a component of ours take a `className`: it arrives as `style`.
 *
 * NativeWind only reads `className` on React Native's own components. On ours it
 * does nothing, without an error. Following it down to the View inside is no way
 * out: an inline style wins over a class, so the white of `Text` would cover the
 * color its caller asks for.
 *
 * The engine drops a prop whose value has no key of its own to list: `{}`, a
 * Set, a Map, a Date. Pass those inside an array or another object.
 */
export function withClassName<P extends { style?: unknown }>(
  Component: ComponentType<P>,
): ComponentType<P & { className?: string }> {
  return styled(Component as ComponentType<any>, { className: "style" });
}
