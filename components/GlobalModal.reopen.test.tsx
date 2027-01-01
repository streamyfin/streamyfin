import { act, fireEvent, render, screen } from "@testing-library/react-native";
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
import {
  getServerCustomHeaders,
  updateServerCustomHeaders,
} from "@/utils/secureCredentials";
import { GlobalModal } from "./GlobalModal";
import { PreviousServersList } from "./PreviousServersList";

/**
 * The library's real modal and portal run here. Only the sheet they drive is a
 * double: it keeps the real one's rules (animates once when it mounts, ignores
 * a snap while it is forced closed, says nothing of an animation back to the
 * index it never left) and its timing, where the UI thread ends an animation on
 * time even while JS is busy.
 */
const CLOSE_MS = 60;
/** Far past any real wait here, and short of Jest's own 5 s limit. */
const STUCK_MS = 3000;

/** Never steps back, unlike Date.now(), which performance.now() is under Jest. */
const now = () => Number(process.hrtime.bigint()) / 1e6;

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
  /** Lets go of it towards an index, as a finger does. */
  release: (to: number) => void;
}

const mockSheets = new Set<Sheet>();
/** Runs between the two calls a sheet makes as it ends its close. */
let onceClosed: (() => void) | undefined;
interface Animation {
  sheet: Sheet;
  due: number;
  finish: () => void;
}
let mockAnimations: Animation[] = [];

const endAnimations = (isOver: (animation: Animation) => boolean) => {
  const over = mockAnimations.filter(isOver);
  mockAnimations = mockAnimations.filter((a) => !over.includes(a));
  for (const animation of over) animation.finish();
};

/** Keeps JS busy from the moment a sheet starts to move. */
let mockBusyAsItMovesMs = 0;
/** Animations turned off in the phone's settings: over before JS hears of it. */
let mockInstant = false;
const blockJs = (ms: number) => {
  const end = now() + ms;
  while (now() < end);
  // Ends what the UI thread would have ended by now.
  endAnimations((a) => now() >= a.due);
};

const mockBottomSheet = forwardRef<unknown, SheetProps>((props, ref) => {
  const latest = useRef(props);
  latest.current = props;
  const sheet = useRef<Sheet>({
    index: -1,
    position: -1,
    release: (to) => {
      sheet.forced = undefined;
      animate(to);
    },
  }).current;

  const animate = (to: number) => {
    if (sheet.position === to) return;
    mockAnimations = mockAnimations.filter((a) => a.sheet !== sheet);
    sheet.next = to;
    sheet.position = Number.NaN;
    // Asked as it is delivered: with JS busy until the end, it is never said.
    setImmediate(() => {
      if (to !== sheet.index) latest.current.onAnimate(sheet.index, to, 0, 0);
    });
    const finish = () => {
      const changed = sheet.index !== to;
      Object.assign(sheet, {
        index: to,
        position: to,
        next: undefined,
        forced: undefined,
      });
      if (changed) {
        setImmediate(() => {
          latest.current.onChange(to, 0, 0);
          if (to === -1) onceClosed?.();
        });
      }
      if (to === -1) setImmediate(() => latest.current.onClose());
    };
    if (mockInstant) {
      finish();
      return;
    }
    const animation = { sheet, due: now() + CLOSE_MS, finish };
    mockAnimations.push(animation);
    // Its only timer: asked for the time, it could find it early and never end.
    setTimeout(() => endAnimations((a) => a === animation), CLOSE_MS + 1);
    if (mockBusyAsItMovesMs) blockJs(mockBusyAsItMovesMs);
  };

  useEffect(() => {
    mockSheets.add(sheet);
    animate(0);
    return () => {
      mockSheets.delete(sheet);
      // As a shared value does when its component goes.
      mockAnimations = mockAnimations.filter((a) => a.sheet !== sheet);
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
    BottomSheetScrollView: ({ children }: { children: ReactNode }) => children,
    BottomSheetModal: jest.requireActual(
      `${components}/bottomSheetModal/BottomSheetModal`,
    ).default,
    BottomSheetModalProvider: jest.requireActual(
      `${components}/bottomSheetModalProvider/BottomSheetModalProvider`,
    ).default,
  };
});

const mockServer = { address: "http://server.test", accounts: [] };
jest.mock(
  "@/modules/background-downloader/src/BackgroundDownloaderModule",
  () =>
    jest
      .requireActual("@/test-utils/backgroundDownloader")
      .nativeDownloaderModule(),
);
jest.mock("react-native-mmkv", () => ({
  ...jest.requireActual("@/test-utils/mmkv").mmkvModule,
  useMMKVString: () => [JSON.stringify([mockServer]), () => {}],
}));
jest.mock("@/providers/JellyfinProvider", () => ({
  useJellyfin: () => ({}),
}));
jest.mock("./AccountsSheet", () => ({ AccountsSheet: () => null }));
jest.mock("./PINEntryModal", () => ({ PINEntryModal: () => null }));
jest.mock("./PasswordEntryModal", () => ({ PasswordEntryModal: () => null }));
jest.mock("react-native-gesture-handler/ReanimatedSwipeable", () => ({
  __esModule: true,
  default: ({ renderRightActions }: { renderRightActions: () => ReactNode }) =>
    renderRightActions(),
}));

const { BottomSheetModalProvider } = jest.requireMock("@gorhom/bottom-sheet");

let modal: GlobalModalContextType;
let slowRenderMs = 0;

/** Stands for the screen behind, which renders again when the modal closes. */
const Screen = () => {
  modal = useGlobalModal();
  if (slowRenderMs && !modal.isVisible) blockJs(slowRenderMs);
  return null;
};

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const nextTask = () => new Promise((resolve) => setImmediate(resolve));
const nextFrame = () =>
  new Promise((resolve) => requestAnimationFrame(resolve));
/** Until nothing has moved for a while: a tap takes some frames to reach the sheet. */
const settle = async () => {
  const start = now();
  let still = start;
  let frames = 0;
  while (frames < 8 || now() - still < CLOSE_MS * 2) {
    if (now() - start > STUCK_MS) {
      throw new Error(
        `The sheets never came to rest: ${mockAnimations.length} still moving after ${STUCK_MS} ms`,
      );
    }
    await nextFrame();
    frames++;
    if (mockAnimations.length) {
      still = now();
      frames = 0;
    }
  }
};
const isUp = () => [...mockSheets].some((sheet) => sheet.position === 0);
const tapChip = (label = "filters") => modal.showModal(<Text>{label}</Text>);
const swipe = (to: number) => {
  for (const sheet of mockSheets) sheet.release(to);
};

const actFlag = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };

beforeEach(async () => {
  mockSheets.clear();
  mockAnimations = [];
  slowRenderMs = 0;
  mockBusyAsItMovesMs = 0;
  mockInstant = false;
  onceClosed = undefined;
  await render(
    <GlobalModalProvider>
      <BottomSheetModalProvider>
        <Screen />
        <PreviousServersList onServerSelect={() => {}} />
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
    // Left there, closed, it would keep its content alive under the app.
    expect(screen.queryByText("filters")).toBeNull();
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

  it("opens when tapped while it is being swiped away", async () => {
    swipe(-1);
    await wait(CLOSE_MS / 2);
    tapChip("sort");
    await settle();
    expect(isUp()).toBe(true);
    expect(screen.getByText("sort")).toBeTruthy();
    expect(modal.isVisible).toBe(true);
  });

  // An action in Android's menu: the menu closes, and the action opens SyncPlay
  // in the same press.
  it("opens what is asked for in the same press that closed it", async () => {
    modal.hideModal();
    tapChip("syncplay");
    await settle();
    expect(isUp()).toBe(true);
    expect(screen.getByText("syncplay")).toBeTruthy();
    expect(screen.queryByText("filters")).toBeNull();
    expect(modal.isVisible).toBe(true);
  });

  it("shows the last sheet asked for while it was closing", async () => {
    modal.hideModal();
    await wait(CLOSE_MS / 2);
    tapChip("genres");
    tapChip("years");
    await settle();
    expect(isUp()).toBe(true);
    expect(screen.getByText("years")).toBeTruthy();
    expect(screen.queryByText("genres")).toBeNull();
  });

  it("stays closed when what was asked while closing is closed too", async () => {
    modal.hideModal();
    await wait(CLOSE_MS / 2);
    tapChip();
    modal.hideModal();
    await settle();
    expect(isUp()).toBe(false);
    expect(modal.isVisible).toBe(false);
    tapChip();
    await settle();
    expect(isUp()).toBe(true);
  });

  it("opens when tapped as the close ends", async () => {
    modal.hideModal();
    onceClosed = () => {
      onceClosed = undefined;
      tapChip("sort");
    };
    await settle();
    expect(isUp()).toBe(true);
    expect(screen.getByText("sort")).toBeTruthy();
  });

  it("opens after content replaced as it closed, with a slow render", async () => {
    slowRenderMs = CLOSE_MS * 2;
    tapChip("sort");
    modal.hideModal();
    await settle();
    await settle();
    slowRenderMs = 0;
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

  // A SyncPlay request that answers late, or a filter's own delay before it
  // closes: the sheet they close may have been swiped away since.
  it("is not stuck by a close that comes once it is gone", async () => {
    swipe(-1);
    await settle();
    modal.hideModal();
    await settle();
    tapChip();
    await settle();
    expect(isUp()).toBe(true);
  });

  // The second one unmounts the sheet before the library has said that the first
  // one started: what it says then is about a sheet that is gone.
  it("opens after two closes in a row as it finishes opening", async () => {
    modal.hideModal();
    await settle();
    tapChip();
    while (!mockAnimations.length) await nextTask();
    await nextTask();
    blockJs(CLOSE_MS);
    modal.hideModal();
    modal.hideModal();
    await settle();
    expect(isUp()).toBe(false);
    tapChip();
    await settle();
    expect(isUp()).toBe(true);
  });

  it("opens and closes with animations turned off", async () => {
    modal.hideModal();
    await settle();
    mockInstant = true;
    for (const close of [() => modal.hideModal(), () => swipe(-1)]) {
      tapChip();
      await settle();
      expect(isUp()).toBe(true);
      close();
      await settle();
      expect(isUp()).toBe(false);
      expect(modal.isVisible).toBe(false);
    }
    tapChip();
    await settle();
    expect(isUp()).toBe(true);
  });

  // Asked for, drawn, presented, mounted: closing has to work at each step.
  it.each([0, 1, 2, 3, 4, 5, 6, 8, 10, 12])(
    "is not stuck by a close %i tasks after the tap",
    async (tasks) => {
      modal.hideModal();
      await settle();
      tapChip();
      for (let i = 0; i < tasks; i++) await nextTask();
      modal.hideModal();
      await settle();
      expect(isUp()).toBe(false);
      tapChip();
      await settle();
      expect(isUp()).toBe(true);
    },
  );
});

// What a page keeps to close its own sheet as it leaves, whatever came since.
describe("the close a sheet is opened with", () => {
  it("closes that sheet", async () => {
    const close = modal.showModal(<Text>menu</Text>);
    await settle();
    close();
    await settle();
    expect(isUp()).toBe(false);
    expect(modal.isVisible).toBe(false);
    tapChip();
    await settle();
    expect(isUp()).toBe(true);
  });

  // Every day's case: a menu used, put away, then the page it was on left.
  it("does not hold back the next sheet once its own was swiped away", async () => {
    const close = modal.showModal(<Text>menu</Text>);
    await settle();
    swipe(-1);
    await settle();
    close();
    await settle();
    expect(isUp()).toBe(false);
    tapChip("sort");
    await settle();
    expect(isUp()).toBe(true);
    expect(screen.getByText("sort")).toBeTruthy();
    expect(modal.isVisible).toBe(true);
  });

  it("leaves the sheet that took its place", async () => {
    const close = modal.showModal(<Text>menu</Text>);
    await settle();
    tapChip("sort");
    await settle();
    close();
    await settle();
    expect(isUp()).toBe(true);
    expect(screen.getByText("sort")).toBeTruthy();
  });

  it("leaves the sheet asked for while its own was closing", async () => {
    const close = modal.showModal(<Text>menu</Text>);
    await settle();
    modal.hideModal();
    await wait(CLOSE_MS / 2);
    tapChip("sort");
    close();
    await settle();
    expect(isUp()).toBe(true);
    expect(screen.getByText("sort")).toBeTruthy();
  });
});

describe("the custom headers of a saved server", () => {
  const header = (value: string) => ({ key: "X-Key", value, enabled: true });
  const editHeaders = () =>
    fireEvent.press(screen.getByLabelText("custom_headers.title"));

  // The first editor saves as it goes away, after the tap that asks for the
  // second one.
  it("keeps an edit when the editor is opened again as it closes", async () => {
    modal.hideModal();
    updateServerCustomHeaders(mockServer.address, [header("old")]);
    await settle();
    editHeaders();
    await settle();
    fireEvent.changeText(screen.getByDisplayValue("old"), "new");
    await settle();

    modal.hideModal();
    await wait(CLOSE_MS / 2);
    editHeaders();
    await settle();
    expect(isUp()).toBe(true);
    expect(screen.getByDisplayValue(/^(old|new)$/).props.value).toBe("new");

    modal.hideModal();
    await settle();
    expect(getServerCustomHeaders(mockServer.address)[0].value).toBe("new");
  });
});

describe("GlobalModal, closing", () => {
  // The library then never says that the sheet started to move.
  it("closes a sheet that opened while the app was busy", async () => {
    modal.hideModal();
    await settle();
    mockBusyAsItMovesMs = CLOSE_MS * 2;
    tapChip();
    await settle();
    mockBusyAsItMovesMs = 0;
    expect(isUp()).toBe(true);
    modal.hideModal();
    await settle();
    expect(isUp()).toBe(false);
    tapChip();
    await settle();
    expect(isUp()).toBe(true);
  });

  it("keeps its content until it is gone", async () => {
    modal.hideModal();
    await wait(CLOSE_MS / 2);
    expect(screen.getByText("filters")).toBeTruthy();
    expect(modal.isVisible).toBe(false);
    await settle();
    expect(screen.queryByText("filters")).toBeNull();
  });

  // How the custom headers are saved: from the unmount, so once and only once.
  it("unmounts its content once, however it closes", async () => {
    const saved = jest.fn();
    const Draft = () => {
      useEffect(() => saved, []);
      return null;
    };
    modal.showModal(<Draft />);
    await settle();
    slowRenderMs = CLOSE_MS * 2;
    modal.hideModal();
    await settle();
    await settle();
    expect(saved).toHaveBeenCalledTimes(1);
    slowRenderMs = 0;

    modal.showModal(<Draft />);
    await settle();
    swipe(-1);
    await wait(CLOSE_MS / 2);
    tapChip();
    await settle();
    expect(saved).toHaveBeenCalledTimes(2);
  });

  // The finger cancels the close and the library reports nothing: only asking
  // again closes the sheet.
  describe("caught by a finger and put back", () => {
    beforeEach(async () => {
      modal.hideModal();
      await wait(CLOSE_MS / 2);
      swipe(0);
      await settle();
      expect(isUp()).toBe(true);
    });

    it("closes when asked again", async () => {
      modal.hideModal();
      await settle();
      expect(isUp()).toBe(false);
    });

    it("gives way to the next sheet", async () => {
      tapChip("sort");
      await settle();
      await settle();
      expect(isUp()).toBe(true);
      expect(screen.getByText("sort")).toBeTruthy();
    });
  });
});
