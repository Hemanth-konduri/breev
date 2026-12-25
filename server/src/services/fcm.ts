import crypto from "crypto";
import fs from "fs";
import path from "path";
import { sql } from "drizzle-orm";
import { db } from "../db";

interface ServiceAccount {
  project_id: string;
  client_email: string;
  private_key: string;
  token_uri?: string;
}

let tableReady: Promise<void> | undefined;
let cachedAccount: ServiceAccount | null | undefined;
let cachedAccessToken: { token: string; expiresAtMs: number } | null = null;

function ensurePushTable(): Promise<void> {
  tableReady ??= db
    .execute(sql`
      CREATE TABLE IF NOT EXISTS push_tokens (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        token TEXT NOT NULL UNIQUE,
        platform TEXT NOT NULL CHECK (platform IN ('android', 'ios', 'web')),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
      );
      CREATE INDEX IF NOT EXISTS push_tokens_user_idx ON push_tokens(user_id);
    `)
    .then(() => undefined)
    .catch((err) => {
      tableReady = undefined;
      throw err;
    });
  return tableReady;
}

function getServiceAccount(): ServiceAccount | null {
  if (cachedAccount !== undefined) return cachedAccount;
  try {
    const rawJson = process.env.FIREBASE_SERVICE_ACCOUNT_JSON?.trim();
    if (rawJson) {
      const parsed = JSON.parse(rawJson) as ServiceAccount;
      if (parsed.project_id && parsed.client_email && parsed.private_key) {
        cachedAccount = parsed;
        return cachedAccount;
      }
    }
    const rawPath = process.env.FIREBASE_SERVICE_ACCOUNT_PATH?.trim();
    if (rawPath) {
      const fullPath = path.resolve(process.cwd(), rawPath);
      const parsed = JSON.parse(fs.readFileSync(fullPath, "utf8")) as ServiceAccount;
      if (parsed.project_id && parsed.client_email && parsed.private_key) {
        cachedAccount = parsed;
        return cachedAccount;
      }
    }
  } catch {
    console.warn("FCM service account config could not be loaded.");
  }
  cachedAccount = null;
  return null;
}

function base64Url(input: string | Buffer): string {
  return Buffer.from(input)
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

async function getAccessToken(account: ServiceAccount): Promise<string | null> {
  if (cachedAccessToken && cachedAccessToken.expiresAtMs > Date.now() + 60_000) {
    return cachedAccessToken.token;
  }

  const tokenUri = account.token_uri || "https://oauth2.googleapis.com/token";
  const nowSec = Math.floor(Date.now() / 1000);
  const header = base64Url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claim = base64Url(
    JSON.stringify({
      iss: account.client_email,
      scope: "https://www.googleapis.com/auth/firebase.messaging",
      aud: tokenUri,
      iat: nowSec,
      exp: nowSec + 3600,
    })
  );
  const signingInput = `${header}.${claim}`;
  const signer = crypto.createSign("RSA-SHA256");
  signer.update(signingInput);
  signer.end();
  const signature = base64Url(signer.sign(account.private_key));
  const assertion = `${signingInput}.${signature}`;

  const res = await fetch(tokenUri, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion,
    }),
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) {
    console.warn("FCM OAuth token exchange failed", { status: res.status });
    return null;
  }
  const data = (await res.json()) as { access_token?: string; expires_in?: number };
  if (!data.access_token) return null;
  cachedAccessToken = {
    token: data.access_token,
    expiresAtMs: Date.now() + (data.expires_in ?? 3600) * 1000,
  };
  return cachedAccessToken.token;
}

export async function savePushToken(
  userId: string,
  token: string,
  platform: "android" | "ios" | "web"
): Promise<void> {
  await ensurePushTable();
  await db.execute(sql`
    INSERT INTO push_tokens (user_id, token, platform, updated_at)
    VALUES (${userId}, ${token}, ${platform}, now())
    ON CONFLICT (token) DO UPDATE
    SET user_id = EXCLUDED.user_id,
        platform = EXCLUDED.platform,
        updated_at = now()
  `);
}

export async function deletePushToken(userId: string, token: string): Promise<void> {
  await ensurePushTable();
  await db.execute(sql`
    DELETE FROM push_tokens
    WHERE user_id = ${userId} AND token = ${token}
  `);
}

export async function getPushTokensForUser(userId: string): Promise<string[]> {
  if (!getServiceAccount()) return [];
  try {
    await ensurePushTable();
    const result = await db.execute(sql`
      SELECT token FROM push_tokens
      WHERE user_id = ${userId}
      ORDER BY updated_at DESC
      LIMIT 10
    `);
    return result.rows
      .map((row) => (typeof row.token === "string" ? row.token : ""))
      .filter(Boolean);
  } catch {
    return [];
  }
}

export async function sendIncomingCallPush(params: {
  userId: string;
  callId: string;
  conversationId: string;
  callerName: string;
  mediaType: "audio" | "video";
  groupCall?: boolean;
}): Promise<boolean> {
  const account = getServiceAccount();
  if (!account) return false;

  const tokens = await getPushTokensForUser(params.userId);
  if (tokens.length === 0) return false;

  const accessToken = await getAccessToken(account);
  if (!accessToken) return false;

  const endpoint = `https://fcm.googleapis.com/v1/projects/${account.project_id}/messages:send`;
  const kindLabel = params.mediaType === "video" ? "video call" : "voice call";

  let sentAny = false;
  for (const token of tokens) {
    try {
      const res = await fetch(endpoint, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${accessToken}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          message: {
            token,
            notification: {
              title: params.callerName,
              body: `Incoming ${kindLabel} — tap to answer`,
            },
            data: {
              type: "incoming_call",
              callId: params.callId,
              conversationId: params.conversationId,
              callerName: params.callerName,
              mediaType: params.mediaType,
              groupCall: params.groupCall ? "true" : "false",
            },
            android: {
              priority: "HIGH",
              ttl: "45s",
              notification: {
                channel_id: "breev_calls",
                default_sound: true,
                default_vibrate_timings: true,
              },
            },
          },
        }),
        signal: AbortSignal.timeout(8000),
      });
      if (res.ok) {
        sentAny = true;
      } else if (res.status === 404 || res.status === 400) {
        await deletePushToken(params.userId, token).catch(() => undefined);
      }
    } catch {
      // Ignore individual token network errors
    }
  }
  return sentAny;
}

export async function sendNewMessagePush(params: {
  userId: string;
  senderName: string;
  conversationId: string;
  messageId: string;
}): Promise<boolean> {
  const account = getServiceAccount();
  if (!account) return false;
  const tokens = await getPushTokensForUser(params.userId);
  if (!tokens.length) return false;
  const accessToken = await getAccessToken(account);
  if (!accessToken) return false;
  const endpoint = `https://fcm.googleapis.com/v1/projects/${account.project_id}/messages:send`;
  let sentAny = false;
  for (const token of tokens) {
    try {
      const res = await fetch(endpoint, {
        method: "POST",
        headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          message: {
            token,
            notification: { title: params.senderName, body: "You have a new message" },
            data: {
              type: "new_message",
              conversationId: params.conversationId,
              messageId: params.messageId,
            },
            android: {
              priority: "HIGH",
              notification: { channel_id: "breev_messages", default_sound: true },
            },
          },
        }),
        signal: AbortSignal.timeout(8000),
      });
      if (res.ok) sentAny = true;
      else if (res.status === 404 || res.status === 400) {
        await deletePushToken(params.userId, token).catch(() => undefined);
      }
    } catch {
      // Ignore individual token failures.
    }
  }
  return sentAny;
}
