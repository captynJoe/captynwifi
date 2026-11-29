import "dotenv/config";
import crypto from "node:crypto";

function readPositiveInt(name: string, fallback: number): number {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? Math.round(value) : fallback;
}

function readNonNegativeInt(name: string, fallback: number): number {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value >= 0 ? Math.round(value) : fallback;
}

function readPositiveNumber(name: string, fallback: number): number {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

function readPositiveMs(name: string, fallback: number): number {
  const value = readPositiveInt(name, fallback);
  return Math.max(1000, value);
}

function readBoolean(name: string, fallback = false): boolean {
  const value = process.env[name];
  if (value === undefined) return fallback;
  return ["1", "true", "yes", "on"].includes(value.trim().toLowerCase());
}

export type WanLine = { iface: string; table: string | null; label: string };
export function readWanLines(raw: string): WanLine[] {
  const lines = raw.split(",").map((part) => part.trim()).filter(Boolean).map((part) => {
    const [iface, table, label] = part.split("|").map((value) => (value ?? "").trim());
    return { iface, table: table || null, label: label || iface };
  }).filter((line) => /^[A-Za-z0-9_.-]+$/.test(line.iface));
  return lines.length ? lines : [{ iface: "ether1", table: null, label: "ISP1" }];
}

function readSweepMode(name: string): "off" | "dry-run" | "on" {
  const value = (process.env[name] ?? "").trim().toLowerCase();
  return value === "on" || value === "dry-run" ? value : "off";
}

const runtimeEnv = (process.env.NODE_ENV ?? "").trim().toLowerCase();
const allowInsecureDevSecrets = runtimeEnv === "development" || runtimeEnv === "test";
const KNOWN_UNSAFE_SECRET_MARKERS = ["change-me", "change-", "dev-captyn-wifi", "dev-"];

function isUnsafeSecretValue(value: string): boolean {
  const trimmed = value.trim();
  const lowered = trimmed.toLowerCase();
  return trimmed.length < 24 || KNOWN_UNSAFE_SECRET_MARKERS.some((marker) => lowered.includes(marker));
}

function readRequiredSecret(name: string, devFallback: string): string {
  const configured = process.env[name]?.trim() ?? "";
  if (configured && !isUnsafeSecretValue(configured)) return configured;
  if (allowInsecureDevSecrets) return configured || devFallback;
  throw new Error(`${name} must be set to a non-placeholder value of at least 24 characters.`);
}

function stripTrailingSlash(value: string): string {
  return value.replace(/\/+$/, "");
}

function readMpesaValue(name: string): string {
  return process.env[`CAPTYN_WIFI_${name}`]?.trim() || process.env[name]?.trim() || "";
}

function readSessionSecret(): string {
  const configured = process.env.CAPTYN_WIFI_ADMIN_SESSION_SECRET?.trim() ?? "";
  if (configured && !isUnsafeSecretValue(configured)) return configured;

  if (allowInsecureDevSecrets) {
    return crypto.createHash("sha256").update(configured || "dev-captyn-wifi-admin-session-secret").digest("hex");
  }

  throw new Error("CAPTYN_WIFI_ADMIN_SESSION_SECRET must be set to a non-placeholder value of at least 24 characters.");
}

export const config = {
  port: readPositiveInt("PORT", 4120),
  corsOrigin: process.env.CORS_ORIGIN ?? "https://housing.captyn.shop",
  integrationToken: readRequiredSecret("CAPTYN_WIFI_INTEGRATION_TOKEN", "dev-captyn-wifi-token"),
  adminDatabaseUrl: process.env.CAPTYN_ADMIN_DATABASE_URL ?? "",
  adminRootEmails: process.env.ADMIN_ROOT_EMAILS ?? process.env.ROOT_ADMIN_EMAILS ?? process.env.ADMIN_EMAIL ?? "",
  adminSessionSecret: readSessionSecret(),
  adminSessionMaxAgeSeconds: readPositiveInt("CAPTYN_WIFI_ADMIN_SESSION_MAX_AGE_SECONDS", 60 * 60 * 12),
  adminTrustedDeviceMaxAgeSeconds: readPositiveInt("CAPTYN_WIFI_ADMIN_TRUSTED_DEVICE_MAX_AGE_SECONDS", 60 * 60 * 24 * 30),
  adminPasswordOnlyLogin: allowInsecureDevSecrets && readBoolean("CAPTYN_WIFI_ADMIN_PASSWORD_ONLY_LOGIN"),
  totpEncryptionKey: process.env.TOTP_ENCRYPTION_KEY ?? "",
  defaultRadiusRealm: process.env.DEFAULT_RADIUS_REALM ?? "captyn-wifi",
  defaultAcctInterimSeconds: readPositiveInt("DEFAULT_ACCT_INTERIM_INTERVAL_SECONDS", 120),
  defaultIdleTimeoutSeconds: readNonNegativeInt("CAPTYN_WIFI_IDLE_TIMEOUT_SECONDS", 60 * 60 * 6),
  radiusSql: {
    enabled: readBoolean("CAPTYN_WIFI_RADIUS_SQL_ENABLED", true),
    pollIntervalMs: readPositiveMs("CAPTYN_WIFI_RADIUS_SQL_POLL_INTERVAL_MS", 5000),
    batchSize: readPositiveInt("CAPTYN_WIFI_RADIUS_SQL_BATCH_SIZE", 25)
  },
  outageCredit: {
    enabled: readBoolean("CAPTYN_WIFI_OUTAGE_CREDIT_ENABLED", true),
    serviceName: process.env.CAPTYN_WIFI_OUTAGE_CREDIT_SERVICE?.trim() || "captyn-wifi-radius-worker",
    graceSeconds: readPositiveInt("CAPTYN_WIFI_OUTAGE_CREDIT_GRACE_SECONDS", 180),
    accountingGraceSeconds: readPositiveInt("CAPTYN_WIFI_OUTAGE_CREDIT_ACCOUNTING_GRACE_SECONDS", 300),
    // How long a customer frozen by an outage has to reconnect and keep
    // their remaining time; after that it's forfeited.
    reconnectWindowSeconds: readPositiveInt("CAPTYN_WIFI_OUTAGE_CREDIT_MAX_SECONDS", 60 * 60 * 24),
    batchSize: readPositiveInt("CAPTYN_WIFI_OUTAGE_CREDIT_BATCH_SIZE", 500)
  },
  routeros: {
    enabled: readBoolean("CAPTYN_WIFI_ROUTEROS_ENABLED"),
    host: process.env.CAPTYN_WIFI_ROUTEROS_HOST?.trim() || "",
    port: readPositiveInt("CAPTYN_WIFI_ROUTEROS_PORT", 8728),
    username: process.env.CAPTYN_WIFI_ROUTEROS_USERNAME?.trim() || "",
    password: process.env.CAPTYN_WIFI_ROUTEROS_PASSWORD ?? "",
    timeoutMs: readPositiveMs("CAPTYN_WIFI_ROUTEROS_TIMEOUT_MS", 5000),
    // Sign paid devices into the hotspot from the server (no router login
    // page). Off until the owner turns it on.
    serverSignIn: readBoolean("CAPTYN_WIFI_SERVER_SIGN_IN"),
    // Clears router mac-cookies that would sign a device into a package it no
    // longer belongs to (expired, signed out, or now on another package).
    // "off" | "dry-run" (log only) | "on".
    cookieSweep: readSweepMode("CAPTYN_WIFI_COOKIE_SWEEP"),
    // Logs off router sessions whose package has ended, in case the one-off
    // logoff at expiry failed. "off" | "dry-run" (log only) | "on".
    sessionSweep: readSweepMode("CAPTYN_WIFI_SESSION_SWEEP"),
    // Signs a paid device that dropped off back in when its recorded identity
    // still matches. "off" | "dry-run" (log only) | "on".
    autoReconnect: readSweepMode("CAPTYN_WIFI_AUTO_RECONNECT"),
    // Client Intelligence device collector (router + Omada snapshots).
    deviceCollector: readBoolean("CAPTYN_WIFI_DEVICE_COLLECTOR"),
    // Evening ISP speed probe (see ispProbe.ts).
    ispProbe: readBoolean("CAPTYN_WIFI_ISP_PROBE"),
    // Fair share: after each probe, set the router's shared fair queue
    // (queue tree "captyn-fair-down") to 90% of the measured line speed.
    // Off until that queue exists on the router (docs/fair-share.rsc).
    fairShare: readBoolean("CAPTYN_WIFI_FAIR_SHARE"),
    // Internet lines, "port|routing table|label" separated by commas, e.g.
    // "ether1|to-isp1|Mymanga,ether3|to-isp2|Safaricom" (docs/dual-wan.rsc).
    // No table = the router's main route (one line, today's setup).
    wanLines: readWanLines(process.env.CAPTYN_WIFI_WAN_LINES ?? "ether1||Mymanga")
  },
  // captyn.shop, asked for a resident seller's standing before a "Sell on
  // CAPTYN, get free WiFi" reward. The secret also signs the Start selling link.
  shop: {
    apiUrl: (process.env.CAPTYN_SHOP_API_URL ?? "https://captyn.shop").replace(/\/+$/, ""),
    wifiSecret: (process.env.CAPTYN_SHOP_WIFI_SECRET ?? "").trim()
  },
  // CAPTYN Housing, asked whether a tenant's house is in good standing before
  // a tenants-only promo. Same shared token as Housing -> WiFi.
  housing: {
    apiUrl: (process.env.CAPTYN_WIFI_HOUSING_API_URL ?? "").replace(/\/+$/, ""),
    promoBuildingId: process.env.CAPTYN_WIFI_HOUSING_PROMO_BUILDING_ID ?? "CAPTYN-BLDG-00002",
    promoBuildingName: process.env.CAPTYN_WIFI_HOUSING_PROMO_BUILDING_NAME ?? "Village Inn"
  },
  // Customer SMS (sign-in codes), via TalkSasa -- the same provider account
  // CAPTYN Housing uses, but WiFi's own sender.
  sms: {
    talksasaApiToken: process.env.CAPTYN_WIFI_TALKSASA_API_TOKEN ?? "",
    senderId: process.env.CAPTYN_WIFI_SMS_SENDER_ID ?? "",
    talksasaBaseUrl: (process.env.CAPTYN_WIFI_TALKSASA_BASE_URL ?? "https://bulksms.talksasa.com/api/v3").replace(/\/+$/, "")
  },
  // Omada Open API, read-only, for the device collector. Reached through the
  // router's NAT to the controller on the owner's PC.
  omada: {
    url: process.env.CAPTYN_WIFI_OMADA_URL?.trim() || "https://10.8.0.50:18043",
    omadacId: process.env.CAPTYN_WIFI_OMADA_OMADAC_ID?.trim() || "",
    siteId: process.env.CAPTYN_WIFI_OMADA_SITE_ID?.trim() || "",
    clientId: process.env.CAPTYN_WIFI_OMADA_CLIENT_ID?.trim() || "",
    clientSecret: process.env.CAPTYN_WIFI_OMADA_CLIENT_SECRET ?? ""
  },
  governor: {
    enabled: readBoolean("CAPTYN_WIFI_GOVERNOR_ENABLED"),
    dryRun: readBoolean("CAPTYN_WIFI_GOVERNOR_DRY_RUN", true),
    applyRadiusSql: readBoolean("CAPTYN_WIFI_GOVERNOR_APPLY_RADIUS_SQL"),
    kickOnChange: readBoolean("CAPTYN_WIFI_GOVERNOR_KICK_ON_CHANGE"),
    pollIntervalMs: readPositiveMs("CAPTYN_WIFI_GOVERNOR_POLL_INTERVAL_MS", 15000),
    activeWindowSeconds: readPositiveInt("CAPTYN_WIFI_GOVERNOR_ACTIVE_WINDOW_SECONDS", 180),
    wanDownloadMbps: readPositiveNumber("CAPTYN_WIFI_GOVERNOR_WAN_DOWNLOAD_MBPS", 140),
    wanUploadMbps: readPositiveNumber("CAPTYN_WIFI_GOVERNOR_WAN_UPLOAD_MBPS", 40),
    enterYellowMs: readPositiveMs("CAPTYN_WIFI_GOVERNOR_ENTER_YELLOW_MS", 60000),
    enterRedMs: readPositiveMs("CAPTYN_WIFI_GOVERNOR_ENTER_RED_MS", 60000),
    enterCriticalMs: readPositiveMs("CAPTYN_WIFI_GOVERNOR_ENTER_CRITICAL_MS", 30000),
    recoverMs: readPositiveMs("CAPTYN_WIFI_GOVERNOR_RECOVER_MS", 180000)
  },
  dynamicPlan: {
    enabled: readBoolean("CAPTYN_WIFI_DYNAMIC_PLAN_ENABLED"),
    dryRun: readBoolean("CAPTYN_WIFI_DYNAMIC_PLAN_DRY_RUN", true),
    rotationMs: readPositiveMs("CAPTYN_WIFI_DYNAMIC_PLAN_ROTATION_MS", 60 * 60 * 1000)
  },
  mpesa: {
    enabled: readBoolean("CAPTYN_WIFI_MPESA_STK_ENABLED", readBoolean("MPESA_STK_ENABLED")),
    environment: readMpesaValue("MPESA_ENVIRONMENT").toLowerCase() === "sandbox" ? "sandbox" : "production",
    baseUrl: stripTrailingSlash(
      readMpesaValue("MPESA_BASE_URL") ||
        (readMpesaValue("MPESA_ENVIRONMENT").toLowerCase() === "sandbox"
          ? "https://sandbox.safaricom.co.ke"
          : "https://api.safaricom.co.ke")
    ),
    consumerKey: readMpesaValue("MPESA_CONSUMER_KEY"),
    consumerSecret: readMpesaValue("MPESA_CONSUMER_SECRET"),
    shortCode:
      readMpesaValue("MPESA_BUSINESS_SHORT_CODE") ||
      readMpesaValue("MPESA_BUSINESS_SHORTCODE") ||
      readMpesaValue("MPESA_SHORT_CODE") ||
      readMpesaValue("MPESA_SHORTCODE"),
    partyB: readMpesaValue("MPESA_PARTY_B") || readMpesaValue("MPESA_STORE_NUMBER"),
    passkey: readMpesaValue("MPESA_PASSKEY") || readMpesaValue("MPESA_STK_PASSKEY"),
    callbackUrl: readMpesaValue("MPESA_CALLBACK_URL") || "https://captyn.shop/wifi/api/public/payments/mpesa/callback",
    transactionType: readMpesaValue("MPESA_STK_TRANSACTION_TYPE") || readMpesaValue("MPESA_TRANSACTION_TYPE") || "CustomerBuyGoodsOnline",
    // How long a payment intent can sit in pending_confirmation with no M-PESA
    // callback before the worker gives up on it and marks it failed. Matches
    // the "stale" cutoff already used for the admin network-status metric, so
    // that count naturally drains instead of just flagging forever.
    pendingTimeoutSeconds: readPositiveInt("CAPTYN_WIFI_MPESA_PENDING_TIMEOUT_SECONDS", 15 * 60)
  }
};
