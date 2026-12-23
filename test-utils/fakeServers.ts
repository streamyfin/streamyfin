/** What a fake server does with a request to its origin. */
export type FakeAnswer =
  | {
      status: number;
      body?: string;
      contentType?: string;
      /**
       * The body stops there and never ends. Once the request is aborted,
       * reading it fails on iOS; on Android it ends with what had arrived.
       */
      stalls?: "ios" | "android";
      /** Where the answer came from, when it is not the address asked. */
      url?: string;
    }
  | "no-answer";

const aborted = (signal?: AbortSignal | null) =>
  new Promise<void>((resolve) => {
    if (signal?.aborted) resolve();
    signal?.addEventListener("abort", () => resolve());
  });

/**
 * Stands in for the global `fetch`, which resolves as soon as the status and
 * the headers are in. An origin left out gives no answer.
 */
export function serveOrigins(answers: Record<string, FakeAnswer>) {
  return jest
    .spyOn(globalThis, "fetch")
    .mockImplementation(async (input, init) => {
      const url = String(input);
      const answer = answers[new URL(url).origin];
      if (!answer || answer === "no-answer") {
        throw new TypeError("Network request failed");
      }
      const { status, body = "", stalls } = answer;
      return {
        ok: status >= 200 && status < 300,
        status,
        url: answer.url ?? url,
        headers: new Headers({ "content-type": answer.contentType ?? "" }),
        text: async () => {
          if (stalls) await aborted(init?.signal);
          if (stalls === "ios") throw new Error("The request was canceled");
          return body;
        },
      } as Response;
    });
}
