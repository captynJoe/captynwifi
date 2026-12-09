window.addEventListener("error", (event) => {
  const authError = document.getElementById("auth-error");
  if (authError) {
    authError.textContent = "WiFi admin failed to load. Refresh the page and try again.";
    authError.classList.remove("hidden");
  }
  console.error("CAPTYN WiFi admin runtime error", event.error || event.message);
});

const SESSION_KEY = "captyn_wifi_admin_session";
const TRUSTED_DEVICE_KEY = "captyn_wifi_admin_trusted_device";
const PORTAL_URL = `${window.location.origin}/wifi/`;

function readStoredValue(key, storage) {
  try { return storage.getItem(key) || ""; } catch (_error) { return ""; }
}
function storeValue(key, value, storage) {
  try { storage.setItem(key, value); } catch (_error) {}
}
function removeStoredValue(key, storage) {
  try { storage.removeItem(key); } catch (_error) {}
}

const state = {
  sessionToken: readStoredValue(SESSION_KEY, window.localStorage),
  trustedDeviceToken: readStoredValue(TRUSTED_DEVICE_KEY, window.localStorage),
  sessionUser: null,
  activePage: "overview",
  capacityHours: 24,
  editingPlanId: "",
  selectedEntitlementId: "",
  accessDetail: null,
  accessActionMessage: "",
  cache: {}
};

const authPanel = document.getElementById("auth-panel");
const dashboard = document.getElementById("dashboard");
const bootLoading = document.getElementById("boot-loading");
function finishBoot() { bootLoading?.classList.add("hidden"); }
const loginForm = document.getElementById("login-form");
const emailInput = document.getElementById("admin-email");
const passwordInput = document.getElementById("admin-password");
const twoFactorInput = document.getElementById("admin-two-factor");
const trustedDeviceInput = document.getElementById("trusted-device");
const loginSubmit = document.getElementById("login-submit");
const authError = document.getElementById("auth-error");
const healthPill = document.getElementById("health-pill");
const refreshBtn = document.getElementById("refresh-btn");
const logoutBtn = document.getElementById("logout-btn");
const adminUserPill = document.getElementById("admin-user-pill");
const copyPortalBtn = document.getElementById("copy-portal-btn");
const themeToggleBtn = document.getElementById("theme-toggle-btn");

function syncThemeToggleLabel() {
  if (themeToggleBtn && window.captynTheme) {
    themeToggleBtn.textContent = window.captynTheme.current() === "dark" ? "Light" : "Dark";
  }
}
syncThemeToggleLabel();
themeToggleBtn?.addEventListener("click", () => {
  window.captynTheme.toggle();
  syncThemeToggleLabel();
});

const siteForm = document.getElementById("site-form");
const siteNameInput = document.getElementById("site-name");
const siteExternalIdInput = document.getElementById("site-external-id");
const siteStatus = document.getElementById("site-status");
const siteSubmit = document.getElementById("site-submit");

const planForm = document.getElementById("plan-form");
const planIdInput = document.getElementById("plan-id");
const planSiteSelect = document.getElementById("plan-site");
const planNameInput = document.getElementById("plan-name");
const planDurationValueInput = document.getElementById("plan-duration-value");
const planDurationUnitSelect = document.getElementById("plan-duration-unit");
const planPriceInput = document.getElementById("plan-price");
const planCategorySelect = document.getElementById("plan-category");
const planDownloadInput = document.getElementById("plan-download");
const planUploadInput = document.getElementById("plan-upload");
const planDevicesInput = document.getElementById("plan-devices");
const planMaxDevicesSelect = document.getElementById("plan-max-devices");
const planEnabledInput = document.getElementById("plan-enabled");
const planPppoeInput = document.getElementById("plan-pppoe");
const planFeaturedInput = document.getElementById("plan-featured");
const planManualPricingInput = document.getElementById("plan-manual-pricing");
const planImageInput = document.getElementById("plan-image");
const planSubmit = document.getElementById("plan-submit");
const planCancel = document.getElementById("plan-cancel");
const planStatus = document.getElementById("plan-status");

const basePath = window.location.pathname.startsWith("/wifi-admin") ? "/wifi-admin" : "";
const adminApi = (path) => `${basePath}/api/admin${path}`;
const authApi = (path) => `${basePath}/api/admin-auth${path}`;
const servicePath = (path) => `${basePath}${path}`;

const endpoints = {
  sites: adminApi("/sites"),
  plans: adminApi("/plans"),
  speedColors: adminApi("/speed-colors"),
  payments: adminApi("/payment-intents"),
  entitlements: adminApi("/entitlements"),
  pppoeAccounts: adminApi("/pppoe-accounts"),
  projections: adminApi("/radius-projections"),
  accounting: adminApi("/accounting-sessions"),
  networkStatus: adminApi("/network-status"),
  capacityStatus: adminApi("/capacity-status"),
  governorStatus: adminApi("/governor-status"),
  dynamicPlanStatus: adminApi("/dynamic-plan-status"),
  outageCredits: adminApi("/outage-credits"),
  promo: adminApi("/promo"),
  loyalty: adminApi("/loyalty"),
  sellerRewards: adminApi("/seller-rewards"),
  promoHistory: adminApi("/promo/history")
};

const pppoeCashForm = document.getElementById("pppoe-cash-form");
const pppoeCashPhone = document.getElementById("pppoe-cash-phone");
const pppoeCashSite = document.getElementById("pppoe-cash-site");
const pppoeCashSiteField = document.getElementById("pppoe-cash-site-field");
const pppoeCashPlan = document.getElementById("pppoe-cash-plan");
const pppoeCashSubmit = document.getElementById("pppoe-cash-submit");
const pppoeCashStatus = document.getElementById("pppoe-cash-status");
const pppoeCashResult = document.getElementById("pppoe-cash-result");
let pppoeCashSubmitting = false;

const voucherForm = document.getElementById("voucher-form");
const voucherPhoneInput = document.getElementById("voucher-phone");
const voucherPlanSelect = document.getElementById("voucher-plan");
const voucherSubmit = document.getElementById("voucher-submit");
const voucherStatus = document.getElementById("voucher-status");
const voucherResult = document.getElementById("voucher-result");

const bulkVoucherForm = document.getElementById("bulk-voucher-form");
const bulkVoucherPhonesInput = document.getElementById("bulk-voucher-phones");
const bulkVoucherPlanSelect = document.getElementById("bulk-voucher-plan");
const bulkVoucherSubmit = document.getElementById("bulk-voucher-submit");
const bulkVoucherStatus = document.getElementById("bulk-voucher-status");
const bulkVoucherSummary = document.getElementById("bulk-voucher-summary");
const accessDetailPanel = document.getElementById("access-detail-panel");
const accessDetailTitle = document.getElementById("access-detail-title");
const accessDetailStatus = document.getElementById("access-detail-status");
const accessDetailBody = document.getElementById("access-detail-body");

function text(value, fallback = "-") {
  if (value === null || value === undefined || value === "") return fallback;
  return String(value);
}
function fmtDate(value) {
  if (!value) return "-";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return text(value);
  return date.toLocaleString(undefined, { timeZone: "Africa/Nairobi" });
}
function fmtMoney(value) { return `KSh ${Number(value || 0).toLocaleString()}`; }
function fmtMonth(value) {
  const [year, month] = String(value || "").split("-").map(Number);
  if (!year || !month) return text(value);
  return new Date(Date.UTC(year, month - 1, 1)).toLocaleString(undefined, { month: "long", year: "numeric", timeZone: "UTC" });
}
function durationLabel(seconds) {
  const value = Number(seconds || 0);
  if (!Number.isFinite(value) || value <= 0) return "-";
  if (value % 86400 === 0) return `${value / 86400} day${value / 86400 === 1 ? "" : "s"}`;
  if (value % 3600 === 0) return `${value / 3600} hour${value / 3600 === 1 ? "" : "s"}`;
  const totalMinutes = Math.round(value / 60);
  const hours = Math.floor(totalMinutes / 60);
  if (hours === 0) return `${totalMinutes} minutes`;
  return `${hours}h ${totalMinutes % 60}m`;
}
function shortDuration(seconds) {
  const value = Number(seconds || 0);
  if (!Number.isFinite(value) || value <= 0) return "-";
  if (value % 86400 === 0) return `${value / 86400}d`;
  if (value % 3600 === 0) return `${value / 3600}h`;
  const totalMinutes = Math.round(value / 60);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours === 0) return `${minutes}m`;
  return `${hours}h ${minutes}m`;
}
function durationSeconds(value, unit) {
  const amount = Number(value || 0);
  if (!Number.isFinite(amount) || amount <= 0) return 0;
  if (unit === "days") return Math.round(amount * 86400);
  if (unit === "hours") return Math.round(amount * 3600);
  return Math.round(amount * 60);
}
function durationParts(seconds) {
  const value = Number(seconds || 0);
  if (value > 0 && value % 86400 === 0) return { value: value / 86400, unit: "days" };
  if (value > 0 && value % 3600 === 0) return { value: value / 3600, unit: "hours" };
  return { value: Math.max(1, Math.round(value / 60)), unit: "minutes" };
}
function ratePartFromMbps(value) {
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) return "";
  if (Number.isInteger(number)) return `${number}M`;
  return `${Math.max(1, Math.round(number * 1000))}k`;
}
function mbpsFromRatePart(value) {
  const match = /^(\d+)([kKmM])?$/.exec(String(value || "").trim());
  if (!match) return "";
  const number = Number(match[1]);
  if (!Number.isFinite(number) || number <= 0) return "";
  return (match[2] || "M").toLowerCase() === "k" ? String(number / 1000) : String(number);
}
function composeRateLimit(downloadMbps, uploadMbps) {
  const down = ratePartFromMbps(downloadMbps);
  const up = ratePartFromMbps(uploadMbps);
  if (!down && !up) return "";
  // MikroTik Rate-Limit format is upload/download from the router's point of view.
  return `${up || down}/${down || up}`;
}
function parseRateLimit(rateLimit) {
  const match = /^(\d+(?:[kKmM])?)\/(\d+(?:[kKmM])?)$/.exec(String(rateLimit || "").trim());
  if (!match) return { download: "", upload: "" };
  return { upload: mbpsFromRatePart(match[1]), download: mbpsFromRatePart(match[2]) };
}
function pppoeRateLabel(rateLimit) {
  const { download, upload } = parseRateLimit(rateLimit);
  return download && upload ? `${upload} up / ${download} down Mbps` : "Set both speeds";
}
function friendlyRate(rateLimit) {
  const { download, upload } = parseRateLimit(rateLimit);
  if (!download && !upload) return rateLimit ? escapeHtml(rateLimit) : "Standard speed";
  const parts = [];
  // Packages burst to twice this for short loads.
  if (download) parts.push(`↓ ${download} Mbps + burst`);
  if (upload) parts.push(`↑ ${upload} Mbps`);
  return parts.join(" / ");
}
function adminRateParts(plan) {
  const parsed = parseRateLimit(plan?.rateLimit);
  return { download: Number(parsed.download || 0), upload: Number(parsed.upload || 0) };
}
const DEFAULT_SPEED_COLOR_TIERS = [
  { maxMbps: 10, color: "#e5484d" }, { maxMbps: 20, color: "#d69e2e" },
  { maxMbps: 30, color: "#64748b" }, { maxMbps: null, color: "#0891b2" }
];
function currentSpeedColorTiers() {
  const tiers = state.cache.speedColors;
  return Array.isArray(tiers) && tiers.length === 4 ? tiers : DEFAULT_SPEED_COLOR_TIERS;
}
function speedTierIndex(downloadMbps) {
  const tiers = currentSpeedColorTiers();
  const found = tiers.findIndex((tier) => tier.maxMbps === null || downloadMbps <= Number(tier.maxMbps));
  return found < 0 ? tiers.length - 1 : found;
}
function speedTierClass(plan) { return "speed-custom"; }
function speedColorStyle(plan) {
  const { download } = adminRateParts(plan);
  const color = currentSpeedColorTiers()[speedTierIndex(download * 2)]?.color || "#0891b2";
  return `--speed-color:${/^#[0-9a-fA-F]{6}$/.test(color) ? color : "#0891b2"}`;
}
function renderSpeedColorEditor() {
  const editor = document.getElementById("speed-color-editor");
  if (!editor) return;
  const tiers = currentSpeedColorTiers();
  editor.innerHTML = tiers.map((tier, index) => `<label class="speed-color-row"><span>${index === tiers.length - 1 ? `Above ${Number(tiers[index - 1]?.maxMbps || 0)} Mbps` : `Up to`}</span>${index === tiers.length - 1 ? "" : `<input data-speed-cutoff="${index}" type="number" min="0.1" max="10000" step="0.5" value="${escapeHtml(tier.maxMbps)}" aria-label="Speed cutoff ${index + 1} in Mbps">`}<span class="speed-color-swatch" style="--speed-color:${escapeHtml(tier.color)}">${index === tiers.length - 1 ? "Fastest" : "Mbps"}</span><input data-speed-color="${index}" type="color" value="${escapeHtml(tier.color)}" aria-label="Color for speed band ${index + 1}"></label>`).join("");
}
async function saveSpeedColorSettings() {
  const statusEl = document.getElementById("speed-color-status");
  const save = document.getElementById("speed-color-save");
  const tiers = currentSpeedColorTiers().map((tier, index) => ({
    maxMbps: index === 3 ? null : Number(document.querySelector(`[data-speed-cutoff="${index}"]`)?.value),
    color: document.querySelector(`[data-speed-color="${index}"]`)?.value || tier.color
  }));
  if (tiers.slice(0, 3).some((tier, index) => !Number.isFinite(tier.maxMbps) || tier.maxMbps <= 0 || (index > 0 && tier.maxMbps <= tiers[index - 1].maxMbps))) {
    if (statusEl) statusEl.textContent = "Enter increasing positive Mbps cutoffs.";
    return;
  }
  if (save) save.disabled = true;
  if (statusEl) statusEl.textContent = "Saving…";
  try {
    state.cache.speedColors = await writeApi(endpoints.speedColors, "PUT", { tiers });
    renderSpeedColorEditor();
    renderPlanCards();
    if (statusEl) statusEl.textContent = "Saved. Customer package colors are updated.";
  } catch (error) {
    if (statusEl) statusEl.textContent = error instanceof Error ? error.message : "Could not save speed colors.";
  } finally { if (save) save.disabled = false; }
}
function escapeHtml(value) {
  return text(value, "").replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[char]));
}
function status(value) {
  const normalized = text(value, "unknown");
  return `<span class="status ${escapeHtml(normalized)}">${escapeHtml(normalized.replaceAll("_", " "))}</span>`;
}
function cells(values) { return values.map((value) => `<td>${value}</td>`).join(""); }
function setHealth(kind, label) { healthPill.className = `brand-status ${kind}`; healthPill.textContent = label; }
function setAuthError(message) { authError.textContent = message; authError.classList.toggle("hidden", !message); }
function setInlineStatus(element, message, kind = "") { if (element) { element.textContent = message; element.className = kind; } }

// Mirrors public.ts's /sites orderBy exactly: featured first, then price.
function comparePlansByPrice(a, b) {
  const featuredDelta = (b?.featured ? 1 : 0) - (a?.featured ? 1 : 0);
  if (featuredDelta) return featuredDelta;
  const priceDelta = Number(a?.priceKsh || 0) - Number(b?.priceKsh || 0);
  if (priceDelta) return priceDelta;
  const durationDelta = Number(a?.durationSeconds || 0) - Number(b?.durationSeconds || 0);
  if (durationDelta) return durationDelta;
  return String(a?.name || "").localeCompare(String(b?.name || ""));
}

function enabledPlans() {
  return (state.cache.plans || []).filter((plan) => plan.enabled).sort(comparePlansByPrice);
}

// Mirrors the public catalog query in routes/public.ts exactly: once a paid
// captyn_admin plan has a captyn_dynamic mirror, the admin baseline row is a
// reference rate card only (edited via the Packages UI, not sold directly)
// and only its mirror is customer-facing. Free/promotional captyn_admin
// plans (priceKsh 0) are never mirrored and stay visible as-is, and so are
// manualPricing captyn_admin plans -- the admin pinned that price on
// purpose and dynamicPlanEngine skips mirroring them. Without this, every
// priced package shows up here twice -- the static baseline next to its
// live-tuned mirror -- which reads as a duplicate-packages bug even though
// nothing is actually wrong with what customers see.
function publiclyVisiblePlans() {
  return enabledPlans().filter(
    (plan) => !plan.pppoeEnabled && (plan.source === "captyn_dynamic" || Number(plan.priceKsh) === 0 || plan.manualPricing)
  );
}

function setSignedIn(user) {
  state.sessionUser = user || null;
  adminUserPill.textContent = user?.email || "";
  adminUserPill.classList.toggle("hidden", !user?.email);
  logoutBtn.classList.toggle("hidden", !user?.email);
}
function clearSession(options = {}) {
  state.sessionToken = "";
  state.sessionUser = null;
  state.cache = {};
  removeStoredValue(SESSION_KEY, window.localStorage);
  if (options.forgetTrusted) {
    state.trustedDeviceToken = "";
    removeStoredValue(TRUSTED_DEVICE_KEY, window.localStorage);
  }
  setSignedIn(null);
  dashboard.classList.add("hidden");
  authPanel.classList.remove("hidden");
  finishBoot();
}
function storeAdminSession(result) {
  state.sessionToken = result.sessionToken;
  storeValue(SESSION_KEY, state.sessionToken, window.localStorage);
  if (result.trustedDeviceToken) {
    state.trustedDeviceToken = result.trustedDeviceToken;
    storeValue(TRUSTED_DEVICE_KEY, state.trustedDeviceToken, window.localStorage);
  }
  setSignedIn(result.user);
}

async function api(path, options = {}) {
  const response = await fetch(path, {
    ...options,
    headers: { ...(options.headers || {}), "x-captyn-wifi-admin-session": state.sessionToken }
  });
  if (response.status === 401) {
    clearSession();
    throw new Error("Please sign in again.");
  }
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.error || `Request failed with ${response.status}`);
  return payload.data;
}
function writeApi(path, method, body) {
  return api(path, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
}
async function checkHealth() {
  try {
    const response = await fetch(servicePath("/health"));
    setHealth(response.ok ? "ok" : "warn", response.ok ? "Online" : "Degraded");
  } catch (_error) {
    setHealth("bad", "Offline");
  }
}
async function login(credentials) {
  const response = await fetch(authApi("/login"), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(credentials)
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(payload.error || "Unable to sign in.");
    error.code = payload.code;
    throw error;
  }
  return payload.data;
}
async function restoreTrustedSession() {
  if (!state.trustedDeviceToken) return false;
  try {
    const response = await fetch(authApi("/trusted-session"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ trustedDeviceToken: state.trustedDeviceToken })
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(payload.error || "Trusted device expired.");
    storeAdminSession(payload.data);
    await loadDashboard();
    return true;
  } catch (_error) {
    state.trustedDeviceToken = "";
    removeStoredValue(TRUSTED_DEVICE_KEY, window.localStorage);
    dashboard.classList.add("hidden");
    authPanel.classList.remove("hidden");
    finishBoot();
    return false;
  }
}

function renderRows(id, rows, mapper, emptyColspan = 8, rowAttrs) {
  const body = document.getElementById(`${id}-body`);
  const count = document.getElementById(`${id}-count`);
  if (count) count.textContent = `${rows.length} rows`;
  body.innerHTML = rows.length
    ? rows.map((row) => `<tr${rowAttrs ? ` ${rowAttrs(row)}` : ""}>${cells(mapper(row))}</tr>`).join("")
    : `<tr><td class="muted" colspan="${emptyColspan}">No records yet.</td></tr>`;
}

function renderTrendPill(elementId, changePercent, label = "") {
  const el = document.getElementById(elementId);
  if (!el) return;
  if (changePercent === null || changePercent === undefined || !Number.isFinite(changePercent)) {
    el.textContent = "";
    el.className = "trend-pill";
    return;
  }
  const positive = changePercent >= 0;
  el.textContent = `${positive ? "+" : ""}${Math.round(changePercent)}%${label ? ` ${label}` : ""}`;
  el.className = `trend-pill ${positive ? "positive" : "negative"}`;
}

function previousMonthKey(now = new Date()) {
  const nairobiNow = new Date(now.getTime() + 3 * 60 * 60 * 1000);
  const date = new Date(Date.UTC(nairobiNow.getUTCFullYear(), nairobiNow.getUTCMonth() - 1, 1));
  return date.toISOString().slice(0, 7);
}
function renderSummary(summary) {
  state.summary = summary;
  const metrics = summary.metrics || {};
  document.getElementById("metric-alltime").textContent = metrics.revenueKsh === undefined ? "–" : fmtMoney(metrics.revenueKsh);
  document.getElementById("metric-active").textContent = text(metrics.activeEntitlementCount, "0");
  // "–", not a false KSh 0, if the API didn't send today's figure.
  document.getElementById("metric-today").textContent = metrics.bookedTodayKsh === undefined ? "–" : fmtMoney(metrics.bookedTodayKsh);
  document.getElementById("metric-month").textContent = fmtMoney(metrics.bookedThisMonthKsh);
  // Month-to-date against the same days of last month: a fresh month
  // compared with a whole one always reads as a crash.
  const previous = Number(metrics.bookedLastMonthToDateKsh || 0);
  const thisMonth = Number(metrics.bookedThisMonthKsh || 0);
  renderTrendPill("metric-month-trend", previous ? ((thisMonth - previous) / previous) * 100 : null, "same days");
  // And against last month's full total.
  const lastMonth = (summary.monthlyBookings || []).find((row) => row.month === previousMonthKey());
  renderTrendPill("metric-month-full", lastMonth?.bookedKsh ? ((thisMonth - lastMonth.bookedKsh) / lastMonth.bookedKsh) * 100 : null,
    lastMonth ? `vs all ${new Date(`${lastMonth.month}-01T00:00:00Z`).toLocaleString("en", { month: "short", timeZone: "UTC" })}` : "");
}

function renderSiteOptions() {
  const sites = state.cache.sites || [];
  const siteTitle = document.getElementById("site-title");
  if (siteTitle) siteTitle.textContent = sites.length === 1 ? `${sites[0].name} WiFi` : "CAPTYN WiFi";
  const current = planSiteSelect.value;
  planSiteSelect.innerHTML = sites.length
    ? sites.map((site) => `<option value="${escapeHtml(site.id)}">${escapeHtml(site.name)}</option>`).join("")
    : '<option value="">Create a site first</option>';
  if (current && sites.some((site) => site.id === current)) planSiteSelect.value = current;
  planSiteSelect.disabled = sites.length === 0;
  planSubmit.disabled = sites.length === 0;
}

function renderVoucherPlanOptions() {
  if (!voucherPlanSelect) return;
  const plans = publiclyVisiblePlans();
  const current = voucherPlanSelect.value;
  voucherPlanSelect.innerHTML = plans.length
    ? plans.map((plan) => `<option value="${escapeHtml(plan.id)}">${escapeHtml(plan.site?.name)} — ${escapeHtml(plan.name)} (${fmtMoney(plan.priceKsh)})</option>`).join("")
    : '<option value="">Publish a package first</option>';
  if (current && plans.some((plan) => plan.id === current)) voucherPlanSelect.value = current;
  voucherPlanSelect.disabled = plans.length === 0;
  if (voucherSubmit) voucherSubmit.disabled = plans.length === 0;
}

function renderBulkVoucherPlanOptions() {
  if (!bulkVoucherPlanSelect) return;
  const plans = publiclyVisiblePlans();
  const current = bulkVoucherPlanSelect.value;
  bulkVoucherPlanSelect.innerHTML = plans.length
    ? plans.map((plan) => `<option value="${escapeHtml(plan.id)}">${escapeHtml(plan.site?.name)} — ${escapeHtml(plan.name)} (${fmtMoney(plan.priceKsh)})</option>`).join("")
    : '<option value="">Publish a package first</option>';
  if (current && plans.some((plan) => plan.id === current)) bulkVoucherPlanSelect.value = current;
  bulkVoucherPlanSelect.disabled = plans.length === 0;
  if (bulkVoucherSubmit) bulkVoucherSubmit.disabled = plans.length === 0;
}

function renderVouchers() {
  const vouchers = (state.cache.payments || []).filter((item) => item.provider === "voucher");
  renderRows("vouchers", vouchers, (item) => [
    `<span class="mono">${escapeHtml(item.entitlement?.username)}</span>`,
    escapeHtml(item.plan?.name),
    text(item.customerPhone, "Not linked"),
    status(item.entitlement?.status || item.status),
    // Not used yet: its hours start on first connection; until then this is a use-by date.
    item.entitlement?.startsOnFirstUseSeconds ? `Not used yet · use by ${fmtDate(item.entitlement?.expiresAt)}` : fmtDate(item.entitlement?.expiresAt)
  ], 5);
}

function accessRowAttrs(item) {
  const selected = item.id === state.selectedEntitlementId ? " selected" : "";
  return `class="clickable-row${selected}" data-entitlement-id="${escapeHtml(item.id)}" tabindex="0"`;
}

function snapshotState(entitlement) {
  if (!entitlement?.plan) return "unknown";
  const sameRate = String(entitlement.rateLimit || "") === String(entitlement.plan.rateLimit || "");
  const sameDevices = Number(entitlement.deviceLimit || 0) === Number(entitlement.plan.deviceLimit || 0);
  return sameRate && sameDevices ? "synced" : "different";
}

function accessStat(label, value, extra = "") {
  return `<div class="access-stat"><span>${escapeHtml(label)}</span><strong>${value}</strong>${extra ? `<em>${extra}</em>` : ""}</div>`;
}

function renderAttributeRows(rows) {
  return rows?.length
    ? rows.map((row) => `<tr>${cells([escapeHtml(row.attribute), escapeHtml(row.op), `<span class="mono">${escapeHtml(row.value)}</span>`])}</tr>`).join("")
    : '<tr><td colspan="3" class="muted">No rows.</td></tr>';
}

function renderAccountingRows(rows) {
  return rows?.length
    ? rows.map((row) => `<tr>${cells([
        `<span class="mono">${escapeHtml(row.acctSessionId)}</span>`,
        escapeHtml(row.callingStationId),
        escapeHtml(row.framedIpAddress),
        escapeHtml(row.acctSessionTimeSeconds),
        `${escapeHtml(row.inputOctets || 0)} / ${escapeHtml(row.outputOctets || 0)}`,
        fmtDate(row.updatedAt)
      ])}</tr>`).join("")
    : '<tr><td colspan="6" class="muted">No accounting sessions yet.</td></tr>';
}

function renderDeviceRows(devices) {
  return devices?.length
    ? devices.map((device) => `<tr>${cells([
        `<span class="mono">${escapeHtml(device.deviceMac)}</span>`,
        fmtDate(device.addedAt),
        device.lastSeenAt ? fmtDate(device.lastSeenAt) : "-",
        device.signedOutAt ? status("signed out") : status("active"),
        `<button type="button" class="device-remove-btn" data-remove-device-mac="${escapeHtml(device.deviceMac)}">Remove</button>`
      ])}</tr>`).join("")
    : '<tr><td colspan="5" class="muted">No devices used yet.</td></tr>';
}

function renderAccessDetail(message = state.accessActionMessage || "") {
  if (!state.selectedEntitlementId) {
    accessDetailPanel?.classList.add("hidden");
    return;
  }
  accessDetailPanel?.classList.remove("hidden");
  const cached = (state.cache.entitlements || []).find((item) => item.id === state.selectedEntitlementId);
  const detail = state.accessDetail;
  const entitlement = detail?.entitlement || cached;
  accessDetailTitle.textContent = entitlement ? `Access: ${entitlement.username}` : "Access detail";
  accessDetailStatus.textContent = message || (entitlement ? snapshotState(entitlement) : "Loading");
  accessDetailStatus.className = message ? "warn" : snapshotState(entitlement);

  if (!entitlement || !detail) {
    accessDetailBody.innerHTML = '<div class="empty-state">Loading access detail...</div>';
    return;
  }

  const planRate = entitlement.plan?.rateLimit || "";
  const accessRate = entitlement.rateLimit || "";
  const packageMeta = `${friendlyRate(planRate)} / ${escapeHtml(entitlement.plan?.deviceLimit || 0)} device${Number(entitlement.plan?.deviceLimit) === 1 ? "" : "s"}`;
  const accessMeta = `${friendlyRate(accessRate)} / ${escapeHtml(entitlement.deviceLimit || 0)} device${Number(entitlement.deviceLimit) === 1 ? "" : "s"}`;
  const payment = entitlement.paymentIntent || {};
  const reference = payment.receiptNumber || payment.providerReference || payment.sourceReference || "-";

  const currentRate = parseRateLimit(entitlement.rateLimit);
  accessDetailBody.innerHTML = `
    <div class="access-detail-grid">
      ${accessStat("Status", status(entitlement.status))}
      ${accessStat("Customer", `<span class="mono">${escapeHtml(entitlement.username)}</span>`, `${escapeHtml(detail.devices?.length || 0)} of ${escapeHtml(detail.deviceCap || entitlement.deviceLimit || 1)} devices used · ${escapeHtml(entitlement.deviceLimit || 1)} at once`)}
      ${accessStat("Current access", accessMeta)}
      ${accessStat("Current package", packageMeta, snapshotState(entitlement) === "synced" ? "settings synced" : "package changed")}
      ${accessStat("Starts", fmtDate(entitlement.startsAt))}
      ${accessStat("Expires", fmtDate(entitlement.expiresAt))}
      ${accessStat("Payment", `<span class="mono">${escapeHtml(reference)}</span>`, fmtMoney(payment.amountKsh || 0))}
      ${detail.connectCode ? accessStat("Device code", `<span class="mono">${escapeHtml(detail.connectCode)}</span>`, "Connects another device") : ""}
      ${accessStat("RADIUS", status(entitlement.projection?.status || "missing"), fmtDate(entitlement.projection?.appliedAt))}
    </div>
    <div class="access-actions">
      <label class="field compact" for="access-extension-seconds"><span>Add time</span><select id="access-extension-seconds"><option value="1800">30 minutes</option><option value="3600">1 hour</option><option value="21600">6 hours</option><option value="86400">1 day</option><option value="604800">7 days</option></select></label>
      <button type="button" class="secondary" data-access-action="extend">Extend</button>
      <button type="button" class="secondary" data-access-action="sync_package_settings">Sync package limits</button>
      <button type="button" class="secondary" data-access-action="reapply_radius">Reapply RADIUS</button>
      <button type="button" class="secondary" data-access-action="reactivate">Reactivate</button>
      <button type="button" class="danger" data-access-action="suspend">Suspend</button>
      <button type="button" class="danger" data-access-action="expire">Expire now</button>
      <span id="access-action-status" class="inline-status"></span>
    </div>
    <div class="access-actions limit-actions">
      <label class="field compact" for="access-download"><span>Download Mbps</span><input id="access-download" type="number" min="0" step="0.5" value="${escapeHtml(currentRate.download)}" placeholder="blank = no limit" /></label>
      <label class="field compact" for="access-upload"><span>Upload Mbps</span><input id="access-upload" type="number" min="0" step="0.5" value="${escapeHtml(currentRate.upload)}" placeholder="blank = no limit" /></label>
      <label class="field compact" for="access-devices"><span>Devices</span><input id="access-devices" type="number" min="1" max="50" value="${escapeHtml(entitlement.deviceLimit || 1)}" /></label>
      <button type="button" data-access-action="update_limits">Save custom limits</button>
    </div>
    <div class="access-technical">
      <details open><summary>Devices used (${escapeHtml(detail.devices?.length || 0)} of ${escapeHtml(detail.deviceCap || entitlement.deviceLimit || 1)})</summary><div class="action-row device-reset-row"><button type="button" class="secondary" data-reset-devices="true">Reset devices</button></div><div class="table-wrap"><table><thead><tr><th>MAC</th><th>First used</th><th>Last seen</th><th>Status</th><th></th></tr></thead><tbody>${renderDeviceRows(detail.devices)}</tbody></table></div></details>
      <details open><summary>RADIUS reply rows</summary><div class="table-wrap"><table><thead><tr><th>Attribute</th><th>Op</th><th>Value</th></tr></thead><tbody>${renderAttributeRows(detail.radreply)}</tbody></table></div></details>
      <details><summary>RADIUS check rows</summary><div class="table-wrap"><table><thead><tr><th>Attribute</th><th>Op</th><th>Value</th></tr></thead><tbody>${renderAttributeRows(detail.radcheck)}</tbody></table></div></details>
      <details><summary>Recent accounting</summary><div class="table-wrap"><table><thead><tr><th>Session</th><th>Device</th><th>IP</th><th>Seconds</th><th>Traffic</th><th>Updated</th></tr></thead><tbody>${renderAccountingRows(detail.accounting)}</tbody></table></div></details>
    </div>
  `;
}

function renderAccessRows(id, rows, compact = false) {
  renderRows(id, rows, (item) => compact ? [
    `<span class="mono">${escapeHtml(item.username)}</span>`,
    escapeHtml(item.plan?.name),
    status(item.status),
    fmtDate(item.expiresAt)
  ] : [
    `<span class="mono">${escapeHtml(item.username)}</span>`,
    escapeHtml(item.site?.name),
    escapeHtml(item.plan?.name),
    status(item.status),
    fmtDate(item.startsAt),
    fmtDate(item.expiresAt),
    escapeHtml(item.deviceLimit),
    status(item.projection?.status || "missing")
  ], compact ? 4 : 8, accessRowAttrs);
}

function planCategory(plan) {
  return plan?.category === "limited" || Number(plan?.priceKsh || 0) === 0 ? "limited" : "standard";
}
function isWelcomePlan(plan) {
  return String(plan.name || "").toLowerCase() === "captyn welcome";
}
function promotedBadge(plan) {
  if (isWelcomePlan(plan)) return "Welcome";
  const name = String(plan.name || "").toLowerCase();
  if (name === "cruise 4 hr") return "Popular";
  if (name === "highspeed 6 hr") return "Fast";
  if (name === "cruise day") return "Recommended";
  if (name === "cruise weekly") return "Best value";
  if (name === "gulfstream hour") return "Gulfstream";
  return "";
}
function packageTone(plan) {
  const name = String(plan.name || "").toLowerCase();
  const badge = promotedBadge(plan);
  if (isWelcomePlan(plan)) return { badge, pitch: "Free welcome access while CAPTYN WiFi monitors real usage, failures, and demand." };
  if (planCategory(plan) === "limited") return { badge, pitch: "Entry access for quick checks, urgent chats, and light browsing." };
  if (name.includes("gulfstream")) return { badge, pitch: "Top-speed burst for heavy downloads, uploads, and urgent high-bandwidth work." };
  if (name.includes("highspeed")) return { badge, pitch: "Higher speed access for calls, uploads, and heavier browsing." };
  if (name.includes("cruise")) return { badge, pitch: "Balanced speed and time for everyday browsing." };
  if (name.includes("starter")) return { badge, pitch: "Low-cost access for simple browsing and messaging." };
  if (name.includes("monthly")) return { badge, pitch: "Resident-friendly access for steady everyday use." };
  return { badge, pitch: "Clear speed and time trade-off for everyday browsing." };
}
function customerSpeedLabel(rateLimit) {
  const { download, upload } = parseRateLimit(rateLimit);
  if (!download && !upload) return rateLimit ? escapeHtml(rateLimit) : "Standard speed";
  return `Up to ${download * 2} Mbps ↓ / Up to ${upload * 2} Mbps ↑ · 2× burst*`;
}

function rateCard(plan, withAction = false) {
  const tone = packageTone(plan);
  const badgeHtml = tone.badge ? '<span class="rate-badge">' + escapeHtml(tone.badge) + '</span>' : "";
  const merchandisingBadges = [
    plan.featured ? '<span class="rate-badge featured">Featured</span>' : "",
    plan.manualPricing && currentPricingMode() === "mixed" ? '<span class="rate-badge manual-pricing">Manual price</span>' : ""
  ].join("");
  const imageHtml = plan.imageFile
    ? `<img class="rate-card-image" src="${basePath}/uploads/plan-images/${encodeURIComponent(plan.imageFile)}" alt="" loading="lazy" />`
    : "";
  return `<article class="rate-card ${planCategory(plan) === "limited" ? "limited" : "standard"} ${isWelcomePlan(plan) ? "welcome" : ""}">
    ${imageHtml}
    <div>
      <div class="site">${escapeHtml(plan.site?.name)}</div>
      <h3>${escapeHtml(plan.name)}</h3>
    </div>
    ${badgeHtml}${merchandisingBadges}
    <strong>${fmtMoney(plan.priceKsh)}</strong>
    <div class="rate-meta">
      <span>${durationLabel(plan.durationSeconds)}</span>
      <span class="rate-speed ${speedTierClass(plan)}" title="*Brief burst maximum; depends on network capacity" style="${speedColorStyle(plan)}">Speed ${customerSpeedLabel(plan.rateLimit)}</span>
      <span>${escapeHtml(plan.deviceLimit)} device${Number(plan.deviceLimit) === 1 ? "" : "s"}</span>
    </div>
    ${withAction ? `<span class="action-row"><button class="secondary" type="button" data-edit-plan="${escapeHtml(plan.id)}">Edit package</button><a class="button-link secondary" href="/wifi/" target="_blank" rel="noreferrer">Preview</a><button class="danger" type="button" data-delete-plan="${escapeHtml(plan.id)}">Delete</button></span>` : ""}
  </article>`;
}

function renderPlanCards() {
  const published = publiclyVisiblePlans();
  const cards = document.getElementById("package-cards");
  document.getElementById("package-card-count").textContent = `${published.length} visible to clients`;
  const empty = '<div class="empty-state">No published packages.</div>';
  cards.innerHTML = published.length ? published.map((plan) => rateCard(plan, true)).join("") : empty;
  renderPricingMode();
}

function currentPricingMode() {
  const paid = (state.cache.plans || []).filter((plan) => plan.source === "captyn_admin" && Number(plan.priceKsh) > 0);
  const manual = paid.filter((plan) => plan.manualPricing).length;
  if (manual === 0) return "dynamic";
  return manual === paid.length ? "manual" : "mixed";
}

function renderPricingMode() {
  const select = document.getElementById("pricing-mode-select");
  if (select) select.value = currentPricingMode();
}



function governorNumber(value, decimals = 2) {
  const numeric = Number(value || 0);
  if (!Number.isFinite(numeric)) return "0";
  return numeric.toLocaleString(undefined, { maximumFractionDigits: decimals });
}

function governorStateClass(stateName) {
  return String(stateName || "idle").toLowerCase();
}

function renderGovernorStatus() {
  const governor = state.cache.governorStatus || {};
  const latest = governor.latest || {};
  const totals = governor.totals || {};
  const config = governor.config || {};
  const currentState = latest.state || "NO DATA";
  const mode = config.dryRun ? "Dry run" : config.applyRadiusSql ? "Applying" : "Observing";
  const generated = document.getElementById("governor-generated");
  if (generated) generated.textContent = governor.generatedAt ? `Checked ${fmtDate(governor.generatedAt)}` : mode;
  const modeLabel = document.getElementById("governor-mode");
  if (modeLabel) modeLabel.textContent = mode;

  const summary = document.getElementById("governor-summary");
  if (summary) {
    summary.innerHTML = `
      <div class="governor-card state-card ${governorStateClass(currentState)}"><span>Current state</span><strong>${escapeHtml(currentState)}</strong><em>${fmtDate(latest.createdAt)}</em></div>
      <div class="governor-card"><span>Active now</span><strong>${escapeHtml(latest.activeSessionCount ?? 0)}</strong><em>Peak ${escapeHtml(totals.maxActive ?? 0)} in 24h</em></div>
      <div class="governor-card"><span>Demand now</span><strong>${governorNumber(latest.activeDemandMbps)} Mbps</strong><em>Peak ${governorNumber(totals.maxDemandMbps)} Mbps</em></div>
      <div class="governor-card"><span>Utilization</span><strong>${governorNumber(Number(latest.utilizationScore || 0) * 100, 1)}%</strong><em>Peak ${governorNumber(Number(totals.maxUtilization || 0) * 100, 1)}%</em></div>
    `;
  }

  const settings = document.getElementById("governor-settings");
  if (settings) {
    settings.innerHTML = `
      <div class="governor-setting"><span>Enabled</span>${status(config.enabled ? "enabled" : "disabled")}</div>
      <div class="governor-setting"><span>Dry run</span>${status(config.dryRun ? "on" : "off")}</div>
      <div class="governor-setting"><span>RADIUS writes</span>${status(config.applyRadiusSql ? "enabled" : "disabled")}</div>
      <div class="governor-setting"><span>Kick on change</span>${status(config.kickOnChange ? "enabled" : "disabled")}</div>
      <div class="governor-setting"><span>WAN cap</span><strong>${governorNumber(config.wanDownloadMbps, 0)} / ${governorNumber(config.wanUploadMbps, 0)} Mbps</strong></div>
      <div class="governor-setting"><span>Poll</span><strong>${governorNumber(Number(config.pollIntervalMs || 0) / 1000, 0)}s</strong></div>
    `;
  }

  renderRows("governor-states", governor.stateRows || [], (item) => [
    status(item.state),
    escapeHtml(item.events || 0),
    escapeHtml(item.maxActive || 0),
    `${governorNumber(item.maxDemandMbps)} Mbps`,
    `${governorNumber(Number(item.maxUtilization || 0) * 100, 1)}%`,
    fmtDate(item.lastSeen)
  ], 6);

  renderRows("governor-events", governor.recentEvents || [], (item) => [
    fmtDate(item.createdAt),
    status(item.state),
    escapeHtml(item.activeSessionCount || 0),
    `${governorNumber(item.activeDemandMbps)} Mbps`,
    `${governorNumber(Number(item.utilizationScore || 0) * 100, 1)}%`,
    item.username ? `<span class="mono">${escapeHtml(item.username)}</span>` : "-",
    item.targetRateLimit ? `<span class="mono">${escapeHtml(item.previousRateLimit || "-")} -> ${escapeHtml(item.targetRateLimit)}</span>` : "-",
    escapeHtml(item.reason)
  ], 8);
}

function durationMinutes(ms) {
  return governorNumber(Number(ms || 0) / 60000, 0);
}

function renderDynamicPlanStatus() {
  const data = state.cache.dynamicPlanStatus || {};
  const latest = data.latest || {};
  const config = data.config || {};
  const currentState = latest.state || "NO DATA";
  const mode = config.dryRun ? "Dry run" : "Live";
  const generated = document.getElementById("dynamic-plan-generated");
  if (generated) generated.textContent = data.generatedAt ? `Checked ${fmtDate(data.generatedAt)}` : mode;
  const modeLabel = document.getElementById("dynamic-plan-mode");
  if (modeLabel) modeLabel.textContent = mode;

  const summary = document.getElementById("dynamic-plan-summary");
  if (summary) {
    summary.innerHTML = `
      <div class="governor-card state-card ${governorStateClass(currentState)}"><span>Current tier</span><strong>${escapeHtml(currentState)}</strong><em>${fmtDate(latest.createdAt)}</em></div>
      <div class="governor-card"><span>Avg utilization</span><strong>${governorNumber(Number(latest.avgUtilizationScore || 0) * 100, 1)}%</strong><em>${escapeHtml(latest.sampleCount || 0)} samples</em></div>
      <div class="governor-card"><span>Last package</span><strong>${latest.priceKsh != null ? fmtMoney(latest.priceKsh) : "-"}</strong><em>${latest.rateLimit ? escapeHtml(latest.rateLimit) : "-"}</em></div>
      <div class="governor-card"><span>Published</span><strong>${latest.published ? "Yes" : "No"}</strong><em>${latest.durationSeconds ? shortDuration(latest.durationSeconds) : "-"}</em></div>
    `;
  }

  const settings = document.getElementById("dynamic-plan-settings");
  if (settings) {
    settings.innerHTML = `
      <div class="governor-setting"><span>Enabled</span>${status(config.enabled ? "enabled" : "disabled")}</div>
      <div class="governor-setting"><span>Dry run</span>${status(config.dryRun ? "on" : "off")}</div>
      <div class="governor-setting"><span>Rotation</span><strong>${durationMinutes(config.rotationMs)} min</strong></div>
    `;
  }

  renderRows("dynamic-plan-live", data.dynamicPlans || [], (item) => [
    escapeHtml(item.site?.name),
    escapeHtml(item.name),
    shortDuration(item.durationSeconds),
    fmtMoney(item.priceKsh),
    friendlyRate(item.rateLimit),
    item.enabled ? status("published") : status("disabled")
  ], 6);

  renderRows("dynamic-plan-events", data.recentEvents || [], (item) => [
    fmtDate(item.createdAt),
    status(item.state),
    `${governorNumber(Number(item.avgUtilizationScore || 0) * 100, 1)}%`,
    escapeHtml(item.sampleCount || 0),
    item.durationSeconds ? shortDuration(item.durationSeconds) : "-",
    item.priceKsh != null ? fmtMoney(item.priceKsh) : "-",
    item.rateLimit ? friendlyRate(item.rateLimit) : "-",
    item.published ? status("published") : status("disabled")
  ], 8);
}

function renderOutageCredits() {
  const data = state.cache.outageCredits || {};
  const config = data.config || {};
  const paused = data.currentlyPaused || [];
  const credits = data.recentCredits || [];
  const generated = document.getElementById("outage-credits-generated");
  if (generated) generated.textContent = data.generatedAt ? `Checked ${fmtDate(data.generatedAt)}` : "";
  const modeLabel = document.getElementById("outage-credits-mode");
  if (modeLabel) modeLabel.textContent = config.enabled ? "Watching" : "Off";

  const last24h = credits.filter((item) => Date.now() - new Date(item.createdAt).getTime() < 24 * 60 * 60 * 1000);
  const restoredLast24h = last24h.filter((item) => Number(item.remainingSeconds || 0) > 0);
  const totalRestoredSeconds24h = restoredLast24h.reduce((sum, item) => sum + Number(item.remainingSeconds || 0), 0);
  const audit = data.reconciliationSummary || {};
  const auditNeedsReview = Number(audit.legacy_unverified || 0) + Number(audit.mismatch || 0) + Number(audit.duplicate_candidate || 0);
  const auditTotal = Number(audit.consistent || 0) + Number(audit.expired || 0) + auditNeedsReview;

  const summary = document.getElementById("outage-credits-summary");
  if (summary) {
    summary.innerHTML = `
      <div class="governor-card ${paused.length ? "state-card red" : ""}"><span>Currently paused</span><strong>${paused.length}</strong><em>waiting to reconnect</em></div>
      <div class="governor-card"><span>Packages resumed (24h)</span><strong>${restoredLast24h.length}</strong><em>${durationMinutes(totalRestoredSeconds24h * 1000)} min of existing package balance restored</em></div>
      <div class="governor-card ${auditNeedsReview ? "state-card red" : ""}"><span>Audit (last ${auditTotal})</span><strong>${auditNeedsReview}</strong><em>${Number(audit.consistent || 0)} consistent · ${Number(audit.expired || 0)} expired · ${Number(audit.duplicate_candidate || 0)} duplicates · needs review</em></div>
      <div class="governor-card"><span>Grace (self)</span><strong>${governorNumber(config.graceSeconds, 0)}s</strong><em>worker-down detection</em></div>
      <div class="governor-card"><span>Grace (network)</span><strong>${governorNumber(config.accountingGraceSeconds, 0)}s</strong><em>silent-RADIUS detection</em></div>
    `;
  }

  const settings = document.getElementById("outage-credits-settings");
  if (settings) {
    settings.innerHTML = `
      <div class="governor-setting"><span>Enabled</span>${status(config.enabled ? "enabled" : "disabled")}</div>
      <div class="governor-setting"><span>Reconnect window</span><strong>${Math.round(Number(config.reconnectWindowSeconds ?? config.maxCreditSeconds ?? 0) / 3600)} h</strong></div>
      ${(data.heartbeats || []).map((hb) => `<div class="governor-setting"><span>${escapeHtml(hb.service)}</span><strong>${fmtDate(hb.lastSeenAt)}</strong></div>`).join("")}
    `;
  }

  renderRows("outage-paused", paused, (item) => [
    `<span class="mono">${escapeHtml(item.username)}</span>`,
    escapeHtml(item.customerPhone),
    escapeHtml(item.outagePauseCause),
    fmtDate(item.outagePausedAt),
    fmtDate(item.expiresAt)
  ], 5);

  renderRows("outage-credits", credits, (item) => [
    fmtDate(item.createdAt),
    escapeHtml(item.service),
    fmtDate(item.outageStartedAt),
    fmtDate(item.outageEndedAt),
    `${durationMinutes(Number(item.creditedSeconds || 0) * 1000)} min outage`,
    `${durationMinutes(Number(item.remainingSeconds || 0) * 1000)} min restored`,
    item.reconciliation?.forfeitedSeconds == null ? "Unknown" : `${durationMinutes(Number(item.reconciliation.forfeitedSeconds) * 1000)} min forfeited`,
    `<span title="${escapeHtml(item.reconciliation?.detail || "Audit result unavailable")}">${status(item.reconciliation?.color || "yellow")}</span>`,
    item.entitlementId ? `<span class="mono">${escapeHtml(item.entitlementId.slice(0, 8))}</span>` : "-"
  ], 9);
}

function renderPromo() {
  const promo = state.cache.promo;
  const history = state.cache.promoHistory || [];
  const pill = document.getElementById("promo-status-pill");
  const summary = document.getElementById("promo-summary");
  const endBtn = document.getElementById("promo-end-btn");
  const live = document.getElementById("promo-live");
  if (!pill || !summary || !endBtn || !live) return;

  const running = Boolean(promo && promo.active);
  live.classList.toggle("hidden", !running);
  document.getElementById("promo-form")?.classList.toggle("hidden", running);
  if (running) {
    const now = Date.now();
    const isLive = Boolean(promo.activatedAt) && new Date(promo.startsAt).getTime() <= now && now < new Date(promo.endsAt).getTime();
    const claims = history.find((row) => row.id === promo.id)?.claims;
    pill.className = isLive ? "pill ok" : "pill warn";
    pill.textContent = isLive ? "Live" : "Scheduled";
    summary.textContent = [
      isLive ? `Free for ${promo.housingBuildingId ? "Village Inn tenants with nothing overdue" : "everyone"} until ${fmtDate(promo.endsAt)}` : `Starts ${fmtDate(promo.startsAt)}, ends ${fmtDate(promo.endsAt)}${promo.housingBuildingId ? " · Village Inn tenants with nothing overdue" : ""}`,
      promo.rateLimit || "package speed",
      `${promo.deviceLimit || 1} device${promo.deviceLimit === 1 ? "" : "s"}`,
      isLive && claims !== undefined ? `${claims} claimed` : null,
      promo.pauseExisting ? "paid packages paused" : null
    ].filter(Boolean).join(" · ");
    endBtn.textContent = isLive ? "End now" : "Cancel";
    endBtn.classList.remove("hidden");
    document.getElementById("promo-end-mode-field")?.classList.toggle("hidden", !isLive);
  } else {
    pill.className = "pill muted";
    pill.textContent = "Off";
    endBtn.classList.add("hidden");
    document.getElementById("promo-end-mode-field")?.classList.add("hidden");
  }

  if (!running) void loadPlan();
  renderPlanHistory();
}

// ---------- Giveaway planner ----------
// The server plans it (promoPlanner.ts): best start from sales, people
// online and the line; speed that fits the line; claims and next-day lift
// from past giveaways of the same length; what pausing paid packages costs.
const planState = { audience: "everyone", hours: 24, start: "best", plan: null, loading: false, again: false, tenantPolls: 0 };
const fmtWhen = (value) => new Date(value).toLocaleString(undefined, { timeZone: "Africa/Nairobi", weekday: "short", hour: "2-digit", minute: "2-digit" });
const fmtEnd = (value) => new Date(value).toLocaleString(undefined, { timeZone: "Africa/Nairobi", weekday: "short", hour: "numeric", minute: "2-digit" });
const signed = (n) => `${n >= 0 ? "+" : ""}${n}%`;

async function loadPlan() {
  if (planState.loading) { planState.again = true; return; }
  planState.loading = true;
  try {
    const custom = document.getElementById("promo-starts-at")?.value;
    const start = planState.start === "custom" ? (custom ? new Date(custom).toISOString() : "best") : planState.start;
    const query = new URLSearchParams({ hours: String(planState.hours), audience: planState.audience, start });
    planState.plan = await api(adminApi(`/promo/plan?${query}`));
    renderPlan();
    renderPlanHistory();
    // Housing is asked about each customer in the background: look again shortly.
    const tenants = planState.plan?.tenants;
    if (tenants?.pending && planState.tenantPolls < 6) {
      planState.tenantPolls += 1;
      setTimeout(() => void loadPlan(), 5000);
    }
  } catch (error) {
    // No planner (API not updated yet, or it failed): still let a giveaway
    // start, on plain defaults, and say so.
    planState.plan = fallbackPlan();
    renderPlan();
    document.getElementById("plan-reason").textContent = `Planner unavailable (${error instanceof Error ? error.message : "error"}): starts and speed use defaults.`;
  } finally {
    planState.loading = false;
    if (planState.again) { planState.again = false; void loadPlan(); }
  }
}

function fallbackPlan() {
  const custom = document.getElementById("promo-starts-at")?.value;
  const nextHour = new Date(Math.ceil((Date.now() + 10 * 60 * 1000) / 3600000) * 3600000);
  const startsAt = planState.start === "now" ? new Date() : planState.start === "custom" && custom ? new Date(custom) : nextHour;
  return {
    startsAt, endsAt: new Date(startsAt.getTime() + planState.hours * 3600000), suggestedStart: nextHour, hours: planState.hours,
    tenantsOnly: planState.audience === "tenants", window: { usualPaidKsh: 0, minLineMbps: null, typicalLineMbps: null, peakOnline: null },
    forecast: { claims: null, liftPct: null, basedOn: 0, similar: false }, costKsh: 0, speed: { rateLimit: "2M/4M", downMbps: 4 },
    concurrent: 0, tenants: null, history: [], insight: null, fallback: true
  };
}

function planTile(label, value, note, tone = "") {
  return `<div class="plan-tile ${tone}"><span>${escapeHtml(label)}</span><strong>${value}</strong>${note ? `<em>${escapeHtml(note)}</em>` : ""}</div>`;
}

function renderPlan() {
  const plan = planState.plan;
  if (!plan) return;
  const tenants = plan.tenants?.value;
  const count = document.getElementById("plan-tenant-count");
  if (count) count.textContent = tenants
    ? `${tenants.eligible} can claim · ${tenants.rentOverdue} rent · ${tenants.utilitiesOverdue} utilities · ${tenants.depositOverdue ?? "—"} deposits due`
    : plan.tenants?.pending ? "checking…" : "";
  document.getElementById("plan-best-label").textContent = fmtWhen(plan.suggestedStart);

  const f = plan.forecast;
  const basis = f.basedOn ? `from ${f.basedOn} ${f.similar ? "similar" : "past"} giveaway${f.basedOn === 1 ? "" : "s"}` : "no past giveaways yet";
  const claims = f.claims === null ? "–" : `~${f.claims}`;
  const lift = f.liftPct === null ? "–" : signed(f.liftPct);
  const cost = plan.tenantsOnly ? "KSh 0" : plan.fallback ? "–" : `~${fmtMoney(plan.costKsh)}`;
  const costNote = plan.tenantsOnly ? "paid packages keep running" : "usual paid sales in this window";
  const line = plan.window.typicalLineMbps;
  const tight = plan.window.minLineMbps;
  const speedNote = line === null ? "no line readings yet"
    : `~${plan.concurrent} at once on a ~${line} Mbps line${tight !== null && tight < line * 0.6 ? ` (~${tight} at the evening cap)` : ""}`;
  document.getElementById("plan-outlook").innerHTML = [
    planTile("Expect", `${claims} claims`, plan.tenantsOnly && tenants ? `${basis} · ${tenants.eligible} tenants can claim` : basis),
    planTile("Next-day sales", lift, f.liftPct === null ? "" : "vs the same day other weeks", f.liftPct === null ? "" : f.liftPct >= 0 ? "good" : "bad"),
    planTile("Costs", cost, costNote, plan.tenantsOnly ? "good" : ""),
    planTile("Speed each", escapeHtml(plan.speed.rateLimit), speedNote)
  ].join("");

  const from = fmtWhen(plan.startsAt);
  const until = fmtEnd(plan.endsAt);
  const room = tight === null ? "" : tight >= 40 ? "the line has room throughout" : `the line drops to ~${tight} Mbps in the evening`;
  const people = plan.window.peakOnline ? `~${plan.window.peakOnline} people usually online` : "";
  document.getElementById("plan-reason").textContent = [`${from} → ${until}`, room, people].filter(Boolean).join(" · ");

  const speedInput = document.getElementById("promo-rate-limit");
  if (speedInput && document.activeElement !== speedInput) speedInput.placeholder = plan.speed.rateLimit;
  const heading = document.getElementById("promo-heading");
  if (heading) heading.placeholder = plan.tenantsOnly ? "Free WiFi for Village Inn tenants" : "Free WiFi on us";
  const message = document.getElementById("promo-message");
  if (message) message.placeholder = `Free until ${until}. Enjoy!`;
  const pause = document.getElementById("promo-pause-existing");
  if (pause) {
    if (plan.tenantsOnly) pause.checked = false;
    pause.disabled = plan.tenantsOnly;
  }
}

function renderPlanHistory() {
  const box = document.getElementById("promo-history");
  if (!box) return;
  const rows = (planState.plan?.history || []).filter((row) => row.hours > 0);
  if (!rows.length) { box.innerHTML = ""; return; }
  const maxLift = Math.max(25, ...rows.map((row) => Math.abs(row.liftPct ?? 0)));
  const insight = planState.plan?.insight;
  box.innerHTML = `${insight ? `<p class="plan-insight">${escapeHtml(insight)}</p>` : ""}<div class="lift-list">${rows.map((row) => {
    const lift = row.liftPct;
    const width = lift === null ? 0 : Math.round((Math.abs(lift) / maxLift) * 50);
    const bar = lift === null
      ? `<span class="lift-pending">${row.paidAfterKsh === null ? "in 24h" : "–"}</span>`
      : `<span class="lift-bar"><i class="${lift >= 0 ? "up" : "down"}" style="${lift >= 0 ? "left:50%" : `left:${50 - width}%`};width:${width}%"></i></span><b class="${lift >= 0 ? "up" : "down"}">${signed(lift)}</b>`;
    return `<div class="lift-row"><span>${escapeHtml(fmtWhen(row.startsAt))}</span><span>${row.hours}h${row.tenantsOnly ? " · tenants" : ""}</span><span>${row.claims} claimed</span>${bar}</div>`;
  }).join("")}</div>`;
}

document.getElementById("promo-form")?.addEventListener("click", (event) => {
  const button = event.target instanceof Element ? event.target.closest(".seg button") : null;
  if (!button) return;
  const group = button.parentElement;
  group.querySelectorAll("button").forEach((b) => b.classList.toggle("active", b === button));
  if (button.dataset.audience) { planState.audience = button.dataset.audience; planState.tenantPolls = 0; }
  if (button.dataset.hours) planState.hours = Number(button.dataset.hours);
  if (button.dataset.start) {
    planState.start = button.dataset.start;
    document.getElementById("promo-starts-at")?.classList.toggle("hidden", planState.start !== "custom");
    if (planState.start === "custom") { document.getElementById("promo-starts-at")?.focus(); return; }
  }
  void loadPlan();
});
document.getElementById("promo-starts-at")?.addEventListener("change", () => void loadPlan());

function formatMbps(value) {
  if (value === null || value === undefined || !Number.isFinite(Number(value))) return "—";
  const rate = Number(value);
  return rate < 0.1 ? `${Math.round(rate * 1000)} Kbps` : `${rate.toFixed(rate >= 100 ? 0 : 1)} Mbps`;
}

function renderCapacityStatus() {
  const data = state.cache.capacityStatus || {};
  const message = document.getElementById("capacity-message");
  const summary = document.getElementById("capacity-summary");
  const checked = document.getElementById("capacity-checked");
  const ethernetBody = document.getElementById("capacity-ethernet-body");
  const queuesBody = document.getElementById("capacity-queues-body");
  const queueCount = document.getElementById("capacity-queue-count");
  if (!message || !summary || !ethernetBody || !queuesBody) return;
  checked.textContent = data.generatedAt ? `Checked ${fmtDate(data.generatedAt)}` : "";
  if (!data.configured || !data.connected) {
    message.className = "capacity-message empty-state";
    message.textContent = data.error || "RouterOS monitoring is not configured.";
    summary.innerHTML = "";
    ethernetBody.innerHTML = '<tr><td colspan="5" class="empty-state">Router link data is unavailable.</td></tr>';
    queuesBody.innerHTML = '<tr><td colspan="5" class="empty-state">Queue data is unavailable.</td></tr>';
    queueCount.textContent = "";
    return;
  }

  const wan = data.wan || {};
  const queueSummary = data.queueSummary || {};
  const linkMbps = Number(wan.rateMbps);
  const overcommitted = Number.isFinite(linkMbps) && linkMbps > 0 && (
    Number(queueSummary.guaranteedUploadMbps || 0) > linkMbps || Number(queueSummary.guaranteedDownloadMbps || 0) > linkMbps
  );
  message.className = `capacity-message ${overcommitted ? "warn" : "ok"}`;
  message.textContent = overcommitted
    ? "Active queue minimums exceed the negotiated ISP link capacity. During busy periods, the router cannot deliver every configured minimum at once."
    : "RouterOS is reachable. Queue minimums fit within the negotiated link rate at this snapshot.";
  summary.innerHTML = [
    ["ISP physical link", wan.rate || "Unknown", wan.status === "link-ok" ? "Link up" : (wan.status || "Unknown")],
    ["Download now", formatMbps(wan.rxMbps), "WAN receive"],
    ["Upload now", formatMbps(wan.txMbps), "WAN transmit"],
    ["Active queue minimums", `${formatMbps(queueSummary.guaranteedDownloadMbps)} ↓ · ${formatMbps(queueSummary.guaranteedUploadMbps)} ↑`, `${queueSummary.activeCount || 0} active queues`],
    ["Live PPPoE sessions", Array.isArray(data.pppoeSessions) ? data.pppoeSessions.length : "—", Array.isArray(data.pppoeSessions) ? "sampled from MikroTik" : "session list unavailable"]
  ].map(([label, value, detail]) => `<div class="capacity-stat"><span>${escapeHtml(label)}</span><strong>${escapeHtml(value)}</strong><em>${escapeHtml(detail)}</em></div>`).join("");

  const ports = data.ethernet || [];
  ethernetBody.innerHTML = ports.length ? ports.map((port) => {
    const up = port.status === "link-ok";
    const slow = up && Number(port.rateMbps) > 0 && Number(port.rateMbps) < 1000;
    const label = port.name === "ether1" ? "ISP uplink" : port.name;
    return `<tr class="${slow ? "capacity-slow" : ""}"><td>${escapeHtml(label)}</td><td><span class="capacity-link ${up ? "up" : "down"}">${up ? "Up" : escapeHtml(port.status || "Unknown")}</span></td><td>${escapeHtml(port.rate || "—")}${slow ? " · below 1 Gbps" : ""}</td><td>${port.fullDuplex === null ? "—" : port.fullDuplex ? "Full" : "Half"}</td><td>${escapeHtml(port.partnerAdvertising || "—")}</td></tr>`;
  }).join("") : '<tr><td colspan="5" class="empty-state">No Ethernet port data returned.</td></tr>';

  const queues = data.queues || [];
  queueCount.textContent = `${queues.length} active`;
  queuesBody.innerHTML = queues.length ? queues.map((queue) => `<tr>
    <td>${escapeHtml(queue.name)}</td><td>${escapeHtml(queue.target || "—")}</td>
    <td>${escapeHtml(queue.limitAt || "—")}</td><td>${escapeHtml(queue.maxLimit || "—")}</td>
    <td>${escapeHtml(queue.rate || "—")}</td>
  </tr>`).join("") : '<tr><td colspan="5" class="empty-state">No active dynamic queues returned.</td></tr>';
}

function renderCapacityHistory() {
  const history = state.cache.capacityHistory || {};
  const body = document.getElementById("capacity-history-body");
  const checked = document.getElementById("capacity-history-checked");
  if (!body) return;
  checked.textContent = history.generatedAt ? `Updated ${fmtDate(history.generatedAt)}` : "";
  document.querySelectorAll("[data-capacity-hours]").forEach((button) => {
    button.classList.toggle("active", Number(button.dataset.capacityHours) === state.capacityHours);
  });
  if (history.error) {
    body.innerHTML = `<tr><td colspan="8" class="empty-state">${escapeHtml(history.error)}</td></tr>`;
    return;
  }
  const rows = history.rows || [];
  if (!rows.length) {
    body.innerHTML = '<tr><td colspan="8" class="empty-state">No samples yet. Monitoring will build this history over time.</td></tr>';
    return;
  }
  const timeFormatter = new Intl.DateTimeFormat("en-KE", {
    timeZone: "Africa/Nairobi", weekday: "short", month: "short", day: "numeric", hour: "2-digit"
  });
  body.innerHTML = rows.map((row) => `<tr>
    <td>${escapeHtml(timeFormatter.format(new Date(row.hour)))}</td>
    <td>${escapeHtml(formatMbps(row.avgDownloadMbps))} / ${escapeHtml(formatMbps(row.peakDownloadMbps))}</td>
    <td>${escapeHtml(formatMbps(row.avgUploadMbps))} / ${escapeHtml(formatMbps(row.peakUploadMbps))}</td>
    <td>${Number(row.overcommittedSamples || 0)}</td>
    <td>${Number(row.unavailableSamples || 0)}</td>
    <td>${Number(row.slowPortSamples || 0)}</td>
    <td>${row.minPppoeSessions == null ? "—" : `${Number(row.minPppoeSessions)} / ${Number(row.maxPppoeSessions)}`}</td>
    <td>${row.minPppoeSessions == null ? "—" : Number(row.pppoeReconnects || 0)}</td>
  </tr>`).join("");
}

function renderIspProbes() {
  const data = state.cache.ispProbes;
  const panel = document.getElementById("isp-probe-panel");
  const body = document.getElementById("isp-probe-body");
  const summary = document.getElementById("isp-probe-summary");
  if (!panel || !body || !summary) return;
  // Older API without probes: keep the panel out of the way.
  panel.classList.toggle("hidden", !data || data.notAvailable);
  if (!data || data.notAvailable) return;
  if (data.error) {
    summary.textContent = "";
    body.innerHTML = `<tr><td colspan="4" class="empty-state">${escapeHtml(data.error)}</td></tr>`;
    return;
  }
  const linesEl = document.getElementById("isp-lines");
  if (linesEl) {
    linesEl.innerHTML = (data.lines || []).map((line) => {
      const l = line.latest || {};
      const speed = l.error ? `<span class="bad-text">${escapeHtml(l.error)}</span>` : `${escapeHtml(l.totalMbps ?? "?")} Mbps${l.linkMbps ? ` <small>(port ${escapeHtml(l.linkMbps)} Mbps)</small>` : ""}`;
      return `<div class="isp-line"><strong>${escapeHtml(line.label)}</strong><span>${escapeHtml(line.iface)}</span><span>Line ${speed}</span><span>This month: <strong>${escapeHtml(line.monthReceivedGb)} GB</strong> received</span></div>`;
    }).join("");
  }
  const setupEl = document.getElementById("router-setup");
  if (setupEl) {
    setupEl.innerHTML = (data.setup || []).map((check) =>
      `<span class="setup-check ${check.ok === true ? "ok" : check.ok === false ? "bad" : "unknown"}" title="${escapeHtml(check.detail)}">${check.ok === true ? "✓" : check.ok === false ? "✗" : "?"} ${escapeHtml(check.name)}: ${escapeHtml(check.detail)}</span>`
    ).join("");
  }
  const probes = data.probes || [];
  const eatHour = (at) => (new Date(at).getUTCHours() + 3) % 24;
  const avg = (rows) => rows.length ? Math.round(rows.reduce((sum, p) => sum + p.totalMbps, 0) / rows.length) : null;
  const measured = probes.filter((p) => p.totalMbps != null);
  const evening = avg(measured.filter((p) => eatHour(p.at) >= 19));
  const night = avg(measured.filter((p) => eatHour(p.at) < 6));
  summary.textContent = [
    data.fairShare?.limit ? `Fair queue ${data.fairShare.limit}` : "",
    evening != null ? `Evenings ${evening} Mbps` : "",
    night != null ? `Night ${night} Mbps` : ""
  ].filter(Boolean).join(" · ");
  body.innerHTML = probes.length
    ? probes.map((p) => p.error
      ? `<tr class="capacity-slow"><td>${escapeHtml(fmtDate(p.at))}</td><td colspan="3">Test failed: ${escapeHtml(p.error)}</td></tr>`
      : `<tr><td>${escapeHtml(fmtDate(p.at))}</td><td>${escapeHtml(p.probeMbps)} Mbps</td><td>${p.customerMbps == null ? "—" : `${escapeHtml(p.customerMbps)} Mbps`}</td><td><strong>${p.totalMbps == null ? "—" : `${escapeHtml(p.totalMbps)} Mbps`}</strong></td></tr>`).join("")
    : `<tr><td colspan="4" class="empty-state">${data.enabled ? "The first test runs at 7 pm." : "Line tests are off. Set CAPTYN_WIFI_ISP_PROBE=true to start them."}</td></tr>`;
}

async function loadIspProbes() {
  try {
    state.cache.ispProbes = await api(adminApi("/isp-probes"));
  } catch (error) {
    const message = error instanceof Error ? error.message : "Could not load line tests.";
    state.cache.ispProbes = /not found|404/i.test(message) ? { notAvailable: true } : { error: message };
  }
  renderIspProbes();
}

async function loadCapacityHistory() {
  void loadIspProbes();
  try {
    state.cache.capacityHistory = await api(adminApi(`/capacity-history?hours=${state.capacityHours}`));
  } catch (error) {
    state.cache.capacityHistory = { error: error instanceof Error ? error.message : "Could not load network history." };
  }
  renderCapacityHistory();
}

let capacityRefreshTimer = 0;
let capacityHistoryTimer = 0;
let capacityLoading = false;
async function loadCapacityStatus() {
  if (capacityLoading) return;
  capacityLoading = true;
  const refresh = document.getElementById("capacity-refresh");
  if (refresh) refresh.disabled = true;
  try {
    state.cache.capacityStatus = await api(endpoints.capacityStatus);
  } catch (error) {
    state.cache.capacityStatus = { configured: true, connected: false, error: error instanceof Error ? error.message : "Could not load router capacity." };
  }
  renderCapacityStatus();
  capacityLoading = false;
  if (refresh) refresh.disabled = false;
}

function renderNetworkStatus() {
  const diagnostics = state.cache.networkStatus || {};
  const items = diagnostics.pipeline || [];
  const html = items.length
    ? items.map((item) => `<div class="flow-item ${escapeHtml(item.state)}">
      <span class="flow-dot" aria-hidden="true"></span>
      <div><strong>${escapeHtml(item.label)}</strong><span>${escapeHtml(item.detail)}</span></div>
      <em>${escapeHtml(item.state)}</em>
    </div>`).join("")
    : '<div class="empty-state">No diagnostics loaded.</div>';
  document.querySelectorAll("#network-flow, #failure-points").forEach((element) => { element.innerHTML = html; });
  const generated = document.getElementById("network-status-generated");
  if (generated) generated.textContent = diagnostics.generatedAt ? `Checked ${fmtDate(diagnostics.generatedAt)}` : "";
}

// Weekly rewards: settings and tiers, this week's rewards, and this month's
// live ranking.
function tierRowHtml(tier = { name: "", maxRank: "", freeHours: 0 }) {
  return `<tr class="tier-row">
    <td><input data-tier="name" type="text" maxlength="24" value="${escapeHtml(tier.name)}" required /></td>
    <td><input data-tier="maxRank" type="number" min="1" max="500" value="${escapeHtml(tier.maxRank)}" required /></td>
    <td><input data-tier="freeHours" type="number" min="0" max="720" value="${escapeHtml(tier.freeHours)}" /></td>
    <td><button class="device-remove-btn" type="button" data-remove-tier>Remove</button></td>
  </tr>`;
}
function renderSellerRewards() {
  const data = state.cache.sellerRewards;
  if (!data) return;
  const { setting, configured, startedSelling = 0, paidLast30Days = {} } = data;
  const form = document.getElementById("seller-rewards-form");
  if (!form.contains(document.activeElement)) {
    document.getElementById("seller-rewards-enabled").checked = Boolean(setting.enabled);
    document.getElementById("seller-rewards-first-listing").value = setting.firstListingHours;
    document.getElementById("seller-rewards-hold").value = setting.firstListingHoldHours;
    document.getElementById("seller-rewards-first-sale").value = setting.firstSaleHours;
    document.getElementById("seller-rewards-weekly").value = setting.weeklyHours;
    document.getElementById("seller-rewards-weekly-sale").checked = Boolean(setting.weeklyNeedsSale);
    document.getElementById("seller-rewards-per-house").checked = Boolean(setting.onePerHouse);
    document.getElementById("seller-rewards-house-link").value = setting.houseLinkHours;
  }
  document.getElementById("seller-rewards-status").textContent = !configured ? "captyn.shop link not set up" : setting.enabled ? "On" : "Off";
  const paid = (kind) => Number(paidLast30Days[kind] || 0);
  document.getElementById("seller-rewards-numbers").textContent =
    `${startedSelling} started selling · last 30 days: ${paid("first_listing")} first listings, ${paid("first_sale")} first sales, ${paid("weekly")} active weeks rewarded`;
}
function renderLoyalty() {
  const data = state.cache.loyalty;
  if (!data) return;
  const { setting, month, standings = [], rounds = [] } = data;
  const form = document.getElementById("loyalty-form");
  if (!form.contains(document.activeElement)) {
    document.getElementById("loyalty-enabled").checked = Boolean(setting.enabled);
    document.getElementById("loyalty-claim-days").value = setting.claimDays;
    document.getElementById("loyalty-min-days").value = setting.minPaidDays;
    document.getElementById("loyalty-tiers").innerHTML = (setting.tiers || []).map((tier) => tierRowHtml(tier)).join("");
  }
  document.getElementById("loyalty-status").textContent = setting.enabled ? "On" : "Off";

  renderLoyaltyHealth(rounds);
  const round = rounds[0];
  const thisWeek = round && Date.now() - new Date(round.weekOf).getTime() < 7 * 24 * 3600 * 1000 ? round : null;
  const ranking = standings.length
    ? `<div class="table-wrap"><table class="loyalty-table"><thead><tr><th>#</th><th>Phone</th><th>Tier</th><th>Points</th><th>Spent</th><th>Paid days</th></tr></thead><tbody>${standings.map((row) => `<tr>
        <td>${row.rank}</td><td><span class="mono">${escapeHtml(row.phone)}</span></td><td>${escapeHtml(row.tier || "–")}</td>
        <td><strong>${row.score}</strong></td><td>${fmtMoney(row.spentKsh)}</td><td>${row.paidDays}</td></tr>`).join("")}</tbody></table></div>`
    : '<div class="empty-state">Nobody is ranked yet this month.</div>';
  const rankingFold = `<details class="loyalty-live"><summary>${escapeHtml(fmtMonth(month))} ranking · ${standings.length} ranked</summary>${ranking}</details>`;
  const box = document.getElementById("loyalty-round");
  if (!thisWeek) {
    box.innerHTML = `<div class="loyalty-head"><strong>Next pick Sunday</strong><button id="loyalty-pick" class="secondary" type="button">Pick this week now</button></div>${rankingFold}`;
    return;
  }
  const rewards = thisWeek.rewards || [];
  const claimed = rewards.filter((reward) => reward.status === "claimed").length;
  const scheduled = thisWeek.status === "scheduled";
  const head = scheduled
    ? `<strong>${rewards.length} customers · goes out ${escapeHtml(fmtWhen(thisWeek.releaseAt))}</strong>
       <span class="action-row"><button id="loyalty-release" type="button">Give out now</button><button id="loyalty-cancel" class="secondary" type="button">Cancel</button></span>`
    : `<strong>Out since ${escapeHtml(fmtWhen(thisWeek.releasedAt))} · ${claimed} of ${rewards.length} claimed</strong>`;
  const rewardRows = rewards.length
    ? `<div class="table-wrap"><table class="loyalty-table"><thead><tr><th>#</th><th>Phone</th><th>Tier</th><th>Points</th><th>${scheduled ? "" : "Picked"}</th></tr></thead><tbody>${rewards.map((reward) => `<tr>
        <td>${reward.rank}</td><td><span class="mono">${escapeHtml(reward.customerPhone)}</span></td><td>${escapeHtml(reward.tier)}</td><td><strong>${reward.points}</strong></td>
        <td>${scheduled ? `<button class="device-remove-btn" type="button" data-loyalty-remove="${escapeHtml(reward.customerPhone)}">Remove</button>` : escapeHtml(reward.choiceName || (reward.status === "available" ? "Not yet" : reward.status))}</td></tr>`).join("")}</tbody></table></div>`
    : '<div class="empty-state">Nobody qualified for this round.</div>';
  const tiers = [...new Set(rewards.map((reward) => reward.tier))].map((tier) => `${rewards.filter((r) => r.tier === tier).length} ${tier}`).join(" · ");
  box.innerHTML = `<div class="loyalty-head" data-round-id="${escapeHtml(thisWeek.id)}">${head}</div>
    <details class="loyalty-live"><summary>This week's list${tiers ? ` · ${escapeHtml(tiers)}` : ""}</summary>${rewardRows}</details>${rankingFold}`;
}

// How the weekly rewards are landing: claim rate now vs before, and whether
// anyone takes the package card -- the numbers that say what to change.
function renderLoyaltyHealth(rounds) {
  const box = document.getElementById("loyalty-health");
  if (!box) return;
  const out = rounds.filter((round) => round.status === "released" && (round.rewards || []).length);
  if (!out.length) { box.innerHTML = ""; return; }
  const rate = (list) => {
    const total = list.reduce((sum, round) => sum + round.rewards.length, 0);
    const claimed = list.reduce((sum, round) => sum + round.rewards.filter((r) => r.status === "claimed").length, 0);
    return total ? Math.round((claimed / total) * 100) : null;
  };
  // The newest round is still open for claims: judge the four before it.
  const settled = out.length > 1 ? out.slice(1) : out;
  const recent = rate(settled.slice(0, 4));
  const before = settled.length > 4 ? rate(settled.slice(4, 8)) : null;
  const claims = out.flatMap((round) => round.rewards.filter((r) => r.status === "claimed"));
  const packages = claims.filter((r) => r.choice && r.choice !== "free").length;
  const bars = [...settled].reverse().map((round) => {
    const pct = rate([round]) ?? 0;
    return `<i style="height:${Math.max(4, pct)}%" title="${escapeHtml(fmtDate(round.weekOf))}: ${pct}% claimed"></i>`;
  }).join("");
  const trend = recent !== null && before !== null ? `<em class="trend-pill ${recent >= before ? "positive" : "negative"}">${recent >= before ? "up" : "down"} from ${before}%</em>` : "";
  const notes = [];
  if (recent !== null && before !== null && recent < before - 15) notes.push("Fewer people claim than before: check the reward reaches them (SMS, portal card) or raise the free hours.");
  if (claims.length >= 10 && packages / claims.length < 0.1) notes.push(`Only ${packages} of ${claims.length} claims took the package card: most want free time.`);
  box.innerHTML = `<div class="health-row">
      <div class="plan-tile"><span>Claimed</span><strong>${recent ?? "–"}%</strong>${trend}</div>
      <div class="plan-tile spark"><span>Last ${settled.length} weeks</span><div class="spark-bars">${bars}</div></div>
      <div class="plan-tile"><span>Package card</span><strong>${packages} of ${claims.length}</strong><em>claims</em></div>
    </div>${notes.map((note) => `<p class="plan-insight">${escapeHtml(note)}</p>`).join("")}`;
}
function formatHours(seconds) {
  const hours = Math.round(Number(seconds || 0) / 3600);
  return hours % 24 === 0 && hours >= 24 ? `${hours / 24} day${hours === 24 ? "" : "s"}` : `${hours}h`;
}

// ---------- Analytics ----------
const analyticsState = { days: 30, data: null, loading: false };
const fmtCompact = (value) => {
  const n = Number(value || 0);
  return n >= 1000 ? `${(n / 1000).toFixed(n >= 10000 ? 0 : 1).replace(/\.0$/, "")}k` : String(Math.round(n));
};
function niceMax(value) {
  if (value <= 0) return 4;
  const step = Math.pow(10, Math.floor(Math.log10(value)));
  for (const m of [1, 2, 2.5, 5, 10]) if (m * step >= value) return m * step;
  return 10 * step;
}
const SVG_NS = "http://www.w3.org/2000/svg";
function svgEl(tag, attrs = {}) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [key, value] of Object.entries(attrs)) el.setAttribute(key, String(value));
  return el;
}
let chartTooltip = null;
function showTooltip(event, rows) {
  if (!chartTooltip) {
    chartTooltip = document.createElement("div");
    chartTooltip.className = "chart-tooltip";
    document.body.appendChild(chartTooltip);
  }
  chartTooltip.replaceChildren(...rows.map(([value, label, key]) => {
    const row = document.createElement("div");
    if (key) { const k = document.createElement("i"); k.className = key; row.appendChild(k); }
    const strong = document.createElement("strong"); strong.textContent = value;
    const span = document.createElement("span"); span.textContent = label;
    row.append(strong, span);
    return row;
  }));
  chartTooltip.classList.add("visible");
  const box = chartTooltip.getBoundingClientRect();
  const x = Math.min(window.innerWidth - box.width - 8, Math.max(8, event.clientX + 12));
  const y = Math.max(8, event.clientY - box.height - 12);
  chartTooltip.style.transform = `translate(${x}px, ${y}px)`;
}
function hideTooltip() { chartTooltip?.classList.remove("visible"); }

// Columns from one baseline (<= 24px, 4px rounded tops), an optional line on
// the same axis, recessive grid, selective x labels, per-column hover.
function renderColumnChart(container, { labels, values, line = null, xLabel, tip, marker = null }) {
  const width = Math.max(280, container.clientWidth || 600);
  const height = 230;
  const m = { top: 12, right: 10, bottom: 26, left: 44 };
  const plotW = width - m.left - m.right;
  const plotH = height - m.top - m.bottom;
  const yMax = niceMax(Math.max(...values, ...(line || []).filter((v) => v !== null), 0));
  const y = (v) => m.top + plotH - (v / yMax) * plotH;
  const band = plotW / values.length;
  const barW = Math.max(2, Math.min(24, band - 2));
  const svg = svgEl("svg", { viewBox: `0 0 ${width} ${height}`, width, height, role: "img" });
  for (let i = 0; i <= 4; i += 1) {
    const value = (yMax / 4) * i;
    svg.appendChild(svgEl("line", { x1: m.left, x2: width - m.right, y1: y(value), y2: y(value), class: "chart-grid" }));
    const label = svgEl("text", { x: m.left - 8, y: y(value) + 4, class: "chart-axis", "text-anchor": "end" });
    label.textContent = fmtCompact(value);
    svg.appendChild(label);
  }
  const every = Math.max(1, Math.ceil(values.length / Math.max(2, Math.floor(plotW / 56))));
  values.forEach((value, i) => {
    const cx = m.left + band * i + band / 2;
    const top = y(value);
    const h = m.top + plotH - top;
    if (value > 0) {
      const r = Math.min(4, h, barW / 2);
      const x0 = cx - barW / 2, x1 = cx + barW / 2, base = m.top + plotH;
      svg.appendChild(svgEl("path", { class: "chart-bar", d: `M${x0},${base} V${top + r} Q${x0},${top} ${x0 + r},${top} H${x1 - r} Q${x1},${top} ${x1},${top + r} V${base} Z` }));
    }
    if (marker?.(i)) {
      // Place a compact outage glyph just above each affected bar.
      const markerY = value > 0 ? Math.max(m.top + 14, top - 4) : m.top + 14;
      const outage = svgEl("text", {
        x: cx,
        y: markerY,
        class: "chart-outage-label",
        "text-anchor": "middle"
      });
      outage.textContent = "📉";
      svg.appendChild(outage);
    }
    if (i % every === 0) {
      const t = svgEl("text", { x: cx, y: height - 8, class: "chart-axis", "text-anchor": "middle" });
      t.textContent = xLabel(i);
      svg.appendChild(t);
    }
  });
  if (line) {
    const points = line.map((v, i) => (v === null ? null : `${m.left + band * i + band / 2},${y(v)}`)).filter(Boolean);
    if (points.length > 1) svg.appendChild(svgEl("polyline", { points: points.join(" "), class: "chart-line" }));
  }
  values.forEach((_value, i) => {
    const hit = svgEl("rect", { x: m.left + band * i, y: m.top, width: band, height: plotH, class: "chart-hit", tabindex: 0 });
    const show = (event) => {
      hit.classList.add("hover");
      const rect = hit.getBoundingClientRect();
      showTooltip(event.clientX ? event : { clientX: rect.left + rect.width / 2, clientY: rect.top + 20 }, tip(i));
    };
    hit.addEventListener("pointermove", show);
    hit.addEventListener("focus", show);
    hit.addEventListener("pointerleave", () => { hit.classList.remove("hover"); hideTooltip(); });
    hit.addEventListener("blur", () => { hit.classList.remove("hover"); hideTooltip(); });
    svg.appendChild(hit);
  });
  container.replaceChildren(svg);
}

// Horizontal bars, value at the tip; past 8 rows the rest fold into "Other".
function renderHBarChart(container, rows) {
  const top = rows.slice(0, 8);
  const rest = rows.slice(8);
  if (rest.length) top.push({ name: `Other (${rest.length})`, ksh: rest.reduce((a, r) => a + r.ksh, 0), payments: rest.reduce((a, r) => a + r.payments, 0) });
  const max = Math.max(1, ...top.map((row) => row.ksh));
  container.replaceChildren(...top.map((row) => {
    const item = document.createElement("div");
    item.className = "hbar-row";
    item.tabIndex = 0;
    const name = document.createElement("span"); name.className = "hbar-name"; name.textContent = row.name;
    const track = document.createElement("span"); track.className = "hbar-track";
    const bar = document.createElement("i"); bar.className = "hbar-bar"; bar.style.width = `${Math.max(1, (row.ksh / max) * 100)}%`;
    const value = document.createElement("span"); value.className = "hbar-value"; value.textContent = fmtMoney(row.ksh);
    track.append(bar, value);
    item.append(name, track);
    const show = (event) => showTooltip(event.clientX ? event : (() => { const r = item.getBoundingClientRect(); return { clientX: r.left + r.width / 2, clientY: r.top }; })(), [[fmtMoney(row.ksh), row.name], [String(row.payments), "payments"]]);
    item.addEventListener("pointermove", show);
    item.addEventListener("focus", show);
    item.addEventListener("pointerleave", hideTooltip);
    item.addEventListener("blur", hideTooltip);
    return item;
  }));
  if (!top.length) container.innerHTML = '<div class="empty-state">No sales in this range.</div>';
}

async function loadAnalytics(days = analyticsState.days) {
  analyticsState.days = days;
  document.querySelectorAll(".range-btn").forEach((b) => b.classList.toggle("active", b.dataset.range === String(days)));
  const panel = document.querySelector('[data-page-panel="analytics"]');
  panel?.classList.add("refreshing");
  try {
    analyticsState.data = await api(adminApi(`/analytics?days=${days}`));
    renderAnalytics();
  } catch (error) {
    document.getElementById("analytics-numbers").textContent = error instanceof Error ? error.message : "Analytics unavailable";
  } finally {
    panel?.classList.remove("refreshing");
  }
}

function renderAnalytics() {
  const data = analyticsState.data;
  if (!data) return;
  const daily = data.daily || [];
  const total = daily.reduce((a, d) => a + d.ksh, 0);
  const payments = daily.reduce((a, d) => a + d.payments, 0);
  const c = data.customers || {};
  const busiest = [...(data.hours || [])].sort((a, b) => b.payments - a.payments)[0];
  const metrics = state.summary?.metrics || {};
  const numbers = [
    [fmtMoney(total), data.allTime ? `all time (${data.days} days)` : `in ${data.days} days`],
    [String(payments), "payments"],
    [String(c.payers ?? 0), `customers · ${c.returning ?? 0} returning · ${c.newPayers ?? 0} new`],
    [fmtMoney(c.payers ? Math.round(c.ksh / c.payers) : 0), "per customer"],
    [busiest && busiest.payments ? `${String(busiest.hour).padStart(2, "0")}:00` : "–", "busiest hour"],
    [metrics.projectedMonthKsh === undefined ? "–" : `~${fmtMoney(metrics.projectedMonthKsh)}`, "on pace this month"]
  ];
  document.getElementById("analytics-numbers").replaceChildren(...numbers.map(([value, label]) => {
    const div = document.createElement("div");
    const strong = document.createElement("strong"); strong.textContent = value;
    const span = document.createElement("span"); span.textContent = label;
    div.append(strong, span);
    return div;
  }));

  const avg = daily.map((_d, i) => (i < 6 ? null : Math.round(daily.slice(i - 6, i + 1).reduce((a, d) => a + d.ksh, 0) / 7)));
  const dayLabel = (key, opts) => new Date(`${key}T00:00:00Z`).toLocaleDateString("en-GB", { timeZone: "UTC", ...opts });
  renderColumnChart(document.getElementById("chart-daily"), {
    labels: daily.map((d) => d.day),
    values: daily.map((d) => d.ksh),
    line: avg,
    marker: (i) => (Number(daily[i].outageSeconds) || 0) > 2 * 60 * 60,
    xLabel: (i) => dayLabel(daily[i].day, { day: "numeric", month: "short" }),
    tip: (i) => [
      [fmtMoney(daily[i].ksh), dayLabel(daily[i].day, { weekday: "short", day: "numeric", month: "short" }), "key-bar"],
      ...(avg[i] === null ? [] : [[fmtMoney(avg[i]), "7-day average", "key-line"]]),
      ...((Number(daily[i].outageSeconds) || 0) > 2 * 60 * 60 ? [[`${(daily[i].outageSeconds / 3600).toFixed(1)} hours`, "recorded outage"]] : []),
      [`${daily[i].payments}`, `payments · ${daily[i].payers} customers`]
    ]
  });
  const hours = data.hours || [];
  renderColumnChart(document.getElementById("chart-hours"), {
    labels: hours.map((h) => h.hour),
    values: hours.map((h) => h.payments),
    xLabel: (i) => String(hours[i].hour).padStart(2, "0"),
    tip: (i) => [[`${hours[i].payments} payments`, `${String(hours[i].hour).padStart(2, "0")}:00–${String(hours[i].hour).padStart(2, "0")}:59`], [fmtMoney(hours[i].ksh), "taken"]]
  });
  renderHBarChart(document.getElementById("chart-plans"), data.plans || []);
  const funnelRows = data.funnel || [];
  document.getElementById("table-funnel").innerHTML = funnelRows.length
    ? `<table><thead><tr><th>Package</th><th>Seen</th><th>Picked</th><th>Upgrade picks</th><th>Pay started</th><th>Prompt sent</th><th>Prompt failed</th><th>Cancelled</th><th>Paid sessions</th></tr></thead><tbody>${funnelRows.map((row) => `<tr><td>${escapeHtml(row.name)}</td><td>${row.views}</td><td>${row.selected}</td><td>${row.upgrades}</td><td>${row.checkouts}</td><td>${row.prompts}</td><td>${row.failures}</td><td>${row.cancelled}</td><td>${row.purchases}</td></tr>`).join("")}</tbody></table>`
    : '<p class="empty-state">No package funnel activity in this date range yet.</p>';
  const upgradePaths = data.upgradePaths || [];
  document.getElementById("table-upgrade-paths").innerHTML = upgradePaths.length
    ? `<table><thead><tr><th>From</th><th>Picked</th><th>Sessions</th></tr></thead><tbody>${upgradePaths.map((row) => `<tr><td>${escapeHtml(row.fromName || "Package")}</td><td>${escapeHtml(row.toName || "Package")}</td><td>${row.sessions}</td></tr>`).join("")}</tbody></table>`
    : '<p class="empty-state">No upgrade choices in this date range yet.</p>';
  document.getElementById("table-daily").innerHTML = `<table><thead><tr><th>Day</th><th>KSh</th><th>Payments</th><th>Customers</th></tr></thead><tbody>${[...daily].reverse().map((d) => {
    const outageSeconds = Number(d.outageSeconds) || 0;
    const outageMarker = outageSeconds > 2 * 60 * 60
      ? `<span class="outage-day-marker" title="${escapeHtml(`${(outageSeconds / 3600).toFixed(1)} hours of recorded outage`)}" aria-label="${escapeHtml(`${(outageSeconds / 3600).toFixed(1)} hours outage`)}">OUTAGE</span>`
      : "";
    return `<tr><td><span class="daily-day-cell">${outageMarker}${escapeHtml(dayLabel(d.day, { weekday: "short", day: "numeric", month: "short" }))}</span></td><td>${fmtMoney(d.ksh)}</td><td>${d.payments}</td><td>${d.payers}</td></tr>`;
  }).join("")}</tbody></table>`;
}

document.querySelector(".range-row")?.addEventListener("click", (event) => {
  const button = event.target instanceof Element ? event.target.closest(".range-btn") : null;
  if (button) void loadAnalytics(button.dataset.range === "all" ? "all" : Number(button.dataset.range));
});
let analyticsResizeTimer = 0;
window.addEventListener("resize", () => {
  clearTimeout(analyticsResizeTimer);
  analyticsResizeTimer = window.setTimeout(() => { if (state.activePage === "analytics") renderAnalytics(); }, 150);
});

function renderAll() {
  renderSiteOptions();
  renderVoucherPlanOptions();
  renderBulkVoucherPlanOptions();
  renderPlanCards();
  renderNetworkStatus();
  renderCapacityStatus();
  renderCapacityHistory();
  renderGovernorStatus();
  renderDynamicPlanStatus();
  renderOutageCredits();
  renderPromo();
  renderLoyalty();
  renderSellerRewards();
  renderVouchers();

  const payments = state.cache.payments || [];
  const entitlements = state.cache.entitlements || [];

  renderRows("overview-payments", payments.slice(0, 5), (item) => [
    `<span class="mono">${escapeHtml(item.sourceReference)}</span>`,
    escapeHtml(item.plan?.name),
    status(item.status),
    fmtMoney(item.amountKsh)
  ], 4);

  renderAccessRows("overview-access", entitlements.slice(0, 5), true);

  const pppoeAccounts = state.cache.pppoeAccounts || [];
  const pppoePlans = (state.cache.plans || []).filter((plan) => plan.pppoeEnabled);
  document.getElementById("pppoe-plans-count").textContent = `${pppoePlans.length} plans`;
  renderRows("pppoe-plans", pppoePlans.sort((a, b) => Number(a.priceKsh) - Number(b.priceKsh)), (plan) => [
    escapeHtml(plan.name), fmtMoney(plan.priceKsh), pppoeRateLabel(plan.rateLimit),
    plan.enabled ? status("published") : status("disabled"),
    `<button class="secondary" type="button" data-edit-plan="${escapeHtml(plan.id)}">Edit</button>`
  ], 5);
  const cashPlans = pppoePlans.filter((plan) => plan.enabled && Number(plan.priceKsh) > 0 && Number(plan.durationSeconds) >= 28 * 24 * 60 * 60);
  const cashSiteIds = new Set(cashPlans.map((plan) => plan.site?.id).filter(Boolean));
  const cashSites = (state.cache.sites || []).filter((site) => cashSiteIds.has(site.id));
  const currentSiteId = pppoeCashSite?.value || "";
  if (pppoeCashSite) {
    pppoeCashSite.innerHTML = cashSites.length
      ? `<option value="">Choose an area</option>${cashSites.map((site) => `<option value="${escapeHtml(site.id)}">${escapeHtml(site.name)}</option>`).join("")}`
      : '<option value="">No available plans</option>';
    if (cashSites.some((site) => site.id === currentSiteId)) pppoeCashSite.value = currentSiteId;
    else if (cashSites.length === 1) pppoeCashSite.value = cashSites[0].id;
    pppoeCashSite.disabled = cashSites.length <= 1;
    if (pppoeCashSiteField) {
      pppoeCashSiteField.classList.remove("hidden");
      const hint = pppoeCashSiteField.querySelector(".field-hint");
      if (hint) hint.textContent = cashSites.length === 1 ? "Only area with available plans." : "Choose where the router is connected.";
    }
  }
  function renderCashPlanOptions(preferredPlanId = "") {
    if (!pppoeCashPlan) return;
    const siteId = pppoeCashSite?.value || "";
    const areaPlans = cashPlans.filter((plan) => plan.site?.id === siteId);
    pppoeCashPlan.innerHTML = siteId
      ? `<option value="">Choose a plan</option>${areaPlans.map((plan) => `<option value="${escapeHtml(plan.id)}">${escapeHtml(plan.name)} · ${fmtMoney(plan.priceKsh)}</option>`).join("")}`
      : '<option value="">Choose an area first</option>';
    pppoeCashPlan.disabled = areaPlans.length === 0;
    if (areaPlans.some((plan) => plan.id === preferredPlanId)) pppoeCashPlan.value = preferredPlanId;
  }
  renderCashPlanOptions(pppoeCashPlan?.value || "");
  if (typeof renderPppoeCashPrice === "function") renderPppoeCashPrice();
  syncPppoeCashSubmit();
  const activePppoe = pppoeAccounts.filter((account) => account.status === "active" && new Date(account.expiresAt).getTime() > Date.now()).length;
  const pppoeSummary = document.getElementById("pppoe-summary");
  if (pppoeSummary) pppoeSummary.textContent = `${activePppoe} active · ${pppoeAccounts.length} total`;
  renderRows("pppoe-accounts", pppoeAccounts, (account) => [
    `<span class="mono">${escapeHtml(account.customerPhone)}</span>`,
    `<span class="mono">${escapeHtml(account.username)}</span>`,
    escapeHtml(account.site?.name),
    `${escapeHtml(account.plan?.name)} · ${fmtMoney(account.plan?.priceKsh)}`,
    status(account.status === "active" && new Date(account.expiresAt).getTime() <= Date.now() ? "expired" : account.status),
    fmtDate(account.startsAt),
    `${fmtDate(account.expiresAt)}${pppoeAddedPill(account.extensions)}`,
    escapeHtml(account._count?.subscriptions ?? 0),
    `<button class="secondary compact-btn" type="button" data-pppoe-extend="${escapeHtml(account.id)}">Add days</button>`
  ], 9);

  renderRows("sites", state.cache.sites || [], (item) => [
    escapeHtml(item.name),
    `<span class="mono">${escapeHtml(item.externalId)}</span>`,
    escapeHtml(item.source),
    escapeHtml(item._count?.plans ?? 0),
    escapeHtml(item._count?.intents ?? 0),
    escapeHtml(item._count?.entitlements ?? 0),
    fmtDate(item.updatedAt)
  ], 7);

  renderRows("plans", state.cache.plans || [], (item) => [
    escapeHtml(item.name),
    escapeHtml(item.site?.name),
    shortDuration(item.durationSeconds),
    fmtMoney(item.priceKsh),
    planCategory(item) === "limited" ? status("limited") : status("standard"),
    item.pppoeEnabled ? pppoeRateLabel(item.rateLimit) : friendlyRate(item.rateLimit),
    item.pppoeEnabled ? status("yes") : "-",
    escapeHtml(item.deviceLimit),
    item.enabled ? status("published") : status("disabled"),
    `<span class="action-row"><button class="secondary" type="button" data-edit-plan="${escapeHtml(item.id)}">Edit</button>${item.enabled ? '<a class="button-link secondary" href="/wifi/" target="_blank" rel="noreferrer">View</a>' : ""}</span>`
  ], 10);

  renderRows("payments", payments, (item) => [
    `<span class="mono">${escapeHtml(item.sourceReference)}</span>`,
    escapeHtml(item.site?.name),
    escapeHtml(item.plan?.name),
    escapeHtml(item.customerPhone),
    status(item.status),
    fmtMoney(item.amountKsh),
    fmtDate(item.createdAt)
  ], 7);

  // Everyone with access, plus records that ended in the last 3 hours (the
  // API already filters this way; kept here too for an older API).
  const cutoff = Date.now() - 3 * 60 * 60 * 1000;
  renderAccessRows("entitlements", entitlements.filter((item) => new Date(item.expiresAt).getTime() > cutoff || item.outagePausedAt || item.promoPausedAt));
  renderAccessDetail();

  renderRows("projections", state.cache.projections || [], (item) => [
    `<span class="mono">${escapeHtml(item.username)}</span>`,
    escapeHtml(item.entitlement?.site?.name),
    escapeHtml(item.entitlement?.plan?.name),
    status(item.status),
    `<span class="mono">${escapeHtml((item.checkItems || []).length)}</span>`,
    `<span class="mono">${escapeHtml((item.replyItems || []).length)}</span>`,
    fmtDate(item.updatedAt),
    escapeHtml(item.lastError)
  ], 8);

  renderRows("accounting", state.cache.accounting || [], (item) => [
    `<span class="mono">${escapeHtml(item.username)}</span>`,
    `<span class="mono">${escapeHtml(item.acctSessionId)}</span>`,
    escapeHtml(item.callingStationId),
    escapeHtml(item.nasIdentifier || item.nasIpAddress),
    escapeHtml(item.framedIpAddress),
    escapeHtml(item.acctSessionTimeSeconds),
    `${escapeHtml(item.inputOctets || 0)} / ${escapeHtml(item.outputOctets || 0)}`,
    fmtDate(item.updatedAt)
  ], 8);
}

document.getElementById("pppoe-new-plan")?.addEventListener("click", () => {
  newPlan();
  planPppoeInput.checked = true;
  planDurationValueInput.value = "30";
  planDurationUnitSelect.value = "days";
  planDevicesInput.value = "1";
  planMaxDevicesSelect.value = "1";
});

function syncPppoeCashSubmit() {
  if (pppoeCashSubmit) pppoeCashSubmit.disabled = pppoeCashSubmitting || !pppoeCashPhone?.value.trim() || !pppoeCashPlan?.value;
}

pppoeCashSite?.addEventListener("change", () => {
  if (!pppoeCashPlan) return;
  pppoeCashPlan.value = "";
  const siteId = pppoeCashSite.value;
  const availablePlans = ((state.cache.plans || []).filter((plan) => plan.pppoeEnabled && plan.enabled && Number(plan.priceKsh) > 0 && Number(plan.durationSeconds) >= 28 * 24 * 60 * 60)).filter((plan) => plan.site?.id === siteId);
  pppoeCashPlan.innerHTML = siteId
    ? `<option value="">Choose a plan</option>${availablePlans.map((plan) => `<option value="${escapeHtml(plan.id)}">${escapeHtml(plan.name)} · ${fmtMoney(plan.priceKsh)}</option>`).join("")}`
    : '<option value="">Choose an area first</option>';
  pppoeCashPlan.disabled = availablePlans.length === 0;
  syncPppoeCashSubmit();
});
pppoeCashPlan?.addEventListener("change", syncPppoeCashSubmit);
pppoeCashPhone?.addEventListener("input", syncPppoeCashSubmit);

pppoeCashForm?.addEventListener("submit", async (event) => {
  event.preventDefault();
  const phone = pppoeCashPhone?.value.trim() || "";
  const planId = pppoeCashPlan?.value || "";
  const plan = (state.cache.plans || []).find((candidate) => candidate.id === planId);
  if (!plan) {
    setInlineStatus(pppoeCashStatus, "Choose an area and an available plan.", "pppoe-cash-status error");
    return;
  }
  if (!window.confirm(`Record KSh ${Number(plan.priceKsh).toLocaleString()} received from ${phone} for ${plan.name}, then create their router login?`)) return;
  pppoeCashSubmitting = true;
  syncPppoeCashSubmit();
  pppoeCashResult?.classList.add("hidden");
  setInlineStatus(pppoeCashStatus, "Saving cash sale and creating login…", "pppoe-cash-status");
  try {
    const days = Number(document.getElementById("pppoe-cash-days")?.value || 30);
    const result = await writeApi(adminApi("/pppoe-accounts/cash"), "POST", { phone, planId, days });
    const account = result.account;
    if (pppoeCashResult) {
      pppoeCashResult.innerHTML = `<div class="pppoe-issued-head"><div><div><h3>Router login created</h3><p>Share these details with the customer now. The password is shown only once.</p></div></div><span class="pppoe-one-time">Save before closing</span></div><div class="pppoe-issued-credentials"><div><span>Username</span><code>${escapeHtml(account.username)}</code></div><div><span>Password</span><code>${escapeHtml(account.password)}</code></div></div><p class="pppoe-issued-meta">${escapeHtml(account.planName)} · Expires ${escapeHtml(fmtDate(account.expiresAt))}</p>`;
      pppoeCashResult.classList.remove("hidden");
    }
    pppoeCashPhone.value = "";
    pppoeCashPlan.value = "";
    setInlineStatus(pppoeCashStatus, "Cash sale recorded successfully.", "pppoe-cash-status success");
    await loadDashboard();
  } catch (error) {
    setInlineStatus(pppoeCashStatus, error instanceof Error ? error.message : "Could not create router login.", "pppoe-cash-status error");
  } finally {
    pppoeCashSubmitting = false;
    syncPppoeCashSubmit();
  }
});

document.getElementById("speed-color-save")?.addEventListener("click", () => void saveSpeedColorSettings());

async function loadDashboard() {
  setAuthError("");
  refreshBtn.disabled = true;
  try {
    const [summary, sites, plans, speedColors, payments, entitlements, pppoeAccounts, projections, accounting, networkStatus, governorStatus, dynamicPlanStatus, outageCredits, promo, loyalty, sellerRewards, promoHistory] = await Promise.all([
      api(adminApi("/summary")),
      api(endpoints.sites),
      api(endpoints.plans),
      api(endpoints.speedColors).catch(() => DEFAULT_SPEED_COLOR_TIERS),
      api(endpoints.payments),
      api(endpoints.entitlements),
      api(endpoints.pppoeAccounts),
      api(endpoints.projections),
      api(endpoints.accounting),
      api(endpoints.networkStatus),
      api(endpoints.governorStatus),
      api(endpoints.dynamicPlanStatus),
      api(endpoints.outageCredits),
      api(endpoints.promo),
      // Optional: the dashboard still loads if this one call fails.
      api(endpoints.loyalty).catch(() => null),
      api(endpoints.sellerRewards).catch(() => null),
      api(endpoints.promoHistory).catch(() => [])
    ]);
    state.cache = { sites, plans, speedColors, payments, entitlements, pppoeAccounts, projections, accounting, networkStatus, governorStatus, dynamicPlanStatus, outageCredits, promo, loyalty, sellerRewards, promoHistory };
    renderSummary(summary);
    renderAll();
    renderSpeedColorEditor();
    authPanel.classList.add("hidden");
    dashboard.classList.remove("hidden");
    finishBoot();
    setPage(state.activePage);
  } catch (error) {
    dashboard.classList.add("hidden");
    authPanel.classList.remove("hidden");
    finishBoot();
    setAuthError(error instanceof Error ? error.message : "Unable to open admin.");
  } finally {
    refreshBtn.disabled = false;
  }
}

function setPage(page) {
  state.activePage = page || "overview";
  if (state.activePage === "analytics") void loadAnalytics();
  clearInterval(capacityRefreshTimer);
  clearInterval(capacityHistoryTimer);
  if (state.activePage === "trace") void loadTraceAlerts();
  if (state.activePage === "payments") void loadAttention();
  if (state.activePage === "capacity") {
    void loadCapacityStatus();
    void loadCapacityHistory();
    capacityRefreshTimer = window.setInterval(() => { if (state.activePage === "capacity") void loadCapacityStatus(); }, 15000);
    capacityHistoryTimer = window.setInterval(() => { if (state.activePage === "capacity") void loadCapacityHistory(); }, 5 * 60 * 1000);
  }
  // The overview metric cards only belong on Overview; the sidebar carries
  // the at-a-glance status everywhere else.
  document.body.dataset.page = state.activePage;
  document.querySelectorAll(".nav-item").forEach((button) => button.classList.toggle("active", button.dataset.page === state.activePage));
  document.querySelectorAll("[data-page-panel]").forEach((panel) => panel.classList.toggle("hidden", panel.dataset.pagePanel !== state.activePage));
}

function resetPlanForm() {
  state.editingPlanId = "";
  planIdInput.value = "";
  planForm.reset();
  planDurationUnitSelect.value = "hours";
  planDevicesInput.value = "1";
  planMaxDevicesSelect.value = "3";
  planCategorySelect.value = "standard";
  planDownloadInput.value = "";
  planUploadInput.value = "";
  planEnabledInput.checked = true;
  planPppoeInput.checked = false;
  planFeaturedInput.checked = false;
  planManualPricingInput.checked = false;
  planSubmit.textContent = "Save package";
  planCancel.classList.add("hidden");
  setInlineStatus(planStatus, "");
  renderSiteOptions();
}

// Package cards show captyn_dynamic mirrors, which the engine regenerates
// from their captyn_admin baseline every rotation. Edit/delete the baseline
// -- editing the mirror's tier-scaled values reverted within the hour.
function editablePlan(planId) {
  const plans = state.cache.plans || [];
  const plan = plans.find((item) => item.id === planId);
  if (plan?.source === "captyn_dynamic" && plan.externalPackageId) {
    return plans.find((item) => item.id === plan.externalPackageId) || plan;
  }
  return plan;
}

function editPlan(planId) {
  const plan = editablePlan(planId);
  if (!plan) return;
  const duration = durationParts(plan.durationSeconds);
  state.editingPlanId = plan.id;
  planIdInput.value = plan.id;
  planSiteSelect.value = plan.siteId;
  planNameInput.value = plan.name || "";
  planDurationValueInput.value = String(duration.value);
  planDurationUnitSelect.value = duration.unit;
  planPriceInput.value = String(plan.priceKsh || 0);
  planCategorySelect.value = planCategory(plan);
  const rate = parseRateLimit(plan.rateLimit);
  planDownloadInput.value = rate.download;
  planUploadInput.value = rate.upload;
  planDevicesInput.value = String(plan.deviceLimit || 1);
  planMaxDevicesSelect.value = String(plan.maxDevices || 3);
  planEnabledInput.checked = Boolean(plan.enabled);
  planPppoeInput.checked = Boolean(plan.pppoeEnabled);
  planFeaturedInput.checked = Boolean(plan.featured);
  planManualPricingInput.checked = Boolean(plan.manualPricing);
  planSubmit.textContent = "Update package";
  planCancel.classList.remove("hidden");
  setInlineStatus(planStatus, "Editing", "warn");
  setPage("setup");
  window.scrollTo({ top: dashboard.offsetTop, behavior: "smooth" });
}

function newPlan() {
  resetPlanForm();
  setPage("setup");
  window.scrollTo({ top: dashboard.offsetTop, behavior: "smooth" });
  planNameInput.focus();
}

async function deletePlan(planId) {
  const plan = editablePlan(planId);
  if (!plan) return;
  if (!window.confirm(`Delete "${plan.name}"? This can't be undone.`)) return;
  try {
    await api(adminApi(`/plans/${encodeURIComponent(plan.id)}`), { method: "DELETE" });
    if (state.editingPlanId === plan.id) resetPlanForm();
    await loadDashboard();
  } catch (error) {
    // The API returns a 409 with a clear message when a package has real
    // payment/access history (WifiPaymentIntent/WifiEntitlement are
    // onDelete: Restrict, on purpose -- deleting it out from under real
    // history would be a correctness bug). Surface that instead of a
    // generic failure.
    window.alert(error instanceof Error ? error.message : "Unable to delete package.");
  }
}

async function selectAccess(entitlementId, preserveMessage = false) {
  if (!entitlementId) return;
  if (state.selectedEntitlementId !== entitlementId || !preserveMessage) state.accessActionMessage = "";
  state.selectedEntitlementId = entitlementId;
  state.accessDetail = null;
  renderAll();
  setPage("access");
  try {
    state.accessDetail = await api(adminApi(`/entitlements/${encodeURIComponent(entitlementId)}`));
    renderAll();
    accessDetailPanel?.scrollIntoView({ behavior: "smooth", block: "start" });
  } catch (error) {
    accessDetailPanel?.classList.remove("hidden");
    accessDetailBody.innerHTML = `<div class="empty-state">${escapeHtml(error instanceof Error ? error.message : "Unable to load access detail.")}</div>`;
  }
}

function routerActionMessage(router) {
  if (!router) return "Saved. Router session was not checked.";
  if (router.error) return `Saved, but router kick failed: ${router.error}`;
  if (router.skippedReason) return `Saved. ${router.skippedReason}`;
  if (router.attempted && router.removed > 0) return `Saved. Router session kicked (${router.removed}). Customer will reauthenticate with new settings.`;
  if (router.attempted) return "Saved. No active router session was found to kick.";
  return "Saved.";
}

async function runAccessAction(action) {
  if (!state.selectedEntitlementId) return;
  if (action === "expire" && !window.confirm("Expire this access now and remove its RADIUS login rows?")) return;
  if (action === "suspend" && !window.confirm("Suspend this access and remove its RADIUS login rows?")) return;
  const statusEl = document.getElementById("access-action-status");
  if (statusEl) {
    statusEl.textContent = "Working";
    statusEl.className = "inline-status";
  }
  const body = { action };
  if (action === "extend") {
    const seconds = Number(document.getElementById("access-extension-seconds")?.value || 0);
    if (!seconds) return;
    body.extensionSeconds = seconds;
  }
  if (action === "update_limits") {
    const rateLimit = composeRateLimit(
      document.getElementById("access-download")?.value,
      document.getElementById("access-upload")?.value
    );
    body.rateLimit = rateLimit || null;
    body.deviceLimit = Number(document.getElementById("access-devices")?.value || 1);
  }
  try {
    const result = await writeApi(adminApi(`/entitlements/${encodeURIComponent(state.selectedEntitlementId)}/actions`), "POST", body);
    state.accessActionMessage = routerActionMessage(result?.router);
    if (statusEl) {
      statusEl.textContent = state.accessActionMessage;
      statusEl.className = result?.router?.error ? "inline-status bad" : "inline-status ok";
    }
    await loadDashboard();
    await selectAccess(state.selectedEntitlementId, true);
  } catch (error) {
    if (statusEl) {
      statusEl.textContent = error instanceof Error ? error.message : "Action failed";
      statusEl.className = "inline-status bad";
    }
  }
}

loginForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  setAuthError("");
  loginSubmit.disabled = true;
  loginSubmit.textContent = "Signing in";
  try {
    const credentials = {
      email: emailInput.value.trim(),
      password: passwordInput.value,
      twoFactorCode: twoFactorInput.value.trim(),
      backupCode: twoFactorInput.value.trim(),
      trustedDeviceToken: state.trustedDeviceToken,
      trustDevice: trustedDeviceInput.checked
    };
    const result = await login(credentials);
    storeAdminSession(result);
    passwordInput.value = "";
    twoFactorInput.value = "";
    await loadDashboard();
  } catch (error) {
    setAuthError(error instanceof Error ? error.message : "Unable to sign in.");
    if (error && typeof error === "object" && error.code === "TWO_FACTOR_REQUIRED") twoFactorInput.focus();
  } finally {
    loginSubmit.disabled = false;
    loginSubmit.textContent = "Sign in";
  }
});

siteForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  siteSubmit.disabled = true;
  setInlineStatus(siteStatus, "Saving");
  try {
    await writeApi(adminApi("/sites"), "POST", { name: siteNameInput.value.trim(), externalId: siteExternalIdInput.value.trim() });
    siteForm.reset();
    setInlineStatus(siteStatus, "Saved", "ok");
    await loadDashboard();
  } catch (error) {
    setInlineStatus(siteStatus, error instanceof Error ? error.message : "Failed", "bad");
  } finally {
    siteSubmit.disabled = false;
  }
});

planForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  planSubmit.disabled = true;
  setInlineStatus(planStatus, "Saving");
  // Grab the selected file now -- resetPlanForm() calls planForm.reset(),
  // which clears the file input, so reading it after the save would always
  // see nothing.
  const imageFile = planImageInput.files && planImageInput.files[0] ? planImageInput.files[0] : null;
  try {
    const body = {
      siteId: planSiteSelect.value,
      name: planNameInput.value.trim(),
      durationSeconds: durationSeconds(planDurationValueInput.value, planDurationUnitSelect.value),
      priceKsh: Number(planPriceInput.value || 0),
      category: planCategorySelect.value,
      rateLimit: composeRateLimit(planDownloadInput.value, planUploadInput.value),
      pppoeEnabled: planPppoeInput.checked,
      deviceLimit: Number(planDevicesInput.value || 1),
      maxDevices: Math.max(Number(planDevicesInput.value || 1), Number(planMaxDevicesSelect.value || 3)),
      enabled: planEnabledInput.checked,
      featured: planFeaturedInput.checked,
      manualPricing: planManualPricingInput.checked
    };
    let planId = state.editingPlanId;
    if (planId) {
      await writeApi(adminApi(`/plans/${encodeURIComponent(planId)}`), "PATCH", body);
    } else {
      const created = await writeApi(adminApi("/plans"), "POST", body);
      planId = created.id;
    }
    if (imageFile) {
      const formData = new FormData();
      formData.append("image", imageFile);
      // api() only injects the auth header, it doesn't force a JSON
      // Content-Type -- fetch sets the multipart boundary itself as long as
      // we don't set Content-Type manually here.
      await api(adminApi(`/plans/${encodeURIComponent(planId)}/image`), { method: "POST", body: formData });
    }
    resetPlanForm();
    setInlineStatus(planStatus, "Saved", "ok");
    await loadDashboard();
    setPage("packages");
  } catch (error) {
    setInlineStatus(planStatus, error instanceof Error ? error.message : "Failed", "bad");
  } finally {
    planSubmit.disabled = false;
  }
});

function renderVoucherResult(data) {
  voucherResult.innerHTML = `
    <div class="voucher-credential voucher-code"><span>Voucher Code</span><strong class="mono">${escapeHtml(data.code)}</strong></div>
    <div class="voucher-credential"><span>Package</span><strong>${escapeHtml(data.entitlement?.plan?.name)}</strong></div>
    ${data.entitlement?.startsOnFirstUseSeconds
      ? `<div class="voucher-credential"><span>Hours start</span><strong>On first use</strong></div>
    <div class="voucher-credential"><span>Use by</span><strong>${fmtDate(data.expiresAt)}</strong></div>`
      : `<div class="voucher-credential"><span>Expires</span><strong>${fmtDate(data.expiresAt)}</strong></div>`}
    <p class="field-hint">Give the customer just this code: at captyn.shop/wifi they tap Enter a code and type it. No phone or payment needed.</p>
  `;
}

voucherForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  voucherSubmit.disabled = true;
  setInlineStatus(voucherStatus, "Issuing");
  try {
    const data = await writeApi(adminApi("/vouchers"), "POST", {
      customerPhone: voucherPhoneInput.value.trim() || undefined,
      planId: voucherPlanSelect.value
    });
    renderVoucherResult(data);
    voucherForm.reset();
    setInlineStatus(voucherStatus, "Issued", "ok");
    await loadDashboard();
    setPage("vouchers");
  } catch (error) {
    setInlineStatus(voucherStatus, error instanceof Error ? error.message : "Failed", "bad");
  } finally {
    voucherSubmit.disabled = false;
  }
});

function renderBulkVoucherResults(payload) {
  const body = document.getElementById("bulk-voucher-body");
  const { results, summary } = payload;
  bulkVoucherSummary.textContent = `${summary.created} created, ${summary.failed} failed`;
  body.innerHTML = results.length
    ? results
        .map(
          (row) => `<tr>${cells([
            escapeHtml(row.phone),
            status(row.status),
            row.status === "created" ? `<span class="mono">${escapeHtml(row.code)}</span>` : escapeHtml(row.error || ""),
            row.status === "created" ? fmtDate(row.expiresAt) : "-"
          ])}</tr>`
        )
        .join("")
    : '<tr><td colspan="4" class="empty-state">Gift vouchers to see per-phone results here.</td></tr>';
}

bulkVoucherForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const phones = bulkVoucherPhonesInput.value
    .split(/[\n,]/)
    .map((phone) => phone.trim())
    .filter(Boolean);
  if (!phones.length) {
    setInlineStatus(bulkVoucherStatus, "Enter at least one phone number", "bad");
    return;
  }
  bulkVoucherSubmit.disabled = true;
  setInlineStatus(bulkVoucherStatus, `Issuing ${phones.length} voucher${phones.length === 1 ? "" : "s"}`);
  try {
    const data = await writeApi(adminApi("/vouchers/bulk"), "POST", {
      planId: bulkVoucherPlanSelect.value,
      phones
    });
    renderBulkVoucherResults(data);
    bulkVoucherForm.reset();
    setInlineStatus(bulkVoucherStatus, `${data.summary.created} issued`, data.summary.failed ? "bad" : "ok");
    await loadDashboard();
    setPage("vouchers");
  } catch (error) {
    setInlineStatus(bulkVoucherStatus, error instanceof Error ? error.message : "Failed", "bad");
  } finally {
    bulkVoucherSubmit.disabled = false;
  }
});

const promoForm = document.getElementById("promo-form");
const promoFormStatus = document.getElementById("promo-form-status");
const promoSubmit = document.getElementById("promo-submit");
const promoEndBtn = document.getElementById("promo-end-btn");


promoForm?.addEventListener("submit", async (event) => {
  event.preventDefault();
  const siteId = (state.cache.sites || [])[0]?.id;
  const plan = planState.plan;
  if (!siteId) { setInlineStatus(promoFormStatus, "Create a site first", "bad"); return; }
  if (!plan) { setInlineStatus(promoFormStatus, "Still planning", "bad"); return; }
  // "Now" means now, not when the plan was fetched.
  const startsAt = planState.start === "now" ? new Date() : new Date(plan.startsAt);
  const endsAt = new Date(startsAt.getTime() + plan.hours * 3600 * 1000);
  const tenantsOnly = planState.audience === "tenants";
  const value = (id) => document.getElementById(id).value.trim();
  const until = fmtEnd(endsAt);
  const who = tenantsOnly ? "Village Inn tenants" : "everyone";
  if (!window.confirm(`Free WiFi for ${who}, ${fmtWhen(startsAt)} → ${until}?`)) return;
  promoSubmit.disabled = true;
  setInlineStatus(promoFormStatus, startsAt <= new Date() ? "Starting" : "Scheduling");
  try {
    await writeApi(adminApi("/promo/start"), "POST", {
      siteId,
      heading: value("promo-heading") || (tenantsOnly ? "Free WiFi for Village Inn tenants" : "Free WiFi on us"),
      message: value("promo-message") || `Free until ${until}. Enjoy!`,
      startsAt: startsAt.toISOString(),
      endsAt: endsAt.toISOString(),
      rateLimit: value("promo-rate-limit") || plan.speed.rateLimit,
      deviceLimit: Number(document.getElementById("promo-device-limit").value) || 1,
      pauseExisting: !tenantsOnly && document.getElementById("promo-pause-existing").checked,
      tenantsOnly
    });
    setInlineStatus(promoFormStatus, startsAt <= new Date() ? "Live" : "Scheduled", "ok");
    ["promo-heading", "promo-message", "promo-rate-limit"].forEach((id) => { document.getElementById(id).value = ""; });
    await loadDashboard();
    setPage("promo");
  } catch (error) {
    setInlineStatus(promoFormStatus, error instanceof Error ? error.message : "Failed", "bad");
  } finally {
    promoSubmit.disabled = false;
  }
});

document.getElementById("seller-rewards-form")?.addEventListener("submit", async (event) => {
  event.preventDefault();
  const status = document.getElementById("seller-rewards-status");
  const save = document.getElementById("seller-rewards-save");
  const hours = (id) => Number(document.getElementById(id).value || 0);
  save.disabled = true;
  try {
    await writeApi(adminApi("/seller-rewards"), "PUT", {
      enabled: document.getElementById("seller-rewards-enabled").checked,
      firstListingHours: hours("seller-rewards-first-listing"),
      firstListingHoldHours: hours("seller-rewards-hold"),
      firstSaleHours: hours("seller-rewards-first-sale"),
      weeklyHours: hours("seller-rewards-weekly"),
      weeklyNeedsSale: document.getElementById("seller-rewards-weekly-sale").checked,
      onePerHouse: document.getElementById("seller-rewards-per-house").checked,
      houseLinkHours: hours("seller-rewards-house-link")
    });
    state.cache.sellerRewards = await api(endpoints.sellerRewards);
    document.activeElement?.blur?.();
    renderSellerRewards();
    status.textContent = "Saved";
  } catch (error) {
    status.textContent = error instanceof Error ? error.message : "Failed";
  } finally {
    save.disabled = false;
  }
});

document.getElementById("loyalty-form")?.addEventListener("submit", async (event) => {
  event.preventDefault();
  const status = document.getElementById("loyalty-status");
  const tiers = [...document.querySelectorAll("#loyalty-tiers .tier-row")].map((row) => {
    const value = (key) => row.querySelector(`[data-tier="${key}"]`).value;
    return { name: value("name").trim(), maxRank: Number(value("maxRank")), freeHours: Number(value("freeHours") || 0) };
  });
  if (!tiers.length) { status.textContent = "Add at least one tier"; return; }
  const save = document.getElementById("loyalty-save");
  save.disabled = true;
  try {
    await writeApi(adminApi("/loyalty"), "PUT", {
      enabled: document.getElementById("loyalty-enabled").checked,
      tiers,
      claimDays: Number(document.getElementById("loyalty-claim-days").value),
      minPaidDays: Number(document.getElementById("loyalty-min-days").value)
    });
    state.cache.loyalty = await api(endpoints.loyalty);
    document.activeElement?.blur?.();
    renderLoyalty();
    status.textContent = "Saved";
  } catch (error) {
    status.textContent = error instanceof Error ? error.message : "Failed";
  } finally {
    save.disabled = false;
  }
});
document.getElementById("loyalty-add-tier")?.addEventListener("click", () => {
  document.getElementById("loyalty-tiers").insertAdjacentHTML("beforeend", tierRowHtml());
});
document.getElementById("loyalty-tiers")?.addEventListener("click", (event) => {
  const button = event.target instanceof Element ? event.target.closest("[data-remove-tier]") : null;
  if (button) button.closest("tr")?.remove();
});

document.getElementById("loyalty-round")?.addEventListener("click", async (event) => {
  const target = event.target;
  if (!(target instanceof HTMLButtonElement)) return;
  const roundId = target.closest("#loyalty-round")?.querySelector("[data-round-id]")?.getAttribute("data-round-id");
  let request = null;
  if (target.id === "loyalty-pick") request = () => writeApi(adminApi("/loyalty/pick"), "POST", {});
  else if (target.id === "loyalty-release" && roundId) {
    if (!window.confirm("Give this week's free time out now?")) return;
    request = () => writeApi(adminApi(`/loyalty/rounds/${encodeURIComponent(roundId)}/release`), "POST", {});
  } else if (target.id === "loyalty-cancel" && roundId) {
    if (!window.confirm("Cancel this week's round? Nobody gets it this week unless you pick again.")) return;
    request = () => api(adminApi(`/loyalty/rounds/${encodeURIComponent(roundId)}`), { method: "DELETE" });
  } else if (target.dataset.loyaltyRemove && roundId) {
    request = () => writeApi(adminApi(`/loyalty/rounds/${encodeURIComponent(roundId)}/remove`), "POST", { phone: target.dataset.loyaltyRemove });
  }
  if (!request) return;
  target.disabled = true;
  try {
    await request();
    state.cache.loyalty = await api(endpoints.loyalty);
    renderLoyalty();
  } catch (error) {
    window.alert(error instanceof Error ? error.message : "Failed");
    target.disabled = false;
  }
});

promoEndBtn?.addEventListener("click", async () => {
  const promo = state.cache.promo;
  const isLive = Boolean(promo?.activatedAt) && new Date(promo.startsAt).getTime() <= Date.now();
  const mode = isLive ? document.getElementById("promo-end-mode")?.value || "new_claims" : "everyone";
  const prompt = !isLive
    ? "Cancel this scheduled promo?"
    : mode === "everyone"
      ? "End the promo for everyone now? All free access stops and paused packages resume immediately."
      : `Stop new devices claiming the promo? Devices that already claimed keep free access until ${fmtDate(promo.endsAt)}. Paused packages resume immediately.`;
  if (!window.confirm(prompt)) return;
  promoEndBtn.disabled = true;
  try {
    await writeApi(adminApi("/promo/end"), "POST", { mode });
    await loadDashboard();
    setPage("promo");
  } catch (error) {
    window.alert(error instanceof Error ? error.message : "Failed to end promo");
  } finally {
    promoEndBtn.disabled = false;
  }
});

refreshBtn.addEventListener("click", () => { void checkHealth(); if (state.sessionToken) void loadDashboard(); });
document.getElementById("capacity-refresh")?.addEventListener("click", () => { void loadCapacityStatus(); void loadCapacityHistory(); });
document.querySelectorAll("[data-capacity-hours]").forEach((button) => button.addEventListener("click", () => {
  state.capacityHours = Number(button.dataset.capacityHours) === 168 ? 168 : 24;
  void loadCapacityHistory();
}));
logoutBtn.addEventListener("click", () => clearSession({ forgetTrusted: true }));
planCancel.addEventListener("click", resetPlanForm);
document.getElementById("new-package-btn")?.addEventListener("click", newPlan);
copyPortalBtn.addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText(PORTAL_URL);
    copyPortalBtn.textContent = "Copied";
    setTimeout(() => { copyPortalBtn.textContent = "Copy portal URL"; }, 1200);
  } catch (_error) {
    window.prompt("Client portal", PORTAL_URL);
  }
});

async function resetEntitlementDevices(entitlementId) {
  if (!window.confirm("Reset this customer's devices? Their package gets its full allowance of different devices back. Devices online now stay online.")) return;
  try {
    await api(adminApi(`/entitlements/${encodeURIComponent(entitlementId)}/devices`), { method: "DELETE" });
    await selectAccess(entitlementId, true);
  } catch (error) {
    window.alert(error instanceof Error ? error.message : "Unable to reset devices.");
  }
}

async function removeEntitlementDevice(entitlementId, mac) {
  if (!window.confirm(`Remove device ${mac} from this customer's package? It stops counting toward their device allowance.`)) return;
  try {
    await api(adminApi(`/entitlements/${encodeURIComponent(entitlementId)}/devices/${encodeURIComponent(mac)}`), { method: "DELETE" });
    await selectAccess(entitlementId, true);
  } catch (error) {
    window.alert(error instanceof Error ? error.message : "Unable to remove device.");
  }
}

document.addEventListener("click", (event) => {
  const target = event.target;
  if (!(target instanceof HTMLElement)) return;
  const planId = target.dataset.editPlan;
  if (planId) editPlan(planId);
  const deleteId = target.dataset.deletePlan;
  if (deleteId) void deletePlan(deleteId);
  const action = target.dataset.accessAction;
  if (action) void runAccessAction(action);
  const removeMac = target.dataset.removeDeviceMac;
  if (removeMac && state.selectedEntitlementId) void removeEntitlementDevice(state.selectedEntitlementId, removeMac);
  if (target.dataset.resetDevices && state.selectedEntitlementId) void resetEntitlementDevices(state.selectedEntitlementId);
  const row = target.closest("[data-entitlement-id]");
  if (row instanceof HTMLElement && !target.closest("button, a, select, input")) void selectAccess(row.dataset.entitlementId || "");
});

document.addEventListener("keydown", (event) => {
  if (event.key !== "Enter") return;
  const target = event.target;
  if (!(target instanceof HTMLElement)) return;
  const row = target.closest("[data-entitlement-id]");
  if (row instanceof HTMLElement) void selectAccess(row.dataset.entitlementId || "");
});
document.querySelectorAll(".nav-item").forEach((button) => button.addEventListener("click", () => setPage(button.dataset.page)));

async function bootstrapAdmin() {
  void checkHealth();
  if (state.sessionToken) {
    await loadDashboard();
    if (state.sessionToken) return;
  }
  if (state.trustedDeviceToken) await restoreTrustedSession();
}
void bootstrapAdmin();

document.getElementById("pricing-mode-select")?.addEventListener("change", async (event) => {
  const select = event.target;
  const mode = select.value;
  const prompt = mode === "manual"
    ? "Switch every paid package to manual pricing? Customers will see exactly the prices, times and speeds you set, with no automatic adjustment."
    : "Switch every paid package to dynamic pricing? Prices, times and speeds will adjust automatically with network traffic.";
  if (!window.confirm(prompt)) {
    renderPricingMode();
    return;
  }
  select.disabled = true;
  try {
    await writeApi(adminApi("/plans/pricing-mode"), "POST", { mode });
    await loadDashboard();
    setPage("packages");
  } catch (error) {
    window.alert(error instanceof Error ? error.message : "Failed to change pricing mode");
    renderPricingMode();
  } finally {
    select.disabled = false;
  }
});

// Close the top-bar menu once one of its actions is used, or on an outside click.
document.addEventListener("click", (event) => {
  const menu = document.querySelector(".topbar-menu");
  if (!menu?.hasAttribute("open")) return;
  const target = event.target;
  if (!(target instanceof Node) || !menu.contains(target) || (target instanceof Element && target.closest(".topbar-menu-panel button"))) {
    menu.removeAttribute("open");
  }
});



// ---------- Trace Any Client ----------
// Rebuilds device -> sessions -> username -> package -> payment -> phone from
// /api/admin/trace. Every link shows whether it's confirmed (and from what)
// or unresolved; phones stay masked until revealed, which is audited.
const traceForm = document.getElementById("trace-form");
const traceQueryInput = document.getElementById("trace-query");
const traceStatusEl = document.getElementById("trace-status");
const traceResultsEl = document.getElementById("trace-results");

function traceLink(link) {
  if (!link) return "";
  const label = link.status === "confirmed" ? "Confirmed" : "Unresolved";
  return `<span class="trace-link"><span class="status-chip ${escapeHtml(link.status)}">${label}</span>${escapeHtml(link.source)}</span>`;
}
function tracePayment(payment, title) {
  const amount = payment.provider === "mpesa" ? fmtMoney(payment.amountKsh) : escapeHtml(payment.provider);
  const ref = payment.reference ? ` · ${escapeHtml(payment.reference)}` : "";
  const status = payment.status === "activated" ? "" : ` · ${escapeHtml(payment.status)}`;
  const phone = payment.phoneMasked
    ? `<span data-trace-phone="${escapeHtml(payment.id)}">${escapeHtml(payment.phoneMasked)}</span><button class="link-btn trace-reveal" type="button" data-trace-reveal="${escapeHtml(payment.id)}">Reveal</button>`
    : "UNRESOLVED";
  return `
    <li><span class="trace-step">${escapeHtml(title)}</span><span>${amount}${ref}${status} · ${escapeHtml(fmtDate(payment.at))}${payment.paidFromTracedDevice ? " · paid from this device" : ""}</span></li>
    <li><span class="trace-step">Phone</span><span>${phone}${traceLink(payment.phoneLink)}</span></li>`;
}
const TRACE_EVENT_LABELS = {
  first_seen: "First seen", connected: "Connected", disconnected: "Disconnected", ip_changed: "New IP",
  name_changed: "New device name", ap_connected: "On access point", roamed: "Roamed", band_changed: "Changed band"
};
function renderTrace(data) {
  const devices = data.devices || [];
  const packages = data.packages || [];
  if (devices.length === 0 && packages.length === 0) {
    traceResultsEl.innerHTML = `<article class="surface"><p class="trace-status">Nothing on record for ${escapeHtml(data.query.value)}. UNRESOLVED.</p></article>`;
    return;
  }
  const deviceCards = devices.map((d) => {
    const online = d.online === "unknown" ? "Unknown (router unreachable)" : d.online ? `Online now as ${d.online.as}` : "Offline";
    const sessions = (d.sessions || []).map((s) => `<tr><td>${escapeHtml(fmtDate(s.start))}</td><td>${s.end ? escapeHtml(fmtDate(s.end)) : "Online"}</td><td>${escapeHtml(s.minutes)} min</td><td>${escapeHtml(s.mb)} MB</td><td>${escapeHtml(text(s.ip))}</td><td>${escapeHtml(s.username)}</td><td>${escapeHtml(text(s.endedBy))}</td></tr>`).join("");
    const accounts = (d.accounts || []).map((a) => `<li><span class="trace-step">Account</span><span>${escapeHtml(a.username)}${traceLink(a.link)}</span></li>`).join("");
    return `
      <article class="surface">
        <div class="panel-head"><h2>${escapeHtml(d.mac)}</h2><span class="status-chip">${escapeHtml(online)}</span></div>
        <dl class="trace-facts">
          <div><dt>Device name</dt><dd>${escapeHtml(text(d.hostName, "UNRESOLVED"))}</dd></div>
          <div><dt>Device type</dt><dd>${escapeHtml(text(d.deviceClass, "UNRESOLVED"))}</dd></div>
          <div><dt>First seen</dt><dd>${escapeHtml(fmtDate(d.firstSeen))}</dd></div>
          <div><dt>Last seen</dt><dd>${escapeHtml(fmtDate(d.lastSeen))}</dd></div>
          <div><dt>IP addresses</dt><dd>${escapeHtml((d.ips || []).join(", ") || "-")}</dd></div>
          <div><dt>Sessions</dt><dd>${escapeHtml(d.sessionCount)} · ${escapeHtml(d.totalHours)} h · ${escapeHtml(d.totalGb)} GB</dd></div>
          <div><dt>Visits</dt><dd>${escapeHtml(d.daysSeen)} day${d.daysSeen === 1 ? "" : "s"}${d.daysSeen > 1 ? " · repeat visitor" : " · first visit"}</dd></div>
          <div><dt>Failed payments</dt><dd>${escapeHtml(d.failedPayments.count)}${d.failedPayments.last ? ` · last ${escapeHtml(fmtDate(d.failedPayments.last))}` : ""}</dd></div>
          <div><dt>Access point</dt><dd>${d.radio ? `${escapeHtml(d.radio.apName)}${d.radio.band ? ` · ${escapeHtml(d.radio.band)} GHz` : ""}${d.radio.rssi != null ? ` · ${escapeHtml(d.radio.rssi)} dBm` : ""} <small>(${escapeHtml(d.radio.source)}, ${escapeHtml(fmtDate(d.radio.at))})</small>` : "UNRESOLVED (no Omada observation yet)"}</dd></div>
        </dl>
        <ul class="trace-chain">${accounts || '<li><span class="trace-step">Account</span><span>UNRESOLVED</span></li>'}</ul>
        ${(d.timeline || []).length ? `<div class="table-wrap"><table><thead><tr><th>When</th><th>Event</th><th>From</th><th>To</th><th>Seen by</th></tr></thead><tbody>${d.timeline.map((e) => `<tr><td>${escapeHtml(fmtDate(e.at))}</td><td>${escapeHtml(TRACE_EVENT_LABELS[e.type] || e.type)}</td><td>${escapeHtml(text(e.from))}</td><td>${escapeHtml(text(e.to))}</td><td>${escapeHtml(e.source)}</td></tr>`).join("")}</tbody></table></div>` : ""}
        ${sessions ? `<div class="table-wrap"><table><thead><tr><th>Start</th><th>End</th><th>Time</th><th>Data</th><th>IP</th><th>Account</th><th>Ended by</th></tr></thead><tbody>${sessions}</tbody></table></div>` : ""}
      </article>`;
  }).join("");
  const packageCards = packages.map((p) => `
      <article class="surface">
        <div class="panel-head"><h2>${escapeHtml(p.plan)}</h2><span class="status-chip">${escapeHtml(p.status)} · expires ${escapeHtml(fmtDate(p.expiresAt))}</span></div>
        <ul class="trace-chain">
          <li><span class="trace-step">Username</span><span>${escapeHtml(p.username)}${traceLink(p.link)}</span></li>
          <li><span class="trace-step">Devices</span><span>${escapeHtml(p.registeredDevices)} registered of ${escapeHtml(p.deviceLimit)} allowed</span></li>
          ${tracePayment(p.payment, "Payment")}
          <li><span class="trace-step"></span><span>${traceLink(p.paymentLink)}</span></li>
          ${p.voucher ? `<li><span class="trace-step">Voucher</span><span>${escapeHtml(p.voucher.code)} · issued by ${p.voucher.issuedBy ? escapeHtml(p.voucher.issuedBy) : 'UNRESOLVED <small>(not recorded before 24 Nov 2026)</small>'}</span></li>` : ""}
          ${(p.addOns || []).map((a) => tracePayment(a, a.purpose === "add_device" ? "Added device" : a.purpose === "package_upgrade" ? "Upgrade" : "Top-up")).join("")}
          ${(p.devicesUsed || []).map((u) => `<li><span class="trace-step">Used by</span><span>${escapeHtml(u.mac)} · ${escapeHtml(u.sessions)} session${u.sessions === 1 ? "" : "s"} · ${escapeHtml(fmtDate(u.first))} → ${escapeHtml(fmtDate(u.last))}</span></li>`).join("")}
          <li><span class="trace-step">Top-ups</span><span class="trace-link"><span class="status-chip unresolved">Unresolved</span>${escapeHtml(p.topUpsNote)}</span></li>
        </ul>
      </article>`).join("");
  traceResultsEl.innerHTML = deviceCards + packageCards;
}
traceForm?.addEventListener("submit", async (event) => {
  event.preventDefault();
  const q = traceQueryInput.value.trim();
  if (!q) return;
  traceStatusEl.textContent = "Tracing...";
  traceResultsEl.innerHTML = "";
  try {
    const data = await api(adminApi(`/trace?q=${encodeURIComponent(q)}`));
    traceStatusEl.textContent = `Searched as ${data.query.kind}: ${data.query.value}`;
    renderTrace(data);
  } catch (error) {
    traceStatusEl.textContent = error instanceof Error ? error.message : "Trace failed.";
  }
});
traceResultsEl?.addEventListener("click", async (event) => {
  const button = event.target instanceof HTMLElement ? event.target.closest("[data-trace-reveal]") : null;
  if (!button) return;
  const id = button.getAttribute("data-trace-reveal");
  if (!window.confirm("Reveal this customer's phone number? This is recorded with your name.")) return;
  try {
    const data = await writeApi(adminApi("/trace/reveal"), "POST", { paymentIntentId: id });
    document.querySelectorAll(`[data-trace-phone="${CSS.escape(id)}"]`).forEach((el) => { el.textContent = data.phone; });
    button.remove();
  } catch (error) {
    traceStatusEl.textContent = error instanceof Error ? error.message : "Couldn't reveal the number.";
  }
});

// Alerts: open conditions from the hourly check, plus ones resolved today.
async function loadTraceAlerts() {
  const panel = document.getElementById("trace-alerts-panel");
  const body = document.getElementById("trace-alerts-body");
  const count = document.getElementById("trace-alerts-count");
  if (!panel || !body || !count) return;
  let alerts;
  try {
    alerts = await api(adminApi("/trace/alerts"));
  } catch (error) {
    const message = error instanceof Error ? error.message : "Couldn't load alerts.";
    if (/404/.test(message)) return;
    panel.classList.remove("hidden");
    count.textContent = "";
    body.innerHTML = `<tr><td colspan="4" class="empty-state">${escapeHtml(message)}</td></tr>`;
    return;
  }
  panel.classList.remove("hidden");
  const open = alerts.filter((a) => !a.resolvedAt).length;
  count.textContent = open ? `${open} open` : "None open";
  // Auto-reconnect's last 24 hours, next to the count.
  api(adminApi("/trace/auto-reconnect")).then((r) => {
    if (!r || r.mode === "off") return;
    count.textContent += ` · Auto-reconnect 24 h: ${r.signedInDevices} device${r.signedInDevices === 1 ? "" : "s"} signed back in${r.failed ? `, ${r.failed} failed` : ""}${r.mode === "dry-run" ? " (dry run)" : ""}`;
  }).catch(() => {});
  body.innerHTML = alerts.length
    ? alerts.map((a) => `<tr class="${a.resolvedAt ? "trace-alert-resolved" : ""}">
        <td>${escapeHtml(a.title)}${a.resolvedAt ? ` <span class="status-chip">Resolved ${escapeHtml(fmtDate(a.resolvedAt))}</span>` : ""}</td>
        <td>${escapeHtml(fmtDate(a.firstSeenAt))}</td>
        <td>${escapeHtml(fmtDate(a.lastSeenAt))}</td>
        <td>${a.rule === "isp_cap" ? "" : `<button class="link-btn" type="button" data-trace-subject="${escapeHtml(a.subject)}">Trace</button>`}</td>
      </tr>`).join("")
    : `<tr><td colspan="4" class="empty-state">No alerts in the last day. Checked hourly.</td></tr>`;
}
document.getElementById("trace-alerts-body")?.addEventListener("click", (event) => {
  const button = event.target instanceof Element ? event.target.closest("[data-trace-subject]") : null;
  if (!button || !traceQueryInput || !traceForm) return;
  traceQueryInput.value = button.getAttribute("data-trace-subject") || "";
  traceForm.requestSubmit();
});

// Show Trace only where the API has it (a too-short query answers 400; an
// older server without the route answers 404).
fetch(adminApi("/trace?q="), { headers: { "x-captyn-wifi-admin-session": state.sessionToken || "" } })
  .then((response) => { if (response.status !== 404) document.querySelector('[data-page="trace"]')?.classList.remove("hidden"); })
  .catch(() => {});


// ---------- Payments → Needs attention ----------
// Payments taken but never applied. Credit the customer (they see it in their
// WiFi notifications with Activate, with this message) or close it after
// sorting it another way. Both are recorded with the admin's name.
async function loadAttention() {
  const panel = document.getElementById("attention-panel");
  const list = document.getElementById("attention-list");
  const count = document.getElementById("attention-count");
  const badge = document.getElementById("attention-badge");
  if (!panel || !list || !count) return;
  let rows;
  try {
    rows = await api(adminApi("/payments/attention"));
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    if (/404/.test(message)) return;
    panel.classList.remove("hidden");
    list.innerHTML = `<p class="empty-state">${escapeHtml(message || "Couldn't load payments that need attention.")}</p>`;
    return;
  }
  badge?.classList.toggle("hidden", !rows.length);
  if (badge) badge.textContent = String(rows.length);
  panel.classList.toggle("hidden", !rows.length);
  count.textContent = rows.length ? `${rows.length} to resolve` : "";
  list.innerHTML = rows.map((row) => row.kind === "double" ? `
    <div class="attention-item" data-double-id="${escapeHtml(row.paymentIntentId)}">
      <div class="attention-facts">
        <strong>${escapeHtml(row.phone)} paid twice</strong>
        <span>${escapeHtml(row.packageName)} · ${fmtMoney(row.amountKsh)} twice, ${escapeHtml(fmtDate(row.otherPaidAt))} and ${escapeHtml(fmtDate(row.paidAt))}</span>
        <span>The second was added to the same package${row.packageEndsAt ? `, which now ends ${escapeHtml(fmtDate(row.packageEndsAt))}` : ""}.</span>
      </div>
      <div class="attention-actions">
        <span class="inline-status" data-attention-status></span>
        ${row.creditSeconds >= 300
          ? `<button type="button" data-double-credit>Give back ${escapeHtml(formatHours(row.creditSeconds))} as credit</button>`
          : `<span class="muted">Already used up: nothing left to give back</span>`}
      </div>
    </div>` : `
    <form class="attention-item" data-attention-id="${escapeHtml(row.paymentIntentId)}">
      <div class="attention-facts">
        <strong>${escapeHtml(row.phone)}</strong>
        <span>${fmtMoney(row.amountKsh)}${row.receipt ? ` · ${escapeHtml(row.receipt)}` : ""} · ${escapeHtml(fmtDate(row.paidAt))}</span>
        <span>${escapeHtml(row.purpose)}${row.packageName ? `: ${escapeHtml(row.packageName)}` : ""}${row.forPackage && row.forPackage !== row.packageName ? ` (on ${escapeHtml(row.forPackage)})` : ""}</span>
        <span class="attention-reason">${escapeHtml(row.reason)}</span>
      </div>
      <div class="attention-credit">
        <label class="field compact"><span>Hours</span><input name="hours" type="number" min="0.25" step="0.25" value="${escapeHtml(row.suggested.hours)}" required /></label>
        <label class="field wide"><span>Title</span><input name="title" type="text" maxlength="80" value="${escapeHtml(row.suggested.title)}" required /></label>
        <label class="field wide"><span>Message they'll see</span><textarea name="message" rows="3" maxlength="300" required>${escapeHtml(row.suggested.message)}</textarea></label>
        <div class="attention-actions">
          <span class="inline-status" data-attention-status></span>
          <button class="secondary" type="button" data-attention-close>Close without credit</button>
          <button type="submit">Credit</button>
        </div>
      </div>
    </form>`).join("");
}

document.getElementById("attention-list")?.addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.target instanceof HTMLFormElement ? event.target : null;
  if (!form) return;
  const status = form.querySelector("[data-attention-status]");
  const data = new FormData(form);
  form.querySelectorAll("button").forEach((b) => { b.disabled = true; });
  setInlineStatus(status, "Crediting");
  try {
    await writeApi(adminApi(`/payments/${encodeURIComponent(form.dataset.attentionId)}/credit`), "POST", {
      hours: Number(data.get("hours")), title: String(data.get("title") || ""), message: String(data.get("message") || "")
    });
    setInlineStatus(status, "Credited", "ok");
    await loadAttention();
  } catch (error) {
    setInlineStatus(status, error instanceof Error ? error.message : "Failed", "bad");
    form.querySelectorAll("button").forEach((b) => { b.disabled = false; });
  }
});

document.getElementById("attention-list")?.addEventListener("click", async (event) => {
  const give = event.target instanceof Element ? event.target.closest("[data-double-credit]") : null;
  const item = give?.closest("[data-double-id]");
  if (!give || !item) return;
  const status = item.querySelector("[data-attention-status]");
  give.disabled = true;
  setInlineStatus(status, "Giving back");
  try {
    const result = await writeApi(adminApi(`/payments/${encodeURIComponent(item.dataset.doubleId)}/double-credit`), "POST", {});
    setInlineStatus(status, `Credited ${result?.hours ?? ""} h`, "ok");
    await loadAttention();
  } catch (error) {
    setInlineStatus(status, error instanceof Error ? error.message : "Failed", "bad");
    give.disabled = false;
  }
});

document.getElementById("attention-list")?.addEventListener("click", async (event) => {
  const button = event.target instanceof Element ? event.target.closest("[data-attention-close]") : null;
  const form = button?.closest("form");
  if (!button || !form) return;
  const note = window.prompt("Why are you closing it? (e.g. refunded KSh 12 by M-PESA)");
  if (!note || !note.trim()) return;
  const status = form.querySelector("[data-attention-status]");
  try {
    await writeApi(adminApi(`/payments/${encodeURIComponent(form.dataset.attentionId)}/close`), "POST", { note: note.trim() });
    setInlineStatus(status, "Closed", "ok");
    await loadAttention();
  } catch (error) {
    setInlineStatus(status, error instanceof Error ? error.message : "Failed", "bad");
  }
});

void loadAttention();


// ---------- Payments → Give free time ----------
// Free hours on any customer's number. Unlike a voucher, the time starts
// only when they tap Activate in their WiFi notifications (60 days to use it).
document.getElementById("give-time-form")?.addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.target;
  const status = document.getElementById("give-time-status");
  const phone = document.getElementById("give-time-phone").value.trim();
  const hours = Number(document.getElementById("give-time-hours").value);
  const button = form.querySelector("button[type=submit]");
  button.disabled = true;
  setInlineStatus(status, "Giving");
  try {
    const result = await writeApi(adminApi("/credits/grant"), "POST", {
      customerPhone: phone,
      durationSeconds: Math.round(hours * 3600),
      reason: "MANUAL_ADJUSTMENT",
      expiresInDays: 60,
      title: document.getElementById("give-time-title").value.trim(),
      message: document.getElementById("give-time-message").value.trim()
    });
    setInlineStatus(status, result.knownCustomer
      ? `Given: ${hours} h to ${phone}`
      : `Given: ${hours} h to ${phone}. This number hasn't bought WiFi yet, so they'll see it once they confirm it in My WiFi or buy a package.`, "ok");
    document.getElementById("give-time-phone").value = "";
  } catch (error) {
    setInlineStatus(status, error instanceof Error ? error.message : "Failed", "bad");
  } finally {
    button.disabled = false;
  }
});


// Capacity → ISP line speed → Test now.
document.getElementById("isp-probe-run")?.addEventListener("click", async (event) => {
  const button = event.currentTarget;
  const status = document.getElementById("isp-probe-status");
  button.disabled = true;
  setInlineStatus(status, "Testing the line (about 10 s)");
  try {
    const result = await writeApi(adminApi("/isp-probes/run"), "POST", {});
    const probe = result?.probe;
    setInlineStatus(status, probe?.error
      ? `Test failed: ${probe.error}`
      : `Line ${probe?.totalMbps ?? "?"} Mbps${result?.fairShareLimit ? ` · fair queue now ${result.fairShareLimit}` : ""}`, probe?.error ? "bad" : "ok");
    await loadIspProbes();
  } catch (error) {
    setInlineStatus(status, error instanceof Error ? error.message : "Test failed", "bad");
  } finally {
    button.disabled = false;
  }
});

// ---------- PPPoE: add days for lost service ----------
function pppoeAddedPill(extensions) {
  const list = Array.isArray(extensions) ? extensions : [];
  const days = list.reduce((sum, item) => sum + Number(item.days || 0), 0);
  if (!days) return "";
  const detail = list.map((item) => `+${item.days}d ${fmtDate(item.at)}${item.by ? ` (${item.by})` : ""}: ${item.reason}`).join("\n");
  return ` <em class="trend-pill positive" title="${escapeHtml(detail)}">+${days}d added</em>`;
}
const pppoeExtendDialog = document.getElementById("pppoe-extend-dialog");
let pppoeExtendAccount = null;
function renderPppoeExtendPreview() {
  if (!pppoeExtendAccount) return;
  const days = Number(document.getElementById("pppoe-extend-days").value || 0);
  const expires = new Date(pppoeExtendAccount.expiresAt).getTime();
  const base = Math.max(expires, Date.now());
  const ended = expires <= Date.now();
  document.getElementById("pppoe-extend-new").textContent = `${ended ? "Reopens until" : "New end"}: ${fmtDate(new Date(base + days * 86400000))}`;
}
document.getElementById("pppoe-accounts-body")?.addEventListener("click", (event) => {
  const button = event.target instanceof Element ? event.target.closest("[data-pppoe-extend]") : null;
  if (!button || !pppoeExtendDialog) return;
  pppoeExtendAccount = (state.cache.pppoeAccounts || []).find((account) => account.id === button.getAttribute("data-pppoe-extend")) || null;
  if (!pppoeExtendAccount) return;
  const ended = new Date(pppoeExtendAccount.expiresAt).getTime() <= Date.now();
  document.getElementById("pppoe-extend-title").textContent = `Add days · ${pppoeExtendAccount.customerPhone}`;
  document.getElementById("pppoe-extend-current").textContent = `${ended ? "Ended" : "Ends"} ${fmtDate(pppoeExtendAccount.expiresAt)}`;
  document.getElementById("pppoe-extend-reason").value = "";
  setInlineStatus(document.getElementById("pppoe-extend-status"), "");
  renderPppoeExtendPreview();
  pppoeExtendDialog.showModal();
  document.getElementById("pppoe-extend-reason").focus();
});
document.getElementById("pppoe-extend-days")?.addEventListener("change", renderPppoeExtendPreview);
document.getElementById("pppoe-extend-cancel")?.addEventListener("click", () => pppoeExtendDialog?.close());
document.getElementById("pppoe-extend-form")?.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!pppoeExtendAccount) return;
  const status = document.getElementById("pppoe-extend-status");
  const save = document.getElementById("pppoe-extend-save");
  save.disabled = true;
  setInlineStatus(status, "Adding");
  try {
    await writeApi(adminApi(`/pppoe-accounts/${encodeURIComponent(pppoeExtendAccount.id)}/extend`), "POST", {
      days: Number(document.getElementById("pppoe-extend-days").value),
      reason: document.getElementById("pppoe-extend-reason").value.trim()
    });
    state.cache.pppoeAccounts = await api(endpoints.pppoeAccounts);
    renderAll();
    pppoeExtendDialog.close();
  } catch (error) {
    setInlineStatus(status, error instanceof Error ? error.message : "Failed", "bad");
  } finally {
    save.disabled = false;
  }
});

// ---------- PPPoE cash sale: days and price ----------
// Same rule as the server (services/pppoe.ts pppoePriceKsh): the plan's daily
// rate, +20% under 30 days, rounded up to KSh 10. The server prices the sale.
function pppoeCashPriceKsh(plan, days) {
  const planDays = Math.max(1, Math.round(Number(plan.durationSeconds) / 86400));
  const percent = 100 + (days < 30 ? 20 : 0);
  return Math.ceil((Number(plan.priceKsh) * days * percent) / (planDays * 100 * 10)) * 10;
}
function renderPppoeCashPrice() {
  const hint = document.getElementById("pppoe-cash-price");
  const days = Number(document.getElementById("pppoe-cash-days")?.value || 0);
  const plan = (state.cache.plans || []).find((item) => item.id === pppoeCashPlan?.value);
  if (!hint) return;
  hint.textContent = plan && days >= 15 ? `${fmtMoney(pppoeCashPriceKsh(plan, days))} for ${days} days` : "15 days or more";
}
document.getElementById("pppoe-cash-days")?.addEventListener("input", renderPppoeCashPrice);
pppoeCashPlan?.addEventListener("change", renderPppoeCashPrice);
