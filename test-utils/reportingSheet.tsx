import type { BottomSheetModalProps } from "@gorhom/bottom-sheet";
import { act } from "@testing-library/react-native";
import {
  forwardRef,
  type ReactNode,
  useImperativeHandle,
  useState,
} from "react";

/** The sheet as it stands: what it was given, and whether it is on its way down. */
export const reportingSheet: {
  props?: BottomSheetModalProps;
  closing?: boolean;
} = {};

/**
 * `@gorhom/bottom-sheet` with a modal that says how it moves, as the real one
 * does and the library's own mock does not. It mounts its content once
 * presented, and keeps it until it is gone.
 */
export const reportingSheetModule = {
  ...jest.requireActual("@gorhom/bottom-sheet/mock"),
  BottomSheetModal: forwardRef<unknown, BottomSheetModalProps>((props, ref) => {
    const [presented, setPresented] = useState(false);
    reportingSheet.props = props;
    useImperativeHandle(ref, () => ({
      present: () => {
        reportingSheet.closing = false;
        setPresented(true);
        props.onAnimate?.(-1, 0, 0, 0);
      },
      dismiss: () => {
        reportingSheet.closing = true;
        props.onAnimate?.(0, -1, 0, 0);
      },
    }));
    return presented ? (props.children as ReactNode) : null;
  }),
};

/** What gorhom reports once a sheet on its way down has left the screen. */
export const sheetGone = async () => {
  expect(reportingSheet.closing).toBe(true);
  await act(async () => reportingSheet.props?.onDismiss?.());
};

/** A swipe down or a tap on the backdrop, which the app only hears about. */
export const sheetClosed = async () => {
  reportingSheet.closing = true;
  await act(async () => reportingSheet.props?.onAnimate?.(0, -1, 0, 0));
  await sheetGone();
};
