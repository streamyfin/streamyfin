interface Frame {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/**
 * Where to scroll so the keyboard no longer covers a view, or null when it does
 * not. Frames are in window coordinates, but the view's is only read against
 * the content's: both can be measured where they were before the last drag
 * (seen on Android), so `offset`, from the scroll events, says where they are.
 */
export const scrollAboveKeyboard = ({
  view,
  content,
  scroll,
  offset,
  keyboardTop,
  gap,
}: {
  readonly view: Frame;
  readonly content: Frame;
  readonly scroll: Frame;
  readonly offset: number;
  readonly keyboardTop: number;
  readonly gap: number;
}): number | null => {
  const room = keyboardTop - scroll.y;
  // Android can report a keyboard as tall as the screen while it swaps one for
  // another: following it would push the field out of sight.
  if (room < view.height + gap) return null;
  const target = view.y - content.y + view.height + gap - room;
  return target > offset ? target : null;
};
