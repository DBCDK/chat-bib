import { log } from "dbc-node-logger";
import { NextRequest } from "next/server";
import { env } from "../utils/appsettings";
import {
  checkAssistent,
  SKOLETUBE_HANDOVER,
  SkoletubeImport,
} from "../utils/skoletube";

// The reasons SkoleTube gives when it refuses a code. Only these are logged.
const TOKEN_ERRORS = ["invalid_grant", "invalid_client", "invalid_request"];

// The largest file "Del på SkoleTube" can make: 100,000 characters of at most
// 3 bytes each.
const MAX_FILE_BYTES = 300_000;

// Reads the file from SkoleTube. Gives null when it is larger than any
// assistant can be, so a huge file is never held in memory.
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

// Fetches the assistant that a pupil opened on SkoleTube. The code works once
// and state names the media. The secret and the token stay on the server.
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

    // State only names the media. The scope of the token is what gives
    // access to it.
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

    // The address is fixed so the token is only ever sent to SkoleTube.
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
      // A file in another text encoding is refused, so no letter is changed.
      const text = new TextDecoder("utf-8", { fatal: true }).decode(file);
      return checkAssistent(JSON.parse(text));
    } catch {
      // The file is not JSON, or not in the right text encoding.
      return { error: "unsupported" };
    }
  } catch (error: any) {
    // The cause code tells a network problem from a bad answer.
    log.error(
      `SkoleTube import failed: ${error?.name} ${error?.cause?.code ?? ""}`,
    );
    return failed;
  }
}

// SkoleTube sends the pupil's browser here. The answer is a tiny page that
// hands the assistant to the app and then leaves this address at once, so the
// code is never in a page of the app or in a history entry.
export async function GET(req: NextRequest) {
  if (!env.ENABLE_SKOLETUBE_SHARING) return new Response(null, { status: 404 });

  const { searchParams } = req.nextUrl;
  const state = searchParams.get("state");
  // SkoleTube leaves out state when the app was opened without a media item.
  // Then there is nothing to fetch.
  if (!state) {
    return new Response(null, { status: 303, headers: { Location: "/" } });
  }
  const result = await fetchAssistent(searchParams.get("code"), state);
  // "<" is written as an escape so text in the assistant cannot end the
  // script.
  const json = JSON.stringify(JSON.stringify(result)).replace(/</g, "\\u003c");
  return new Response(
    `<!doctype html><title>SkoleGPT</title><script>try{sessionStorage.setItem("${SKOLETUBE_HANDOVER}",${json})}finally{location.replace("/")}</script>`,
    {
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
        // The app must not see this address, with the code in it, as the
        // page the pupil came from.
        "Referrer-Policy": "no-referrer",
      },
    },
  );
}
