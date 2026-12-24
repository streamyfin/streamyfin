let pressedOpener: (() => void) | null = null;

/**
 * Runs a control's onPress with the control as the opener of any TV modal route
 * pushed during that press. The slot lives only for the synchronous call, so a
 * press that pushes no modal can never arm its control.
 */
export function pressAsOpener(arm: () => void, onPress: () => void) {
  const previous = pressedOpener;
  pressedOpener = arm;
  try {
    onPress();
  } finally {
    pressedOpener = previous;
  }
}

/**
 * Call right before pushing a TV modal route. Arms the control whose press is
 * running, if any, so closing the modal hands the focus back to it. A push made
 * after an await runs outside the press and must arm its opener directly.
 */
export function armPressedOpener() {
  pressedOpener?.();
}
