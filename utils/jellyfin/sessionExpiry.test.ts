import { AxiosError, type AxiosResponse } from "axios";
import { endsSession } from "@/utils/jellyfin/sessionExpiry";

const failure = (
  status: number | undefined,
  url: string,
  answer: Partial<AxiosResponse> = {},
) =>
  new AxiosError(
    "request failed",
    "ERR_BAD_REQUEST",
    { url } as never,
    undefined,
    status ? ({ status, ...answer } as AxiosResponse) : undefined,
  );

describe("endsSession", () => {
  test("ends the session on a 401 from an ordinary request", () => {
    expect(
      endsSession(failure(401, "https://media.example.com/Users/Me")),
    ).toBe(true);
  });

  // Measured on Jellyfin 12.4: the token goes on working after each of these.
  test.each([
    ["a library the user may not open", "/Items?parentId=library-1"],
    ["an item the user may not delete", "/Items/playlist-1"],
  ])("keeps the session when the server refuses %s", (_, path) => {
    const refusal = failure(401, `https://media.example.com${path}`, {
      data: "Unauthorized access",
      headers: { "content-type": "application/json; charset=utf-8" },
    });
    expect(endsSession(refusal)).toBe(false);
  });

  // Media types are case-insensitive, and a proxy may rewrite them.
  test("keeps the session on a refusal whose JSON type is written in capitals", () => {
    const refusal = failure(401, "https://media.example.com/Items", {
      headers: { "content-type": "Application/JSON; charset=utf-8" },
    });
    expect(endsSession(refusal)).toBe(false);
  });

  test.each([
    ["no body, as for a token that was revoked", {}, ""],
    ["plain text", { "content-type": "text/plain" }, "Error processing"],
    [
      "JSON named in a parameter only",
      { "content-type": 'text/plain; profile="application/json"' },
      "Error processing",
    ],
  ])("ends the session on a 401 with %s", (_, headers, data) => {
    expect(
      endsSession(
        failure(401, "https://media.example.com/Items", { headers, data }),
      ),
    ).toBe(true);
  });

  // Jellyfin answers an approval with a 401 while Quick Connect is turned off.
  // That says nothing about the token, which still works everywhere else.
  test("keeps the session on a 401 from Quick Connect", () => {
    expect(
      endsSession(
        failure(
          401,
          "https://media.example.com/QuickConnect/Authorize?code=123456",
        ),
      ),
    ).toBe(false);
    expect(
      endsSession(
        failure(401, "https://media.example.com/jf/quickconnect/Connect"),
      ),
    ).toBe(false);
  });

  // A server can sit behind any base path, Quick Connect's name included:
  // only the Quick Connect routes themselves count.
  test("ends the session behind a base path that looks like Quick Connect", () => {
    expect(
      endsSession(failure(401, "https://host/quickconnect/Shows/NextUp")),
    ).toBe(true);
    expect(
      endsSession(
        failure(401, "https://host/Items?searchTerm=/QuickConnect/Authorize"),
      ),
    ).toBe(true);
  });

  test("keeps the session for each Quick Connect route behind a base path", () => {
    for (const route of ["Enabled", "Initiate", "Connect", "Authorize"]) {
      expect(
        endsSession(
          failure(401, `https://host/quickconnect/QuickConnect/${route}`),
        ),
      ).toBe(false);
    }
  });

  test("keeps the session on anything but a 401", () => {
    expect(endsSession(failure(403, "https://media.example.com/Items"))).toBe(
      false,
    );
    expect(
      endsSession(failure(undefined, "https://media.example.com/Items")),
    ).toBe(false);
    expect(endsSession(new Error("boom"))).toBe(false);
  });
});
