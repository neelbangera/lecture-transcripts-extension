import { createVerify, generateKeyPairSync } from "node:crypto";

import { describe, expect, it } from "vitest";

// @ts-expect-error -- plain JavaScript release script without declarations.
import { publishToWebStore, signAssertion } from "../scripts/publish-webstore.mjs";

const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const account = {
  client_email: "publisher@project.iam.gserviceaccount.com",
  private_key: privateKey.export({ type: "pkcs8", format: "pem" }) as string,
};
const extensionId = "abcdefghijklmnopabcdefghijklmnop";
const item = `v2/publishers/pub-1/items/${extensionId}`;

function run(replies: Array<{ status?: number; body: unknown }>) {
  const calls: Array<{ method: string; url: string }> = [];
  const fetchFn = async (url: string, init?: RequestInit) => {
    calls.push({ method: init?.method ?? "GET", url });
    const reply = replies.shift();
    if (!reply) throw new Error(`unexpected request: ${url}`);
    return new Response(JSON.stringify(reply.body), { status: reply.status ?? 200 });
  };
  const result = publishToWebStore({
    zip: Buffer.from("zip"),
    account,
    publisherId: "pub-1",
    extensionId,
    fetchFn,
    sleep: async () => undefined,
    log: () => undefined,
    maxPolls: 2,
  }) as Promise<{ state: string }>;
  return { calls, result };
}

const TOKEN = { body: { access_token: "token" } };

describe("publish-webstore", () => {
  it("signs a verifiable service-account assertion", () => {
    const [header, claims, signature] = signAssertion(account, 1000).split(".");
    const verified = createVerify("RSA-SHA256")
      .update(`${header}.${claims}`)
      .verify(publicKey, Buffer.from(signature, "base64url"));
    expect(verified).toBe(true);
    expect(JSON.parse(Buffer.from(claims, "base64url").toString())).toMatchObject({
      iss: account.client_email,
      scope: "https://www.googleapis.com/auth/chromewebstore",
      exp: 4600,
    });
  });

  it("uploads, waits for processing, then publishes", async () => {
    const { calls, result } = run([
      TOKEN,
      { body: { uploadState: "IN_PROGRESS" } },
      { body: { lastAsyncUploadState: "SUCCEEDED" } },
      { body: { state: "PENDING_REVIEW" } },
    ]);
    expect((await result).state).toBe("PENDING_REVIEW");
    const api = "https://chromewebstore.googleapis.com";
    expect(calls.slice(1)).toEqual([
      { method: "POST", url: `${api}/upload/${item}:upload` },
      { method: "GET", url: `${api}/${item}:fetchStatus` },
      { method: "POST", url: `${api}/${item}:publish` },
    ]);
  });

  it.each([
    ["a failed upload", [TOKEN, { body: { uploadState: "FAILED" } }], /state: FAILED/],
    ["an HTTP error", [TOKEN, { status: 400, body: { error: "old version" } }], /HTTP 400.*old version/],
    [
      "an upload that never finishes",
      [
        TOKEN,
        { body: { uploadState: "IN_PROGRESS" } },
        { body: { lastAsyncUploadState: "IN_PROGRESS" } },
        { body: { lastAsyncUploadState: "IN_PROGRESS" } },
      ],
      /state: IN_PROGRESS/,
    ],
  ])("never publishes after %s", async (_name, replies, message) => {
    const { calls, result } = run(replies);
    await expect(result).rejects.toThrow(message);
    expect(calls.some((call) => call.url.endsWith(":publish"))).toBe(false);
  });
});
