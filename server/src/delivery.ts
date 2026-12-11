/**
 * Notification transport (docs/BACKEND.md §4.4): the engine hands every delivery record here.
 *
 * - `inApp`: nothing to send (the engine already put it in the inbox and on `/me/stream`).
 * - `webhook`: POST of the engine-signed body (`X-Chlorofil-Signature`) to the channel's HTTPS URL.
 *   Private, loopback and link-local targets are refused unless SEASON_WEBHOOK_ALLOW_PRIVATE=true.
 * - `webPush`: through `web-push` with SEASON_VAPID_PUBLIC_KEY / _PRIVATE_KEY / _SUBJECT; a
 *   subscription the push service reports gone (404 / 410) is dropped.
 * - `email`: through SMTP (SEASON_SMTP_URL, from SEASON_SMTP_FROM).
 *
 * Sends are fire-and-forget: a failure is logged, never retried, and never fails the write.
 */
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { channelById, dropPushSubscription, pushSubscriptionOf, setTransport } from "./engine.mjs";

const TIMEOUT_MS = 10_000;
const ALLOW_PRIVATE = process.env.SEASON_WEBHOOK_ALLOW_PRIVATE === "true";

type Record_ = Record<string, any>;

export function installTransport(): void {
  setTransport((record: Record_) => {
    const send =
      record.kind === "webhook"
        ? webhook(record)
        : record.kind === "webPush"
          ? webPush(record)
          : record.kind === "email"
            ? email(record)
            : undefined;
    send?.catch((error: unknown) =>
      console.error(`delivery ${record.kind} ${record.channelId ?? record.endpoint ?? ""} failed:`, String(error)),
    );
  });
}

/* ------------------------------------------------------------------ webhook */

/** Whether `address` is loopback, private, link-local, CGNAT or unspecified (IPv4 or IPv6). */
export function isPrivateAddress(address: string): boolean {
  if (isIP(address) === 4) {
    const [a, b] = address.split(".").map(Number) as [number, number];
    return (
      a === 0 || a === 10 || a === 127 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168)
    );
  }
  const v6 = address.toLowerCase();
  if (v6.startsWith("::ffff:")) return isPrivateAddress(v6.slice(7));
  return v6 === "::" || v6 === "::1" || v6.startsWith("fc") || v6.startsWith("fd") || v6.startsWith("fe80");
}

async function webhook(record: Record_): Promise<void> {
  const url = new URL(record.url);
  if (url.protocol !== "https:") throw new Error("webhook URL must be https");
  if (!ALLOW_PRIVATE) {
    const host = url.hostname.replace(/^\[|\]$/g, "");
    const addresses = isIP(host) ? [host] : (await lookup(host, { all: true })).map((a) => a.address);
    if (addresses.some(isPrivateAddress)) throw new Error(`webhook target ${url.hostname} is a private address`);
  }
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...record.headers },
    body: record.body,
    redirect: "error",
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(`webhook answered ${res.status}`);
}

/* ------------------------------------------------------------------ Web Push */

let webPushLib: Promise<typeof import("web-push")> | undefined;

async function webPush(record: Record_): Promise<void> {
  const sub = pushSubscriptionOf(record.user, record.endpoint);
  if (!sub) return;
  webPushLib ??= import("web-push").then((m) => {
    const lib = (m as { default?: typeof import("web-push") }).default ?? m;
    lib.setVapidDetails(
      process.env.SEASON_VAPID_SUBJECT ?? "mailto:season@localhost",
      process.env.SEASON_VAPID_PUBLIC_KEY!,
      process.env.SEASON_VAPID_PRIVATE_KEY!,
    );
    return lib;
  });
  const lib = await webPushLib;
  try {
    await lib.sendNotification(
      { endpoint: sub.endpoint, keys: sub.keys },
      JSON.stringify(record.payload ?? { title: record.notificationKind, body: record.text }),
      { TTL: 86400, timeout: TIMEOUT_MS },
    );
  } catch (error) {
    const status = (error as { statusCode?: number }).statusCode;
    if (status === 404 || status === 410) dropPushSubscription(record.user, record.endpoint);
    throw error;
  }
}

/* ------------------------------------------------------------------ email */

let mailer: Promise<import("nodemailer").Transporter> | undefined;

async function email(record: Record_): Promise<void> {
  const channel = channelById(record.channelId);
  const to = channel?.config?.address;
  if (!to || !process.env.SEASON_SMTP_URL) return;
  mailer ??= import("nodemailer").then((m) => (m.default ?? m).createTransport(process.env.SEASON_SMTP_URL!));
  const subject = record.digest ? `Season: ${record.digest} digest` : `Season: ${record.notificationKind}`;
  await (await mailer).sendMail({
    from: process.env.SEASON_SMTP_FROM ?? "Season <season@localhost>",
    to,
    subject,
    text: record.text,
  });
}
