import { fireEvent, render, screen } from "@testing-library/react-native";
import { markExpectedError } from "@/utils/errors";
import { PasswordEntryModal } from "./PasswordEntryModal";

// A gateway that wants a header the app cannot send refuses the password too.
test.each([
  [
    "what the sign-in says went wrong",
    markExpectedError(new Error("the header X-Gateway was not sent")),
    "the header X-Gateway was not sent",
  ],
  [
    "a wrong password for any other failure",
    new Error("Request failed with status code 401"),
    "password.invalid_password",
  ],
])("shows %s", async (_case, failure, shown) => {
  await render(
    <PasswordEntryModal
      visible
      onClose={() => {}}
      onSubmit={() => Promise.reject(failure)}
      username='someone'
    />,
  );
  await fireEvent.changeText(
    screen.getByPlaceholderText("login.password_placeholder"),
    "secret",
  );
  await fireEvent.press(screen.getByText("common.login"));

  expect(screen.getByText(shown)).toBeTruthy();
});
