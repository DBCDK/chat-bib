import { log } from "dbc-node-logger";
import { NextRequest } from "next/server";
import { env } from "../utils/appsettings";
import {
  checkAssistent,
  SKOLETUBE_HANDOVER,
  SkoletubeImport,
} from "../utils/skoletube";

// Only log known error names. The full response may contain a token.
const TOKEN_ERRORS = ["invalid_grant", "invalid_client", "invalid_request"];

// The app allows a JSON length of 100,000. Each unit counted by string.length
// can take up to three bytes in the file.
const MAX_FILE_BYTES = 300_000;

// Stop at the size limit so large files do not fill up memory.
async function readFile(response: Response) {
  const reader = response.body!.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) return Buffer.concat(chunks);
    size += value.length;
    if (size > MAX_FILE_BYTES) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
}

// Exchange the code here so the browser never gets the secret or token.
async function fetchAssistent(
  code: string | null,
  state: string,
): Promise<SkoletubeImport> {
  const failed = { error: "import_failed" } as const;
  const clientId = process.env.SKOLETUBE_CLIENT_ID;
  const clientSecret = process.env.SKOLETUBE_CLIENT_SECRET;
  const redirectUri = process.env.SKOLETUBE_REDIRECT_URI;
  if (!clientId || !clientSecret || !redirectUri) {
    log.error("SkoleTube OAuth configuration is missing");
    return failed;
  }
  if (!code) return failed;

  try {
    const signal = AbortSignal.timeout(30000);
    const tokenResponse = await fetch(
      "https://www.skoletube.dk/sk-apps/oauth/token",
      {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "authorization_code",
          code,
          client_id: clientId,
          client_secret: clientSecret,
          redirect_uri: redirectUri,
        }),
        redirect: "error",
        signal,
      },
    );
    const token = await tokenResponse.json().catch(() => ({}));

    // The "state" field names the file. The token must grant access to it.
    if (
      !tokenResponse.ok ||
      typeof token.access_token !== "string" ||
      !token.access_token.trim() ||
      typeof token.scope !== "string" ||
      !token.scope.split(" ").includes(`media:${state}`)
    ) {
      const reason = TOKEN_ERRORS.includes(token.error) ? token.error : "";
      log.warn(
        `SkoleTube gave no token for the media: ${tokenResponse.status} ${reason}`,
      );
      return failed;
    }

    // Keep the download address fixed so only SkoleTube gets the token.
    const download = await fetch(
      "https://www.skoletube.dk/oauth/lasync/download?" +
        new URLSearchParams({ vkey: state }),
      {
        headers: { Authorization: `Bearer ${token.access_token}` },
        redirect: "error",
        signal,
      },
    );
    if (!download.ok) {
      log.warn(`SkoleTube refused the download: ${download.status}`);
      return failed;
    }
    const file = await readFile(download);
    if (file === null) return { error: "too_long" };
    try {
      // Reject invalid text so the decoder cannot silently change the prompt.
      const text = new TextDecoder("utf-8", { fatal: true }).decode(file);
      return checkAssistent(JSON.parse(text));
    } catch {
      return { error: "unsupported" };
    }
  } catch (error: any) {
    log.error(
      `SkoleTube import failed: ${error?.name} ${error?.cause?.code ?? ""}`,
    );
    return failed;
  }
}

// Pass the result to the app through sessionStorage. Replace this page so
// the Back button does not reuse the code.
export async function GET(req: NextRequest) {
  if (!env.ENABLE_SKOLETUBE_SHARING) return new Response(null, { status: 404 });

  const { searchParams } = req.nextUrl;
  const state = searchParams.get("state");
  // SkoleTube omits "state" when the student opens the app without a file.
  if (!state) {
    return new Response(null, { status: 303, headers: { Location: "/" } });
  }
  const result = await fetchAssistent(searchParams.get("code"), state);
  // Escape "<" so text in the file cannot close the script tag.
  const json = JSON.stringify(JSON.stringify(result)).replace(/</g, "\\u003c");
  return new Response(
    `<!doctype html><title>SkoleGPT</title><script>try{sessionStorage.setItem("${SKOLETUBE_HANDOVER}",${json})}finally{location.replace("/")}</script>`,
    {
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
        // Keep the code out of the next request's Referer header.
        "Referrer-Policy": "no-referrer",
      },
    },
  );
}
