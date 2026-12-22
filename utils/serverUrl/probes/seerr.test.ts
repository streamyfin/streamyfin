import axios, { AxiosError, type AxiosResponse } from "axios";
import { resolveServerUrl } from "../resolve";
import { seerrProbe } from "./seerr";

const headers = { "X-Proxy-Secret": "example" };

type Answer = { status: number; data?: unknown } | "tls-error";

/** Answers each address the way axios does, and lists what was asked. */
function serve(answers: Record<string, Answer>) {
  return jest.spyOn(axios, "get").mockImplementation(async (url) => {
    const answer = answers[new URL(url).origin];
    if (!answer || answer === "tls-error") {
      throw new AxiosError("Network Error", AxiosError.ERR_NETWORK);
    }
    const response = answer as AxiosResponse;
    if (answer.status >= 200 && answer.status < 300) return response;
    throw new AxiosError(
      `Request failed with status code ${answer.status}`,
      AxiosError.ERR_BAD_REQUEST,
      undefined,
      undefined,
      response,
    );
  });
}

afterEach(() => jest.restoreAllMocks());

test("finds a Seerr that only speaks http on its port, headers set", async () => {
  const get = serve({
    "https://192.0.2.10:5055": "tls-error",
    "http://192.0.2.10:5055": { status: 200, data: { version: "3.0.0" } },
  });

  await expect(
    resolveServerUrl("192.0.2.10:5055", seerrProbe, { headers }),
  ).resolves.toMatchObject({ ok: true, url: "http://192.0.2.10:5055" });
  expect(get).toHaveBeenCalledTimes(2);
});

test("keeps the headers off http when the https gateway refuses them", async () => {
  const get = serve({
    "https://seerr.example.com": { status: 403 },
    "http://seerr.example.com": { status: 200, data: { version: "3.0.0" } },
  });

  await expect(
    resolveServerUrl("seerr.example.com", seerrProbe, { headers }),
  ).resolves.toEqual({ ok: false, reason: "wrong-service" });
  expect(get.mock.calls.map(([url]) => url)).toEqual([
    "https://seerr.example.com/api/v1/status",
  ]);
});
