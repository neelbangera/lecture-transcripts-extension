/**
 * Upload a packaged extension zip to the Chrome Web Store and submit it for
 * review, using the Chrome Web Store API v2 and a Google service account.
 *
 *   node scripts/publish-webstore.mjs <extension.zip>
 *
 * Environment:
 *   CWS_SERVICE_ACCOUNT_JSON  service-account key file contents (secret)
 *   CWS_PUBLISHER_ID          Developer Dashboard > Publisher > Settings
 *   CWS_EXTENSION_ID          32-character store item ID
 *
 * The API cannot create an item: the first version is uploaded by hand. See
 * docs/CHROME_WEB_STORE.md. No dependencies, so the CI job holding the secret
 * never has to run `npm ci`.
 */

import { createSign } from "node:crypto";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

const API = "https://chromewebstore.googleapis.com";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const SCOPE = "https://www.googleapis.com/auth/chromewebstore";

const base64url = (value) => Buffer.from(value).toString("base64url");

export function signAssertion(account, nowSeconds) {
  const header = base64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claims = base64url(
    JSON.stringify({
      iss: account.client_email,
      scope: SCOPE,
      aud: TOKEN_URL,
      iat: nowSeconds,
      exp: nowSeconds + 3600,
    }),
  );
  const unsigned = `${header}.${claims}`;
  const signature = createSign("RSA-SHA256").update(unsigned).sign(account.private_key);
  return `${unsigned}.${signature.toString("base64url")}`;
}

async function requestJson(fetchFn, label, url, init) {
  const response = await fetchFn(url, init);
  const text = await response.text();
  if (!response.ok) throw new Error(`${label} failed (HTTP ${response.status}): ${text}`);
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`${label} returned invalid JSON`);
  }
}

export async function publishToWebStore({
  zip,
  account,
  publisherId,
  extensionId,
  fetchFn = fetch,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  log = console.log,
  pollMs = 5_000,
  maxPolls = 60,
}) {
  if (!/^[a-p]{32}$/.test(extensionId)) {
    throw new Error("CWS_EXTENSION_ID must be the 32-character store item ID");
  }
  if (!/^[A-Za-z0-9-]+$/.test(publisherId)) throw new Error("CWS_PUBLISHER_ID is invalid");

  const { access_token: token } = await requestJson(fetchFn, "Google sign-in", TOKEN_URL, {
    method: "POST",
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: signAssertion(account, Math.floor(Date.now() / 1000)),
    }),
  });
  if (!token) throw new Error("Google sign-in returned no access token");

  const headers = { Authorization: `Bearer ${token}` };
  const item = `v2/publishers/${publisherId}/items/${extensionId}`;

  const upload = await requestJson(fetchFn, "Upload", `${API}/upload/${item}:upload`, {
    method: "POST",
    headers: { ...headers, "Content-Type": "application/zip" },
    body: zip,
  });

  let state = upload.uploadState;
  // The reference prose and its enum table disagree on this name; accept both.
  const pending = () => state === "IN_PROGRESS" || state === "UPLOAD_IN_PROGRESS";
  for (let poll = 0; pending() && poll < maxPolls; poll += 1) {
    await sleep(pollMs);
    const status = await requestJson(fetchFn, "Upload status", `${API}/${item}:fetchStatus`, {
      headers,
    });
    state = status.lastAsyncUploadState;
  }
  if (state !== "SUCCEEDED") throw new Error(`Upload did not succeed (state: ${state})`);
  log(`Uploaded${upload.crxVersion ? ` version ${upload.crxVersion}` : ""}.`);

  const published = await requestJson(fetchFn, "Publish", `${API}/${item}:publish`, {
    method: "POST",
    headers,
  });
  log(`Submitted to the Chrome Web Store (state: ${published.state ?? "unknown"}).`);
  return published;
}

async function main() {
  const [zipPath] = process.argv.slice(2);
  if (!zipPath) throw new Error("usage: publish-webstore.mjs <extension.zip>");
  const env = (name) => {
    const value = process.env[name]?.trim();
    if (!value) throw new Error(`${name} is not set`);
    return value;
  };
  let account;
  try {
    account = JSON.parse(env("CWS_SERVICE_ACCOUNT_JSON"));
  } catch {
    // Never echo the parse error: it can quote part of the key.
    throw new Error("CWS_SERVICE_ACCOUNT_JSON is missing or not valid JSON");
  }
  if (!account.client_email || !account.private_key) {
    throw new Error("CWS_SERVICE_ACCOUNT_JSON is not a service-account key");
  }
  await publishToWebStore({
    zip: await readFile(zipPath),
    account,
    publisherId: env("CWS_PUBLISHER_ID"),
    extensionId: env("CWS_EXTENSION_ID"),
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(`publish-webstore: ${error.message}`);
    process.exitCode = 1;
  });
}
