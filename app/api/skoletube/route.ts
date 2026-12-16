import { createHmac, randomBytes } from "node:crypto";
import { log } from "dbc-node-logger";
import { NextResponse } from "next/server";
import { env } from "../../utils/appsettings";
import { checkAssistent } from "../../utils/skoletube";

function fail(error: string, status: number) {
  return NextResponse.json({ error }, { status });
}

// Upload the JSON file and return the link the teacher uses to publish it.
export async function POST(req: Request) {
  if (!env.ENABLE_SKOLETUBE_SHARING) return fail("sharing_failed", 404);

  // All users share one upload limit. Block requests the browser marks as
  // coming from another site. Scripts can still call this route directly.
  const site = req.headers.get("sec-fetch-site");
  if (site !== null && site !== "same-origin") {
    return fail("sharing_failed", 403);
  }

  const checked = checkAssistent(await req.json().catch(() => null));
  if ("error" in checked) return fail(checked.error, 400);
  const { assistent } = checked;

  const partner = process.env.SKOLETUBE_PARTNER_ID;
  const secret = process.env.SKOLETUBE_SECRET;
  if (!partner || !secret) {
    log.error("SkoleTube publisher configuration is missing");
    return fail("sharing_failed", 503);
  }

  try {
    // SkoleTube expects us to sign the encoded payload.
    const now = Math.floor(Date.now() / 1000);
    const payload = Buffer.from(
      JSON.stringify({
        p: partner,
        iat: now,
        exp: now + 300,
        jti: randomBytes(16).toString("hex"),
      }),
    ).toString("base64url");
    const signature = createHmac("sha256", secret)
      .update(payload)
      .digest("base64url");

    const form = new FormData();
    form.append(
      "file",
      new Blob([JSON.stringify(assistent)], { type: "application/json" }),
      `${assistent.name}.json`,
    );
    form.append("title", assistent.name);

    const response = await fetch("https://www.skoletube.dk/api/publisher", {
      method: "POST",
      headers: { Authorization: `Bearer ${payload}.${signature}` },
      body: form,
      redirect: "error",
      signal: AbortSignal.timeout(30000),
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok || data.error) {
      log.error(`SkoleTube refused the upload: ${response.status}`);
      return fail("sharing_failed", 502);
    }

    // Only send the teacher to SkoleTube's publish page.
    const url = new URL(data.return);
    if (
      url.origin !== "https://www.skoletube.dk" ||
      !["/media/publish", "/media/publish/"].includes(url.pathname)
    ) {
      log.error("SkoleTube answered with an unknown link");
      return fail("sharing_failed", 502);
    }
    return NextResponse.json({ url: url.href });
  } catch (error: any) {
    log.error(
      `SkoleTube upload failed: ${error?.name} ${error?.cause?.code ?? ""}`,
    );
    return fail("sharing_failed", 502);
  }
}
