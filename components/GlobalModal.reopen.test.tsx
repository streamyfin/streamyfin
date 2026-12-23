import { act, render } from "@testing-library/react-native";
import {
  forwardRef,
  type ReactNode,
  useEffect,
  useImperativeHandle,
  useRef,
} from "react";
import { Text, View } from "react-native";
import {
  type GlobalModalContextType,
  GlobalModalProvider,
  useGlobalModal,
} from "@/providers/GlobalModalProvider";
import { GlobalModal } from "./GlobalModal";

/**
 * The library's real modal and portal run here. Only the sheet they drive is a
 * double: it keeps the real one's rules (animates once when it mounts, ignores
 * a snap while it is forced closed) and its timing, where the UI thread ends an
 * animation on time even while JS is busy.
 */
const CLOSE_MS = 60;

interface SheetProps {
  children?: ReactNode;
  onAnimate: (from: number, to: number, a: number, b: number) => void;
  onChange: (index: number, position: number, type: number) => void;
  onClose: () => void;
}
interface Sheet {
  index: number;
  position: number;
  next?: number;
  forced?: boolean;
}

const mockSheets = new Set<Sheet>();
let mockAnimations: { due: number; finish: () => void }[] = [];

/** Ends what the UI thread would have ended by now. */
const catchUpUiThread = () => {
  const due = mockAnimations.filter((a) => Date.now() >= a.due);
  mockAnimations = mockAnimations.filter((a) => !due.includes(a));
  for (const animation of due) animation.finish();
};

const mockBottomSheet = forwardRef<unknown, SheetProps>((props, ref) => {
  const latest = useRef(props);
  latest.current = props;
  const sheet = useRef<Sheet>({ index: -1, position: -1 }).current;

  const animate = (to: number) => {
    if (sheet.position === to) return;
    sheet.next = to;
    sheet.position = Number.NaN;
    setImmediate(() => latest.current.onAnimate(sheet.index, to, 0, 0));
    const finish = () => {
      const changed = sheet.index !== to;
      Object.assign(sheet, {
        index: to,
        position: to,
        next: undefined,
        forced: undefined,
      });
      if (changed) setImmediate(() => latest.current.onChange(to, 0, 0));
      if (to === -1) setImmediate(() => latest.current.onClose());
    };
    mockAnimations.push({ due: Date.now() + CLOSE_MS, finish });
    setTimeout(catchUpUiThread, CLOSE_MS + 1);
  };

  useEffect(() => {
    mockSheets.add(sheet);
    animate(0);
    return () => {
      mockSheets.delete(sheet);
    };
  }, []);

  useImperativeHandle(ref, () => ({
    snapToIndex: (to: number) => {
      if (to !== sheet.next && !sheet.forced) animate(to);
    },
    forceClose: () => {
      if (sheet.next === -1 || sheet.forced) return;
      sheet.forced = true;
      animate(-1);
    },
  }));

  return <View>{props.children}</View>;
});

jest.mock(
  "react-native-reanimated",
  () => jest.requireActual("@/test-utils/reanimated").reanimatedModule,
);
jest.mock(
  "../node_modules/@gorhom/bottom-sheet/lib/commonjs/components/bottomSheet",
  () => ({
    __esModule: true,
    get default() {
      return mockBottomSheet;
    },
  }),
);
jest.mock(
  "../node_modules/@gorhom/bottom-sheet/lib/commonjs/components/bottomSheetHostingContainer",
  () => ({ __esModule: true, BottomSheetHostingContainer: () => null }),
);
jest.mock("@gorhom/bottom-sheet", () => {
  const components =
    "../node_modules/@gorhom/bottom-sheet/lib/commonjs/components";
  return {
    __esModule: true,
    BottomSheetBackdrop: () => null,
    BottomSheetModal: jest.requireActual(
      `${components}/bottomSheetModal/BottomSheetModal`,
    ).default,
    BottomSheetModalProvider: jest.requireActual(
      `${components}/bottomSheetModalProvider/BottomSheetModalProvider`,
    ).default,
  };
});

const { BottomSheetModalProvider } = jest.requireMock("@gorhom/bottom-sheet");

let modal: GlobalModalContextType;
let slowRenderMs = 0;

/** Stands for the screen behind, which renders again when the modal closes. */
const Screen = () => {
  modal = useGlobalModal();
  if (slowRenderMs && !modal.isVisible) {
    const end = Date.now() + slowRenderMs;
    while (Date.now() < end);
    catchUpUiThread();
  }
  return null;
};

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const settle = () => wait(CLOSE_MS * 4);
const isUp = () => [...mockSheets].some((sheet) => sheet.position === 0);
const tapChip = () => modal.showModal(<Text>filters</Text>);

const actFlag = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };

beforeEach(async () => {
  mockSheets.clear();
  mockAnimations = [];
  slowRenderMs = 0;
  await render(
    <GlobalModalProvider>
      <BottomSheetModalProvider>
        <Screen />
        <GlobalModal />
      </BottomSheetModalProvider>
    </GlobalModalProvider>,
  );
  // The order of React's own tasks is what is under test, so nothing is batched
  // on its behalf.
  actFlag.IS_REACT_ACT_ENVIRONMENT = false;
  tapChip();
  await settle();
  expect(isUp()).toBe(true);
});

afterEach(async () => {
  await settle();
  actFlag.IS_REACT_ACT_ENVIRONMENT = true;
  await act(async () => {});
});

describe("GlobalModal, opened again", () => {
  it("opens after a quick close", async () => {
    modal.hideModal();
    await settle();
    tapChip();
    await settle();
    expect(isUp()).toBe(true);
  });

  it("opens after a close whose render outlasts the animation", async () => {
    slowRenderMs = CLOSE_MS * 2;
    modal.hideModal();
    await settle();
    await settle();
    slowRenderMs = 0;
    tapChip();
    await settle();
    expect(isUp()).toBe(true);
  });

  it("opens when tapped while it is still closing", async () => {
    modal.hideModal();
    await wait(CLOSE_MS / 2);
    tapChip();
    await settle();
    expect(isUp()).toBe(true);
  });

  it("is not stuck by Back after a tap that opened nothing", async () => {
    slowRenderMs = CLOSE_MS * 2;
    modal.hideModal();
    await settle();
    await settle();
    slowRenderMs = 0;
    tapChip();
    await settle();
    modal.hideModal();
    await settle();
    for (let tap = 0; tap < 5 && !isUp(); tap++) {
      tapChip();
      await settle();
    }
    expect(isUp()).toBe(true);
  });
});
