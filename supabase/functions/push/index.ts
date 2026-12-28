// Nudges one phone through Firebase Cloud Messaging. The database calls this with a
// one-time ticket when a chore is logged; the nudge itself carries no chore details.

interface Account { project_id: string; client_email: string; private_key: string }

const b64 = (data: string | Uint8Array) =>
  btoa(typeof data === "string" ? data : String.fromCharCode(...data)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");

let access = { token: "", until: 0 };
/** Trades the service account's key for a Google access token, good for an hour. */
async function googleToken(account: Account) {
  if (Date.now() < access.until) return access.token;
  const now = Math.floor(Date.now() / 1000);
  const unsigned = b64(JSON.stringify({ alg: "RS256", typ: "JWT" })) + "." + b64(JSON.stringify({
    iss: account.client_email, scope: "https://www.googleapis.com/auth/firebase.messaging",
    aud: "https://oauth2.googleapis.com/token", iat: now, exp: now + 3600,
  }));
  const der = Uint8Array.from(atob(account.private_key.replace(/-----[^-]+-----|\s/g, "")), (c) => c.charCodeAt(0));
  const key = await crypto.subtle.importKey("pkcs8", der, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
  const signature = new Uint8Array(await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(unsigned)));
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: `${unsigned}.${b64(signature)}` }),
  });
  if (!res.ok) throw new Error(`Google sign-in failed: ${res.status} ${await res.text()}`);
  const { access_token, expires_in } = await res.json();
  access = { token: access_token, until: Date.now() + (expires_in - 120) * 1000 };
  return access.token;
}

async function rpc(name: string, body: unknown) {
  const res = await fetch(`${Deno.env.get("SUPABASE_URL")}/rest/v1/rpc/${name}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", apikey: Deno.env.get("APP_KEY") ?? "" },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`${name}: ${res.status} ${await res.text()}`);
  const text = await res.text();
  return text ? JSON.parse(text) : null;
}

async function handler(req: Request): Promise<Response> {
  try {
    const { ticket } = await req.json();
    const token = await rpc("take_push", { p_ticket: ticket });
    if (!token) return new Response("No such ticket", { status: 404 });

    const account: Account = JSON.parse(atob(Deno.env.get("FCM_SERVICE_ACCOUNT_B64") ?? ""));
    const res = await fetch(`https://fcm.googleapis.com/v1/projects/${account.project_id}/messages:send`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${await googleToken(account)}` },
      // High priority wakes a sleeping phone. The phone always answers with a visible alert, as Google asks.
      body: JSON.stringify({ message: { token, data: { check: "1" }, android: { priority: "HIGH", ttl: "86400s" } } }),
    });
    if (res.ok) return new Response("Sent");
    const problem = await res.text();
    if (problem.includes("UNREGISTERED")) await rpc("forget_push_token", { p_push: token });
    throw new Error(`Push refused: ${res.status} ${problem}`);
  } catch (e) {
    console.error(e);
    return new Response("Not sent", { status: 502 });
  }
}

Deno.serve(handler);
