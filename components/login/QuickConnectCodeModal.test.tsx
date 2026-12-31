import { act, fireEvent, render, screen } from "@testing-library/react-native";
import type React from "react";
import { Dimensions, Text } from "react-native";
import { SHEET_MAX_HEIGHT_RATIO } from "@/constants/Values";
import { QuickConnectCodeModal } from "./QuickConnectCodeModal";

jest.mock("react-native-qrcode-svg", () => ({
  __esModule: true,
  default: (props: { value: string }) => MockQRCode(props),
}));
const MockQRCode = (props: { value: string }) => <Text>{props.value}</Text>;

const mockPresent = jest.fn();
const mockDismiss = jest.fn();
let mockSheetChange: ((index: number) => void) | undefined;
let mockSheetProps: Record<string, unknown> = {};
jest.mock("@gorhom/bottom-sheet", () => {
  const React = jest.requireActual("react");
  const { View } = jest.requireActual("react-native");
  return {
    BottomSheetModal: React.forwardRef(
      (
        props: {
          children: React.ReactNode;
          onChange: (index: number) => void;
        },
        ref: React.Ref<unknown>,
      ) => {
        mockSheetChange = props.onChange;
        mockSheetProps = props;
        React.useImperativeHandle(ref, () => ({
          present: () => mockPresent(),
          dismiss: () => mockDismiss(),
        }));
        return props.children;
      },
    ),
    BottomSheetScrollView: View,
    BottomSheetBackdrop: () => null,
  };
});

describe("QuickConnectCodeModal", () => {
  beforeEach(() => {
    mockSheetChange = undefined;
  });

  test("replaces a server-expired code with a new-code action", async () => {
    const retry = jest.fn();
    const view = await render(
      <QuickConnectCodeModal
        code='123456'
        status='waiting'
        serverUrl='https://media.example.com/jellyfin/'
        serverName='Media'
        onNewCode={retry}
        onClose={() => {}}
      />,
    );
    expect(screen.getByText("123456")).toBeTruthy();

    await view.rerender(
      <QuickConnectCodeModal
        code='123456'
        status='expired'
        serverUrl='https://media.example.com/jellyfin/'
        serverName='Media'
        onNewCode={retry}
        onClose={() => {}}
      />,
    );

    expect(screen.queryByText("123456")).toBeNull();
    expect(screen.queryByText("login.tap_code_to_copy")).toBeNull();
    expect(screen.getByText("pairing.code_expired")).toBeTruthy();
    await fireEvent.press(screen.getByText("pairing.get_new_code"));
    expect(retry).toHaveBeenCalledTimes(1);
  });

  test("explains when Quick Connect is turned off and hides the code", async () => {
    await render(
      <QuickConnectCodeModal
        code='123456'
        status='disabled'
        serverUrl='https://media.example.com/jellyfin/'
        serverName='Media'
        onNewCode={() => {}}
        onClose={() => {}}
      />,
    );

    expect(
      screen.getByText("companion_login.error_quick_connect_disabled"),
    ).toBeTruthy();
    expect(screen.queryByText("123456")).toBeNull();
    expect(screen.queryByText("pairing.get_new_code")).toBeNull();
  });

  test.each(["authenticating", "signed-in"] as const)(
    "hides the code while Quick Connect is %s",
    async (status) => {
      await render(
        <QuickConnectCodeModal
          code='123456'
          status={status}
          serverUrl='https://media.example.com/jellyfin/'
          serverName='Media'
          onNewCode={() => {}}
          onClose={() => {}}
        />,
      );
      expect(screen.queryByText("123456")).toBeNull();
      expect(screen.getByText("common.loading")).toBeTruthy();
    },
  );

  test("reports a swipe dismissal once and can present another code", async () => {
    const close = jest.fn();
    const view = await render(
      <QuickConnectCodeModal
        code='123456'
        status='waiting'
        serverUrl='https://media.example.com/jellyfin/'
        serverName='Media'
        onNewCode={() => {}}
        onClose={close}
      />,
    );
    await act(async () => {
      mockSheetChange?.(0);
      mockSheetChange?.(-1);
    });
    expect(close).toHaveBeenCalledTimes(1);
    await view.rerender(
      <QuickConnectCodeModal
        code={null}
        status='idle'
        serverUrl='https://media.example.com/jellyfin/'
        serverName='Media'
        onNewCode={() => {}}
        onClose={close}
      />,
    );
    expect(mockDismiss).not.toHaveBeenCalled();
    await view.rerender(
      <QuickConnectCodeModal
        code='654321'
        status='waiting'
        serverUrl='https://media.example.com/jellyfin/'
        serverName='Media'
        onNewCode={() => {}}
        onClose={close}
      />,
    );
    expect(mockPresent).toHaveBeenCalledTimes(2);
    expect(screen.getByText("654321")).toBeTruthy();
  });

  test("keeps an expired code hidden during the dismissal animation", async () => {
    const props = {
      serverUrl: "https://media.example.com/jellyfin/",
      serverName: "Media",
      onNewCode: () => {},
      onClose: () => {},
    };
    const view = await render(
      <QuickConnectCodeModal {...props} code='123456' status='expired' />,
    );

    await view.rerender(
      <QuickConnectCodeModal {...props} code={null} status='idle' />,
    );

    expect(screen.queryByText("123456")).toBeNull();
    expect(screen.getByText("pairing.code_expired")).toBeTruthy();
  });
});

const qrProps = {
  code: "123456",
  status: "waiting" as const,
  serverUrl: "https://media.example.com/jellyfin/",
  serverName: "Media",
  onNewCode: () => {},
  onClose: () => {},
};
const pairingUrl =
  "https://media.example.com/jellyfin/web/#/quickconnect?code=123456";

test("expands and collapses the QR code with the current server and code", async () => {
  await render(<QuickConnectCodeModal {...qrProps} />);
  expect(screen.queryByText(pairingUrl)).toBeNull();
  await fireEvent.press(screen.getByRole("button", { name: "login.qr_code" }));
  expect(screen.getByText(pairingUrl)).toBeTruthy();
  expect(screen.getByRole("button", { expanded: true })).toBeTruthy();
  expect(screen.getByText("123456")).toBeTruthy();
  await fireEvent.press(screen.getByRole("button", { name: "login.qr_code" }));
  expect(screen.queryByText(pairingUrl)).toBeNull();
});

test.each(["expired", "disabled", "authenticating", "signed-in"] as const)(
  "removes an expanded QR code when the attempt is %s",
  async (status) => {
    const view = await render(<QuickConnectCodeModal {...qrProps} />);
    await fireEvent.press(screen.getByText("login.qr_code"));
    await view.rerender(<QuickConnectCodeModal {...qrProps} status={status} />);
    expect(screen.queryByText(pairingUrl)).toBeNull();
    expect(screen.queryByText("login.qr_code")).toBeNull();
  },
);

test("collapses for a replacement code and encodes only the new code", async () => {
  const view = await render(<QuickConnectCodeModal {...qrProps} />);
  await fireEvent.press(screen.getByText("login.qr_code"));
  await view.rerender(<QuickConnectCodeModal {...qrProps} code='654321' />);
  expect(screen.queryByText(pairingUrl)).toBeNull();
  expect(screen.getByRole("button", { expanded: false })).toBeTruthy();
  await fireEvent.press(screen.getByText("login.qr_code"));
  expect(
    screen.getByText(
      "https://media.example.com/jellyfin/web/#/quickconnect?code=654321",
    ),
  ).toBeTruthy();
});

test("sizes the sheet to its content, with or without the QR code", async () => {
  await render(<QuickConnectCodeModal {...qrProps} />);
  for (const _ of ["collapsed", "expanded"]) {
    expect(mockSheetProps.snapPoints).toBeUndefined();
    expect(mockSheetProps.enableDynamicSizing).not.toBe(false);
    expect(mockSheetProps.maxDynamicContentSize).toBe(
      Dimensions.get("window").height * SHEET_MAX_HEIGHT_RATIO,
    );
    await fireEvent.press(screen.getByText("login.qr_code"));
  }
});

test("keeps the open QR code in place while the sheet closes", async () => {
  const view = await render(<QuickConnectCodeModal {...qrProps} />);
  await fireEvent.press(screen.getByText("login.qr_code"));
  await act(async () => mockSheetChange?.(0));
  await view.rerender(
    <QuickConnectCodeModal {...qrProps} code={null} status='idle' />,
  );
  expect(screen.getByText(pairingUrl)).toBeTruthy();

  await view.rerender(<QuickConnectCodeModal {...qrProps} code='654321' />);
  expect(screen.getByRole("button", { expanded: false })).toBeTruthy();
});

// Over http the camera would open a page that sends the password in clear.
test.each([
  ["https://media.example.com", "pairing.scan_quick_connect"],
  ["http://jellyfin.local:8096", "pairing.scan_with_app"],
])("says what to scan the QR code of %s with", async (serverUrl, hint) => {
  await render(<QuickConnectCodeModal {...qrProps} serverUrl={serverUrl} />);
  await fireEvent.press(screen.getByText("login.qr_code"));
  expect(screen.getByText(hint)).toBeTruthy();
});
