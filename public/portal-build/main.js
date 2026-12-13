import { readApiJson } from "./apiResponse.js";
function requireElement(id) {
    const element = document.getElementById(id);
    if (!element)
        throw new Error(`Missing portal element #${id}`);
    return element;
}
const DEFAULT_SPEED_COLOR_TIERS = [
    { maxMbps: 10, color: "#e5484d" }, { maxMbps: 20, color: "#d69e2e" },
    { maxMbps: 30, color: "#64748b" }, { maxMbps: null, color: "#0891b2" }
];
const state = { plans: [], selectedPlanId: "", paymentId: "", pollTimer: null, hotspot: null, expiryTimer: null, activeNeed: "all", currentEntitlement: null, selectedDevices: 1, packageView: "all", speedColors: DEFAULT_SPEED_COLOR_TIERS };
const plansEl = requireElement("plans");
const checkoutTitle = requireElement("checkout-title");
const checkoutPrice = requireElement("checkout-price");
const selectedSummary = requireElement("selected-summary");
const planIdInput = requireElement("plan-id");
const paymentForm = requireElement("payment-form");
const phoneInput = requireElement("phone");
const phoneField = phoneInput.closest(".field");
const payButton = requireElement("pay-button");
const paymentStatus = requireElement("payment-status");
const checkoutPanel = requireElement("checkout");
const checkoutBackdrop = requireElement("checkout-backdrop");
const checkoutCloseBtn = requireElement("checkout-close-btn");
const haveCodeBtn = requireElement("have-code-btn");
const access = requireElement("access");
const accessHeading = requireElement("access-heading");
const accessTimeLeft = requireElement("access-time-left");
const accessLoginDetails = requireElement("access-login-details");
const accessUsernameCard = requireElement("access-username-card");
const accessPasswordCard = requireElement("access-password-card");
const accessRecoveryCard = requireElement("access-recovery-card");
const accessUsername = requireElement("access-username");
const accessPassword = requireElement("access-password");
const accessRecovery = requireElement("access-recovery");
const accessExpires = requireElement("access-expires");
const accessOutageNote = requireElement("access-outage-note");
const accessConnectPrompt = requireElement("access-connect-prompt");
// Always on the package screen while this page is the WiFi sign-in page:
// whatever the automatic checks concluded, a customer with no internet must
// never be left without a button.
const accessTapConnect = requireElement("access-tap-connect");
const accessConnectMessage = requireElement("access-connect-message");
const accessConnectNow = requireElement("access-connect-now");
const accessDevices = requireElement("access-devices");
const accessDevicesCount = requireElement("access-devices-count");
const accessDevicesNotice = requireElement("access-devices-notice");
const accessDevicesList = requireElement("access-devices-list");
const accessDevicesFeedback = requireElement("access-devices-feedback");
const accessConnectCode = requireElement("access-connect-code");
const accessConnectCodeValue = requireElement("access-connect-code-value");
const extendPeriodBtn = requireElement("extend-period-btn");
const signOutDeviceBtn = requireElement("sign-out-device-btn");
const addDeviceBtn = requireElement("add-device-btn");
const addDevicePanel = requireElement("add-device-panel");
const addDeviceOptions = requireElement("add-device-options");
const addDevicePhone = requireElement("add-device-phone");
const addDevicePay = requireElement("add-device-pay");
const addDeviceStatus = requireElement("add-device-status");
const packageUpgradeBtn = requireElement("package-upgrade-btn");
const packageUpgradePanel = requireElement("package-upgrade-panel");
const packageUpgradeOptions = requireElement("package-upgrade-options");
const packageUpgradePhone = requireElement("package-upgrade-phone");
const packageUpgradePay = requireElement("package-upgrade-pay");
const packageUpgradeStatus = requireElement("package-upgrade-status");
const workspaceEl = document.querySelector(".workspace");
const introRowEl = document.querySelector(".intro-row");
const promoSection = requireElement("promo");
const promoHeading = requireElement("promo-heading");
const promoMessage = requireElement("promo-message");
const promoCountdown = requireElement("promo-countdown");
const promoNote = requireElement("promo-note");
const promoStatus = requireElement("promo-status");
const promoIdentityForm = requireElement("promo-identity-form");
const promoIdentityNumber = requireElement("promo-identity-number");
const promoIdentitySubmit = requireElement("promo-identity-submit");
let promoCountdownTimer = null;
let pendingTenantsOnlyPromo = null;
const creditOffers = document.getElementById("credit-offers");
const manualConnectFallback = requireElement("manual-connect-fallback");
const manualConnectMessage = requireElement("manual-connect-message");
const manualConnectOpenBtn = requireElement("manual-connect-open-btn");
const manualConnectForm = requireElement("manual-connect-form");
const manualConnectSubmitBtn = requireElement("manual-connect-submit-btn");
let pendingManualConnect = null;
let pendingFreshConnect = null;
let freshConnectInterval = null;
// Set when the number already has a full package on another device: paying
// again adds this device to it (POST /payments/mpesa/stk addToPackage).
let pendingAddToPackage = null;
let addingDevice = false;
const errorText = requireElement("error");
const alertBox = requireElement("alert");
const alertAction = requireElement("alert-action");
const alertDismiss = requireElement("alert-dismiss");
const paymentModal = requireElement("payment-modal");
const paymentModalIcon = requireElement("payment-modal-icon");
const paymentModalTitle = requireElement("payment-modal-title");
const paymentModalMessage = requireElement("payment-modal-message");
const paymentModalCancelBtn = requireElement("payment-modal-cancel-btn");
const paymentModalRetryBtn = requireElement("payment-modal-retry-btn");
const paymentModalAddBtn = requireElement("payment-modal-add-btn");
const existingLoginToggle = requireElement("existing-login-toggle");
const existingLoginForm = requireElement("existing-login-form");
const existingUsernameInput = requireElement("existing-username");
const existingPasswordInput = requireElement("existing-password");
const existingLoginStatus = requireElement("existing-login-status");
const voucherLoginToggle = requireElement("voucher-login-toggle");
const voucherLoginForm = requireElement("voucher-login-form");
const voucherCodeInput = requireElement("voucher-code-input");
const voucherLoginStatus = requireElement("voucher-login-status");
const receiptLoginToggle = requireElement("receipt-login-toggle");
const receiptLoginForm = requireElement("receipt-login-form");
const receiptCodeInput = requireElement("receipt-code-input");
const receiptPhoneInput = requireElement("receipt-phone-input");
const receiptLoginStatus = requireElement("receipt-login-status");
const themeToggleBtn = requireElement("theme-toggle-btn");
const welcomeAccessBtn = requireElement("welcome-access-btn");
const settingsToggleBtn = requireElement("settings-toggle-btn");
const settingsMenu = requireElement("settings-menu");
const notifControl = document.getElementById("notif-control");
const notifToggleBtn = document.getElementById("notif-toggle-btn");
const notifMenu = document.getElementById("notif-menu");
const notifBadge = document.getElementById("notif-badge");
const notifList = document.getElementById("notif-list");
const expiryBanner = requireElement("expiry-banner");
const expiryCountdown = requireElement("expiry-countdown");
const expiryRenewBtn = requireElement("expiry-renew-btn");
function syncThemeToggleLabel() {
    if (themeToggleBtn && window.captynTheme) {
        themeToggleBtn.textContent = window.captynTheme.current() === "dark" ? "Light" : "Dark";
    }
}
syncThemeToggleLabel();
function setSettingsMenuOpen(open) {
    settingsMenu.classList.toggle("hidden", !open);
    settingsToggleBtn.setAttribute("aria-expanded", open ? "true" : "false");
}
settingsToggleBtn?.addEventListener("click", (event) => {
    event.stopPropagation();
    setSettingsMenuOpen(settingsMenu.classList.contains("hidden"));
});
themeToggleBtn?.addEventListener("click", () => {
    window.captynTheme.toggle();
    syncThemeToggleLabel();
    setSettingsMenuOpen(false);
});
welcomeAccessBtn?.addEventListener("click", () => {
    const plan = findPlanByName("CAPTYN Welcome");
    setSettingsMenuOpen(false);
    if (!plan) {
        showError("Welcome access is still loading. Try again in a moment.");
        return;
    }
    showError("");
    selectPlan(plan.id);
});
document.addEventListener("click", (event) => {
    const target = event.target;
    if (!(target instanceof HTMLElement))
        return;
    if (target.closest(".settings-control"))
        return;
    setSettingsMenuOpen(false);
});
document.addEventListener("keydown", (event) => {
    if (event.key === "Escape")
        setSettingsMenuOpen(false);
});
// Keyed by the authenticated WiFi username on the server --
// populated whenever the portal learns whose access it's showing, since
// that's the same moment it has a trusted identity to fetch under.
let notifUsername = null;
let notifItems = [];
let activatingCreditId = "";
function relativeTime(iso) {
    const diffMs = Date.now() - new Date(iso).getTime();
    const minutes = Math.floor(diffMs / 60000);
    if (minutes < 1)
        return "just now";
    if (minutes < 60)
        return `${minutes}m ago`;
    const hours = Math.floor(minutes / 60);
    if (hours < 24)
        return `${hours}h ago`;
    return `${Math.floor(hours / 24)}d ago`;
}
function notificationCreditId(item) {
    return typeof item.data?.creditId === "string" ? item.data.creditId : "";
}
function notificationKey(item) {
    const creditId = notificationCreditId(item);
    return creditId ? `credit:${creditId}` : `notification:${item.id}`;
}
function mergeNotificationItems(items) {
    const merged = new Map();
    for (const item of notifItems)
        merged.set(notificationKey(item), item);
    for (const item of items) {
        const key = notificationKey(item);
        const existing = merged.get(key);
        if (existing?.type === "credit_available" && item.type !== "credit_available") {
            merged.set(key, { ...existing, readAt: existing.readAt || item.readAt });
        }
        else {
            merged.set(key, { ...existing, ...item, readAt: existing?.readAt || item.readAt || null });
        }
    }
    notifItems = Array.from(merged.values()).sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
}
function isActionableCredit(item) {
    if (!item.data?.creditId || item.data.consumedAt || item.data.activatable !== true)
        return false;
    if (!item.data.expiresAt)
        return true;
    return new Date(item.data.expiresAt).getTime() > Date.now();
}
function creditExpiryLabel(item) {
    if (!item.data?.expiresAt)
        return "Activate when ready";
    const remainingMs = new Date(item.data.expiresAt).getTime() - Date.now();
    return remainingMs > 0 ? `${formatTimeLeft(remainingMs).replace(/ left$/, "")} to activate` : "Expired";
}
function renderCreditOffers() {
    const creditItems = notifItems.filter(isActionableCredit);
    if (!creditOffers)
        return;
    creditOffers.classList.toggle("hidden", creditItems.length === 0);
    creditOffers.innerHTML = creditItems
        .map((item) => {
        const creditId = notificationCreditId(item);
        const durationLabel = formatDuration(item.data?.durationSeconds || 0);
        const disabled = activatingCreditId === creditId ? " disabled" : "";
        const buttonLabel = activatingCreditId === creditId ? "Activating..." : "Activate";
        return `<article class="credit-offer">
        <div>
          <p class="credit-offer-title">${esc(item.title)}</p>
          <p class="credit-offer-body">${esc(item.body)}</p>
          <div class="credit-offer-meta"><span>${esc(durationLabel)}</span><span>${esc(creditExpiryLabel(item))}</span></div>
        </div>
        <button class="primary credit-activate-btn" type="button" data-activate-credit-id="${esc(creditId)}"${disabled}>${esc(buttonLabel)}</button>
      </article>`;
    })
        .join("");
}
function renderNotifications() {
    if (!notifList || !notifBadge) {
        renderCreditOffers();
        return;
    }
    notifList.innerHTML = notifItems.length
        ? notifItems
            .map((item) => `<div class="notif-item ${item.readAt ? "read" : ""}">
            <p class="notif-item-title">${esc(item.title)}</p>
            <p class="notif-item-body">${esc(item.body)}</p>
            <span class="notif-item-time">${esc(relativeTime(item.createdAt))}</span>
            ${isActionableCredit(item)
            ? `<div class="notif-action-row"><button class="primary credit-activate-btn" type="button" data-activate-credit-id="${esc(notificationCreditId(item))}"${activatingCreditId === notificationCreditId(item) ? " disabled" : ""}>${activatingCreditId === notificationCreditId(item) ? "Activating..." : "Activate"}</button><span class="notif-credit-meta">${esc(creditExpiryLabel(item))}</span></div>`
            : ""}
          </div>`)
            .join("")
        : '<div class="notif-empty">No notifications yet.</div>';
    const unread = notifItems.filter((item) => !item.readAt).length;
    notifBadge.textContent = String(unread);
    notifBadge.classList.toggle("hidden", unread === 0);
    renderCreditOffers();
}
async function loadRedeemableCredits(username = notifUsername) {
    if (!username)
        return;
    try {
        const access = state.currentEntitlement || loadRememberedAccess();
        if (!access?.username || !access.password)
            return;
        const response = await fetch(api("/credits/redeemable"), {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ username: access.username, password: access.password, deviceMac: state.hotspot?.mac || undefined })
        });
        if (!response.ok)
            return;
        const payload = await response.json();
        mergeNotificationItems(payload?.data?.notifications || []);
        notifControl?.classList.remove("hidden");
        renderNotifications();
    }
    catch (_error) {
        // Notifications are a nice-to-have overlay on top of the access flow --
        // never worth surfacing an error for or blocking anything on.
    }
}
// Credits on a phone confirmed in My WiFi (the house-link reward, say) show
// even on a device with no package yet.
function accountToken() {
    try {
        return localStorage.getItem("captyn-wifi-account");
    }
    catch (_error) {
        return null;
    }
}
// Credits on the number that last paid from this device. A customer whose
// package ended has no saved login here any more, so this is how they see
// free time given to them (e.g. for a payment that didn't go through).
async function loadDeviceCredits() {
    const mac = state.hotspot?.mac;
    const ip = state.hotspot?.ip;
    if (!mac || !ip)
        return;
    try {
        const response = await fetch(api("/credits/by-device"), {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ deviceMac: mac, deviceIp: ip })
        });
        if (!response.ok)
            return;
        const items = (await response.json())?.data?.notifications || [];
        if (!items.length)
            return;
        mergeNotificationItems(items);
        notifControl?.classList.remove("hidden");
        renderNotifications();
        // Free time waiting: open the list so it's seen, not hidden behind a badge.
        setNotifMenuOpen(true);
    }
    catch (_error) { }
}
async function loadAccountCredits() {
    const token = accountToken();
    if (!token)
        return;
    try {
        const mac = state.hotspot?.mac;
        const response = await fetch(api(`/credits/account${mac ? `?deviceMac=${encodeURIComponent(mac)}` : ""}`), { headers: { "x-captyn-wifi-account": token } });
        if (!response.ok)
            return;
        const payload = await response.json();
        const items = payload?.data?.notifications || [];
        if (!items.length)
            return;
        mergeNotificationItems(items);
        notifControl?.classList.remove("hidden");
        renderNotifications();
    }
    catch (_error) { }
}
async function loadNotifications(username, password) {
    notifUsername = username;
    const access = state.currentEntitlement || loadRememberedAccess();
    const secret = password || access?.password;
    if (!secret)
        return;
    try {
        const response = await fetch(api("/notifications"), {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ username, password: secret })
        });
        if (response.ok) {
            const payload = await response.json();
            mergeNotificationItems(payload?.data?.notifications || []);
            notifControl?.classList.remove("hidden");
            renderNotifications();
        }
    }
    catch (_error) {
        // Same rule as credit loading: never block access on inbox niceties.
    }
    await loadRedeemableCredits(username);
    void loadRewards();
}
async function activateCredit(creditId) {
    if (!creditId || activatingCreditId)
        return;
    if (!state.hotspot?.mac) {
        showError("Connect to the CAPTYN WiFi network, then reopen this page to activate your free internet.");
        return;
    }
    activatingCreditId = creditId;
    showError("");
    renderNotifications();
    try {
        const token = accountToken();
        const response = await fetch(api(`/credits/${encodeURIComponent(creditId)}/activate`), {
            method: "POST",
            headers: { "Content-Type": "application/json", ...(token ? { "x-captyn-wifi-account": token } : {}) },
            body: JSON.stringify({ username: notifUsername || undefined, password: (state.currentEntitlement || loadRememberedAccess())?.password, deviceMac: state.hotspot.mac, deviceIp: state.hotspot.ip || undefined })
        });
        const payload = await response.json().catch(() => ({}));
        if (!response.ok)
            throw new Error(payload.error || "Unable to activate this credit.");
        notifItems = notifItems.filter((item) => notificationCreditId(item) !== creditId);
        activatingCreditId = "";
        renderNotifications();
        showConnectedPanel(payload.data.entitlement, {
            heading: payload.data.extended ? "Free internet added" : "Free internet ready",
            recoveryReference: payload.data.sourceReference,
            hideCredentials: Boolean(state.hotspot?.login),
            freshGrant: true
        });
    }
    catch (error) {
        activatingCreditId = "";
        renderNotifications();
        showError(friendlyError(error, "Unable to activate this credit."));
    }
}
// ---------- Weekly rewards ----------
// This month's live rank and this week's snapshotted free-time reward.
const rewardsEl = document.getElementById("rewards");
let rewardsData = null;
let rewardBusy = false;
function rewardIdentity() {
    const access = state.currentEntitlement || loadRememberedAccess();
    return { username: access?.username || notifUsername || undefined, password: access?.password, deviceMac: state.hotspot?.mac || undefined };
}
async function loadRewards() {
    const identity = rewardIdentity();
    if (!identity.username && !identity.deviceMac)
        return;
    const token = accountToken();
    try {
        // The server shows rank and spend only to the phone's owner: send the
        // login (in the body, never the URL), the device's address and any
        // My WiFi sign-in.
        const response = await fetch(api("/loyalty/me"), {
            method: "POST",
            headers: { "Content-Type": "application/json", ...(token ? { "x-captyn-wifi-account": token } : {}) },
            body: JSON.stringify({ ...identity, deviceIp: state.hotspot?.ip || undefined })
        });
        if (!response.ok)
            return;
        rewardsData = (await response.json())?.data || null;
        renderRewards();
    }
    catch (_error) {
        // Rewards are extra; never block access on them.
    }
}
// "Sell on CAPTYN, get free WiFi": shown on the You're online panel while the
// admin has seller rewards on, with the hours they set. The link needs a phone
// confirmed in My WiFi, which is where the reward is paid.
const sellCtaEl = document.getElementById("sell-cta");
const sellCtaHoursEl = document.getElementById("sell-cta-hours");
const sellCtaBtn = document.getElementById("sell-cta-btn");
const sellCtaStatusEl = document.getElementById("sell-cta-status");
let sellCtaLoaded = false;
function freeTimeLabel(hours) {
    if (hours % 24 === 0)
        return `${hours / 24} day${hours === 24 ? "" : "s"} of free WiFi`;
    return `${hours} hours of free WiFi`;
}
function showSellCtaStatus(message, html = false) {
    if (!sellCtaStatusEl)
        return;
    if (html)
        sellCtaStatusEl.innerHTML = message;
    else
        sellCtaStatusEl.textContent = message;
    sellCtaStatusEl.classList.remove("hidden");
}
async function loadSellCta() {
    if (!sellCtaEl || sellCtaLoaded)
        return;
    sellCtaLoaded = true;
    try {
        const response = await fetch(api("/account/seller-rewards"));
        const payload = await response.json();
        const hours = payload.data?.enabled ? Number(payload.data.firstListingHours || 0) : 0;
        if (!hours)
            return;
        if (sellCtaHoursEl)
            sellCtaHoursEl.textContent = freeTimeLabel(hours);
        sellCtaEl.classList.remove("hidden");
    }
    catch (_error) {
        // An offer on top of the access screen: never worth an error.
        sellCtaLoaded = false;
    }
}
sellCtaBtn?.addEventListener("click", async () => {
    const token = accountToken();
    if (!token) {
        showSellCtaStatus('Confirm your phone in <a href="devices.html">My WiFi</a> first, so the free WiFi reaches you.', true);
        return;
    }
    sellCtaBtn.disabled = true;
    try {
        const response = await fetch(api("/account/sell-link"), { method: "POST", headers: { "x-captyn-wifi-account": token } });
        const payload = await response.json().catch(() => ({}));
        if (response.status === 401) {
            showSellCtaStatus('Confirm your phone in <a href="devices.html">My WiFi</a> again, then tap Start selling.', true);
            return;
        }
        if (!response.ok || !payload.data?.url) {
            if (payload.code === "seller_rewards_off")
                sellCtaEl?.classList.add("hidden");
            showSellCtaStatus(payload.error || "Couldn't open Seller Hub. Try again in a minute.");
            return;
        }
        window.location.href = payload.data.url;
    }
    catch (_error) {
        showSellCtaStatus("Couldn't open Seller Hub. Try again in a minute.");
    }
    finally {
        sellCtaBtn.disabled = false;
    }
});
function renderRewards() {
    if (!rewardsEl)
        return;
    const data = rewardsData;
    // Rewards on or off is the admin's Weekly rewards switch: when off, the
    // card simply isn't shown (and no new rewards are created).
    if (!data?.known || !data.enabled || !data.standing) {
        rewardsEl.classList.add("hidden");
        return;
    }
    const standing = data.standing;
    const tierIndex = (name) => Math.max(0, (data.tiers || []).findIndex((tier) => tier.name === name));
    const monthName = new Date(`${data.month}-01T00:00:00Z`).toLocaleString("en", { month: "long", timeZone: "UTC" });
    let standingHtml;
    if (!standing.ranked) {
        standingHtml = `<div class="rewards-standing"><strong class="rewards-rank">Not ranked yet</strong><span>${monthName}</span></div>
      <p class="rewards-next">Pay on ${standing.daysToQualify} more day${standing.daysToQualify === 1 ? "" : "s"} this month to get ranked.</p>`;
    }
    else {
        const gap = (g) => (g.ksh ? `${money(g.ksh)} more` : `${g.points} more points`);
        const lines = [];
        if (standing.nextRank)
            lines.push(`${gap(standing.nextRank)} this month passes #${standing.nextRank.rank}`);
        else
            lines.push(`Top of this month's qualifying list`);
        if (standing.nextTier && (!standing.nextRank || standing.nextTier.points > standing.nextRank.points))
            lines.push(`${gap(standing.nextTier)} reaches ${esc(standing.nextTier.name)}`);
        standingHtml = `<div class="rewards-standing">
        ${standing.tier ? `<span class="tier-badge tier-${tierIndex(standing.tier) + 1}">${esc(standing.tier)}</span>` : ""}
        <strong class="rewards-rank">#${standing.rank} of ${data.rankedCount}</strong>
        <span>${standing.points} points · ${monthName}</span>
      </div>
      <p class="rewards-next">Paid on ${data.minPaidDays}+ separate days to qualify. ${lines.map(esc).join(" · ")}</p>`;
    }
    const reward = data.reward;
    let cardsHtml = "";
    if (reward) {
        const pickBy = new Date(reward.expiresAt).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" });
        const disabled = rewardBusy ? " disabled" : "";
        const rewardMonth = reward.month ? new Date(`${reward.month}-01T00:00:00Z`).toLocaleString("en", { month: "long", year: "numeric", timeZone: "UTC" }) : "";
        const active = state.currentEntitlement && new Date(state.currentEntitlement.expiresAt).getTime() > Date.now();
        cardsHtml = `<div class="reward-head"><strong>${esc(reward.tier)} free-time reward${rewardMonth ? ` · based on ${esc(rewardMonth)} rank #${reward.rank}` : ""}</strong><span>claim by ${esc(pickBy)}</span></div>
      <div class="reward-cards"><button class="reward-card reward-free" type="button" data-reward-free${disabled}>
        <span class="reward-kicker">Free</span><strong>${esc(duration(reward.freeSeconds))}</strong><span>${active ? "Adds to your current access" : "Starts when claimed on this device"}</span></button></div>`;
    }
    rewardsEl.innerHTML = `<article class="rewards-card">${standingHtml}${cardsHtml}</article>`;
    rewardsEl.classList.remove("hidden");
}
rewardsEl?.addEventListener("click", async (event) => {
    const target = event.target instanceof Element ? event.target.closest(".reward-card") : null;
    if (!target || rewardBusy || !rewardsData?.reward)
        return;
    const reward = rewardsData.reward;
    const planId = target.getAttribute("data-reward-plan");
    if (!state.hotspot?.mac) {
        showError("Connect to the CAPTYN WiFi network, then reopen this page to use your reward.");
        return;
    }
    rewardBusy = true;
    renderRewards();
    showError("");
    try {
        if (!planId) {
            const response = await fetch(api(`/loyalty/rewards/${encodeURIComponent(reward.id)}/free`), {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(rewardIdentity())
            });
            const payload = await response.json().catch(() => ({}));
            if (!response.ok)
                throw new Error(payload.error || "Unable to use this reward.");
            rewardsData.reward = null;
            renderRewards();
            showConnectedPanel(payload.data.entitlement, {
                heading: payload.data.extended ? "Free time added" : "Reward on",
                recoveryReference: payload.data.sourceReference,
                hideCredentials: Boolean(state.hotspot?.login),
                freshGrant: true
            });
        }
        else {
            showPaymentModal("connecting", "Sending prompt", "Sending prompt...");
            const response = await fetch(api(`/loyalty/rewards/${encodeURIComponent(reward.id)}/pay`), {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ ...rewardIdentity(), planId })
            });
            const payload = await response.json().catch(() => ({}));
            if (!response.ok)
                throw new Error(payload.error || "Unable to start M-PESA payment.");
            state.paymentId = payload.data.id;
            state.paymentStartedAt = Date.now();
            const message = payload.data.customerMessage || waitingMessage();
            showPaymentModal("connecting", "Check your phone", message);
            if (state.pollTimer)
                clearInterval(state.pollTimer);
            state.pollTimer = setInterval(pollPayment, 2500);
            setTimeout(pollPayment, 1000);
        }
    }
    catch (error) {
        hidePaymentModal();
        showError(friendlyError(error, "Unable to use this reward."));
    }
    finally {
        rewardBusy = false;
        renderRewards();
    }
});
function setNotifMenuOpen(open) {
    if (!notifMenu || !notifToggleBtn)
        return;
    notifMenu.classList.toggle("hidden", !open);
    notifToggleBtn.setAttribute("aria-expanded", open ? "true" : "false");
    if (!open || !notifUsername)
        return;
    const unread = notifItems.filter((item) => !item.readAt);
    if (!unread.length)
        return;
    unread.forEach((item) => { item.readAt = new Date().toISOString(); });
    renderNotifications();
    const access = state.currentEntitlement || loadRememberedAccess();
    if (access?.username && access.password) {
        void Promise.all(unread.map((item) => fetch(api(`/notifications/${item.id}/read`), {
            method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ username: access.username, password: access.password })
        }).catch(() => { })));
    }
}
notifToggleBtn?.addEventListener("click", (event) => {
    event.stopPropagation();
    setSettingsMenuOpen(false);
    setNotifMenuOpen(notifMenu.classList.contains("hidden"));
});
function handleCreditActivationClick(event) {
    const target = event.target;
    if (!(target instanceof HTMLElement))
        return;
    const button = target.closest("[data-activate-credit-id]");
    if (!(button instanceof HTMLElement))
        return;
    event.preventDefault();
    event.stopPropagation();
    void activateCredit(button.dataset.activateCreditId || "");
}
notifList?.addEventListener("click", handleCreditActivationClick);
creditOffers?.addEventListener("click", handleCreditActivationClick);
document.addEventListener("click", (event) => {
    const target = event.target;
    if (!(target instanceof HTMLElement))
        return;
    if (target.closest(".notif-control"))
        return;
    setNotifMenuOpen(false);
});
document.addEventListener("keydown", (event) => {
    if (event.key === "Escape")
        setNotifMenuOpen(false);
});
const basePath = window.location.pathname.startsWith("/wifi") ? "/wifi" : "";
const api = (path) => `${basePath}/api/public${path}`;
const FUNNEL_SESSION_KEY = "captynWifiFunnelSession";
function createFunnelSessionId() {
    return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (char) => {
        const random = Math.random() * 16 | 0;
        return (char === "x" ? random : (random & 0x3 | 0x8)).toString(16);
    });
}
function getFunnelSessionId() {
    try {
        let id = sessionStorage.getItem(FUNNEL_SESSION_KEY);
        if (!id) {
            id = createFunnelSessionId();
            sessionStorage.setItem(FUNNEL_SESSION_KEY, id);
        }
        return id;
    }
    catch (_error) {
        return createFunnelSessionId();
    }
}
const funnelSessionId = getFunnelSessionId();
const funnelSeenPlans = new Set();
let planViewObserver = null;
function trackFunnel(event, planId, fromPlanId) {
    try {
        const body = JSON.stringify({ sessionId: funnelSessionId, event, planId, fromPlanId });
        const url = api("/funnel/events");
        if (!navigator.sendBeacon?.(url, new Blob([body], { type: "application/json" }))) {
            void fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body, keepalive: true }).catch(() => { });
        }
    }
    catch (_error) { }
}
function trackPlanViews() {
    planViewObserver?.disconnect();
    const cards = Array.from(plansEl.querySelectorAll(".plan-card[data-plan-id]"));
    const recordView = (card) => {
        const planId = card.dataset.planId || "";
        if (!planId || funnelSeenPlans.has(planId))
            return;
        funnelSeenPlans.add(planId);
        trackFunnel("package_view", planId);
    };
    if (typeof IntersectionObserver === "undefined") {
        cards.forEach(recordView);
        return;
    }
    planViewObserver = new IntersectionObserver((entries, observer) => {
        for (const entry of entries) {
            if (entry.isIntersecting && entry.intersectionRatio >= 0.5) {
                recordView(entry.target);
                observer.unobserve(entry.target);
            }
        }
    }, { threshold: 0.5 });
    cards.forEach((card) => planViewObserver?.observe(card));
}
const servicePath = (path) => `${basePath}${path}`;
// "Failed to fetch" and friends mean the request never got through -- say
// that in plain words instead of showing the browser's error text.
function friendlyError(error, fallback) {
    const message = error instanceof Error ? error.message : typeof error === "string" ? error : "";
    if (!message)
        return fallback;
    if (/failed to fetch|networkerror|load failed|network request failed/i.test(message))
        return "Connection blip. Check you're on CAPTYN WiFi, then try again.";
    return message;
}
let alertScope = null;
let alertRun = null;
function showError(message, { scope = "general", action } = {}) {
    if (!message) {
        clearError(scope);
        return;
    }
    errorText.textContent = message;
    alertScope = scope;
    alertRun = action?.run ?? null;
    alertAction.textContent = action?.label ?? "";
    alertAction.classList.toggle("hidden", !action);
    alertBox.classList.remove("hidden");
    reportClientError(message, "shown");
}
// Clears the alert only if it belongs to `scope`; with no scope (the
// problem is solved, e.g. the device is online) it clears whatever is shown.
function clearError(scope) {
    if (scope && alertScope && alertScope !== scope)
        return;
    alertBox.classList.add("hidden");
    errorText.textContent = "";
    alertScope = null;
    alertRun = null;
}
alertDismiss.addEventListener("click", () => clearError());
alertAction.addEventListener("click", () => {
    const run = alertRun;
    clearError();
    run?.();
});
// Tells the API what went wrong on this device (see /client-errors).
function reportClientError(message, kind) {
    try {
        const body = JSON.stringify({ message: String(message).slice(0, 400), kind, deviceMac: state?.hotspot?.mac || null, page: location.pathname + location.search.slice(0, 200) });
        const url = api("/client-errors");
        if (!navigator.sendBeacon?.(url, new Blob([body], { type: "application/json" }))) {
            void fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body, keepalive: true }).catch(() => { });
        }
    }
    catch (_error) { }
}
window.addEventListener("error", (event) => reportClientError(`${event.message} @ ${event.filename}:${event.lineno}`, "exception"));
window.addEventListener("unhandledrejection", (event) => reportClientError(String(event.reason?.message || event.reason), "rejection"));
function money(value) { return `KSh ${Number(value || 0).toLocaleString()}`; }
function duration(seconds) {
    const value = Number(seconds || 0);
    if (value % 86400 === 0)
        return `${value / 86400} day${value / 86400 === 1 ? "" : "s"}`;
    if (value % 3600 === 0)
        return `${value / 3600} hour${value / 3600 === 1 ? "" : "s"}`;
    const totalMinutes = Math.round(value / 60);
    const hours = Math.floor(totalMinutes / 60);
    const minutes = totalMinutes % 60;
    if (hours === 0)
        return `${minutes} minute${minutes === 1 ? "" : "s"}`;
    return `${hours}h ${minutes}m`;
}
function esc(value) {
    return String(value ?? "").replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[char]));
}
function rateParts(rateLimit) {
    const match = /^([\d.]+)M\/([\d.]+)M$/i.exec(String(rateLimit || "").trim());
    if (!match)
        return { upload: 0, download: 0 };
    return { upload: Number(match[1]) || 0, download: Number(match[2]) || 0 };
}
// Customer labels show the configured 2x burst ceiling; sustained base rates
// remain in the RADIUS package configuration.
const BURST_MULTIPLIER = 2;
function friendlyRate(rateLimit) {
    const { upload, download } = rateParts(rateLimit);
    if (!download && !upload)
        return rateLimit ? esc(rateLimit) : "Standard speed";
    return `<span class="rate-pair" title="Brief burst maximum; reached when network capacity allows"><span class="rate-value">Up to ${download * BURST_MULTIPLIER} Mbps ↓</span><span class="rate-value">Up to ${upload * BURST_MULTIPLIER} Mbps ↑</span></span>`;
}
function rateBoostMarkup() {
    return '<span class="rate-boost" title="Brief speed burst up to twice the package speed when network capacity allows" aria-label="Brief 2× burst when network capacity allows">2× burst when capacity allows</span>';
}
function speedTierClass(_plan) { return "speed-custom"; }
function speedColorStyle(plan) {
    const { download } = rateParts(plan.rateLimit);
    const displayedMaxDownload = download * BURST_MULTIPLIER;
    const index = state.speedColors.findIndex((tier) => tier.maxMbps === null || displayedMaxDownload <= Number(tier.maxMbps));
    const color = state.speedColors[index < 0 ? state.speedColors.length - 1 : index]?.color || "#0891b2";
    return `--speed-color:${/^#[0-9a-fA-F]{6}$/.test(color) ? color : "#0891b2"}`;
}
function normalizeMpesaPhoneInput(raw) {
    const cleaned = String(raw || "").replace(/[^\d+]/g, "").replace(/^\++/, "+");
    let digits = cleaned.startsWith("+") ? cleaned.slice(1) : cleaned;
    // The field starts as "+254"; typing "254712..." after it doubles the code.
    if (/^254254[17]\d{8}$/.test(digits))
        digits = digits.slice(3);
    let normalized = "";
    if (/^254[17]\d{8}$/.test(digits))
        normalized = digits;
    else if (/^2540[17]\d{8}$/.test(digits))
        normalized = "254" + digits.slice(4);
    else if (/^0[17]\d{8}$/.test(digits))
        normalized = "254" + digits.slice(1);
    else if (/^[17]\d{8}$/.test(digits))
        normalized = "254" + digits;
    return normalized ? "+" + normalized : null;
}
function resetPhonePrefix() {
    if (!phoneInput.value.trim())
        phoneInput.value = "+254";
}
function attachPhoneNormalization(input) {
    input.addEventListener("focus", () => {
        if (!input.value.trim())
            input.value = "+254";
    });
    input.addEventListener("blur", () => {
        const normalized = normalizeMpesaPhoneInput(input.value);
        if (normalized)
            input.value = normalized;
        else if (!input.value.trim())
            input.value = "+254";
    });
    if (!input.value.trim())
        input.value = "+254";
}
phoneInput.addEventListener("focus", resetPhonePrefix);
phoneInput.addEventListener("blur", () => {
    const normalized = normalizeMpesaPhoneInput(phoneInput.value);
    if (normalized)
        phoneInput.value = normalized;
    else
        resetPhonePrefix();
});
resetPhonePrefix();
attachPhoneNormalization(receiptPhoneInput);
function readHotspotParams() {
    const search = new URLSearchParams(window.location.search);
    const login = search.get("hsLogin");
    if (!login)
        return null;
    return {
        login,
        orig: search.get("hsOrig") || "",
        mac: search.get("mac") || "",
        ip: search.get("ip") || "",
        error: search.get("error") || ""
    };
}
function portalReturnUrl() {
    // nginx already maps /wifi/ onto the API's /portal/, so "/wifi/portal/"
    // became /portal/portal/ -- a 404 right after a successful login.
    const path = window.location.pathname.startsWith("/wifi") ? "/wifi/" : "/portal/";
    return new URL(path, window.location.origin).toString();
}
// For the hidden auto-connect attempt, redirecting to the OS's own original
// probe URL (msftconnecttest.com, connectivitycheck.gstatic.com, etc.) once
// login succeeds helps that OS notice it now has real internet and clear
// its own "no internet" warning -- and it's invisible to the user either
// way, since it happens inside a hidden iframe. But for the *visible*
// top-level path (the manual "Tap to connect" fallback), landing the
// user's whole tab on one of those near-blank probe pages instead of back
// on our own "you're connected" screen is a bad landing, so that path
// always prefers our own portal regardless of what triggered the redirect.
function hotspotRedirectDestination({ preferOrig = true } = {}) {
    if (preferOrig && state.hotspot?.orig)
        return state.hotspot.orig;
    return portalReturnUrl();
}
// Chrome (and other browsers) block *form* submissions from an HTTPS page
// to a plain-HTTP action with a full-page "not secure" interstitial --
// MikroTik's hotspot login endpoint is inherently plain HTTP, and there is
// no way to make that secure short of the router terminating TLS itself.
// Worse, when that happened inside the hidden iframe below (the silent
// auto-connect attempt), the warning rendered somewhere the user could
// never see or dismiss, so the attempt just hung forever. A plain
// GET navigation (iframe.src / window.location.href, not a <form> element)
// isn't treated as a "form" by that check, so it loads normally instead.
function autoCompleteHotspotLogin(username, password, { topLevel = false } = {}) {
    const hotspot = state.hotspot;
    if (!hotspot?.login)
        return;
    const params = new URLSearchParams({ username, password, dst: hotspotRedirectDestination({ preferOrig: !topLevel }), popup: "false" });
    const separator = hotspot.login.includes("?") ? "&" : "?";
    const url = hotspot.login + separator + params.toString();
    if (topLevel) {
        window.location.href = url;
        return;
    }
    let iframe = document.querySelector('iframe[data-hs-auto-login]');
    if (!iframe) {
        iframe = document.createElement("iframe");
        iframe.dataset.hsAutoLogin = "true";
        iframe.style.display = "none";
        document.body.appendChild(iframe);
    }
    iframe.src = url;
}
// Deliberately NOT gstatic.com/generate_204 — that's the exact URL Android's
// own OS-level captive-portal detector uses, so hotspot walled gardens
// commonly allow it through even before login (so Android doesn't nag with a
// "no internet" warning on the login page). Fetching it here would give a
// false "connected" reading for a device that's only got walled-garden
// access, not real internet. 1.1.1.1 is a raw IP (skips DNS-based walled
// garden rules entirely) and isn't a domain hotspots special-case allow.
function checkInternetReachable(timeoutMs) {
    return new Promise((resolve) => {
        const controller = new AbortController();
        const timer = setTimeout(() => { controller.abort(); resolve(false); }, timeoutMs);
        fetch("https://1.1.1.1/cdn-cgi/trace", { mode: "no-cors", cache: "no-store", signal: controller.signal })
            .then(() => { clearTimeout(timer); resolve(true); })
            .catch(() => { clearTimeout(timer); resolve(false); });
    });
}
// Is this device signed in on CAPTYN WiFi? The router decides: a phone that
// also has mobile data reaches the internet with its WiFi not signed in,
// and used to be told "You're connected". Reaching the internet is only the
// fallback when the router can't be asked (or there's no device MAC).
async function deviceSignedInOnRouter() {
    const mac = state.hotspot?.mac;
    if (!mac)
        return null;
    // A hung request on a busy evening used to stall the whole check.
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
        const response = await fetch(api("/hotspot/device-online"), {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ deviceMac: mac, ip: state.hotspot?.ip || undefined }),
            signal: controller.signal
        });
        if (!response.ok)
            return null;
        const signedIn = (await response.json())?.data?.signedIn;
        return typeof signedIn === "boolean" ? signedIn : null;
    }
    catch (_error) {
        return null;
    }
    finally {
        clearTimeout(timer);
    }
}
async function isOnlineOnWifi(timeoutMs) {
    const router = await deviceSignedInOnRouter();
    if (router !== null)
        return router;
    return checkInternetReachable(timeoutMs);
}
// After "You're connected": check again, and if the router says this device
// isn't signed in after all, offer Tap to connect instead of leaving the
// customer staring at a connected screen with no internet.
function verifyConnectedLater(username, password, statusEl, formEl) {
    if (!state.hotspot?.mac)
        return;
    for (const delay of [5000, 15000, 30000, 60000]) {
        setTimeout(async () => {
            if ((await deviceSignedInOnRouter()) !== false)
                return;
            setConnectState(statusEl, formEl, "failed", "This device isn't signed in yet. Tap to connect.");
            showManualConnectFallback(username, password, {
                placement: manualConnectPlacement(),
                message: "Not connected yet. Tap to connect.",
                buttonLabel: "Tap to connect"
            });
        }, delay);
    }
}
async function waitForConnection(maxAttempts, intervalMs, checkTimeoutMs = 1500) {
    for (let attempt = 0; attempt < maxAttempts; attempt++) {
        if (await isOnlineOnWifi(checkTimeoutMs))
            return true;
        await new Promise((resolve) => setTimeout(resolve, intervalMs));
    }
    return false;
}
function setConnectState(statusEl, formEl, state, message) {
    statusEl.className = `status-text connect-state ${state}`;
    statusEl.textContent = message || "";
    if (formEl) {
        const disable = state === "connecting";
        Array.from(formEl.elements).forEach((el) => {
            if (el instanceof HTMLInputElement || el instanceof HTMLButtonElement || el instanceof HTMLSelectElement || el instanceof HTMLTextAreaElement) {
                el.disabled = disable;
            }
        });
    }
}
function showPaymentModal(kind, title, message) {
    if (kind === "bad")
        reportClientError(`${title}: ${message || ""}`, "payment");
    paymentModal.classList.remove("hidden");
    const iconClass = kind === "connecting" || kind === "paid" ? "spin" : kind === "ok" ? "ok" : kind === "welcome-used" ? "laugh-cry" : kind === "add-device" ? "add-device" : "bad";
    paymentModalIcon.className = `payment-modal-icon ${iconClass}`;
    paymentModalIcon.textContent = kind === "welcome-used" ? "\u{1F62D}" : kind === "add-device" ? "\u{1F4F1}" : "";
    paymentModalTitle.textContent = title;
    paymentModalMessage.textContent = message || "";
    paymentModalCancelBtn.classList.toggle("hidden", kind !== "connecting" && kind !== "add-device" && kind !== "pending");
    paymentModalCancelBtn.textContent = kind === "add-device" ? "Use another number" : kind === "pending" ? "Cancel it and pay again" : "Cancel";
    paymentModalAddBtn.classList.toggle("hidden", kind !== "add-device");
    paymentModalRetryBtn.classList.toggle("hidden", kind !== "bad" && kind !== "welcome-used" && kind !== "pending");
    paymentModalRetryBtn.textContent = kind === "welcome-used" ? "Browse packages →" : kind === "pending" ? "Keep waiting" : "Try Again";
    // A countdown from an earlier failure never carries into a new message.
    if (resendTimer) {
        clearInterval(resendTimer);
        resendTimer = null;
    }
    paymentModalRetryBtn.disabled = false;
}
function hidePaymentModal() {
    paymentModal.classList.add("hidden");
}
function paymentActionLabel(plan = currentPlan()) {
    return Number(plan?.priceKsh || 0) === 0 ? "Start Free Access" : "Pay Now";
}
function resetPaymentAttempt() {
    if (state.pollTimer) {
        clearInterval(state.pollTimer);
        state.pollTimer = null;
    }
    state.paymentId = "";
    payButton.disabled = false;
    payButton.textContent = paymentActionLabel();
    setConnectState(paymentStatus, null, "", "");
    hidePaymentModal();
}
function formatTimeLeft(remainingMs) {
    if (remainingMs <= 0)
        return "Expired";
    const totalMinutes = Math.ceil(remainingMs / 60000);
    const days = Math.floor(totalMinutes / 1440);
    const hours = Math.floor((totalMinutes % 1440) / 60);
    const minutes = totalMinutes % 60;
    if (days > 0)
        return `${days}d ${hours}h left`;
    if (hours > 0)
        return `${hours}h ${minutes}m left`;
    if (minutes > 1)
        return `${minutes} minutes left`;
    return "Less than a minute left";
}
function formatDuration(totalSeconds) {
    const totalMinutes = Math.round(Number(totalSeconds || 0) / 60);
    const hours = Math.floor(totalMinutes / 60);
    const minutes = totalMinutes % 60;
    if (hours > 0 && minutes > 0)
        return `${hours}h ${minutes}m`;
    if (hours > 0)
        return `${hours}h`;
    if (minutes > 0)
        return `${minutes}m`;
    return "under a minute";
}
// Reflects outageCredit.ts's pause/credit tracking: `pausedSince` is set
// while this device's access is currently paused for a network outage (not
// yet credited -- that only happens once it resumes), and
// `totalCreditedSeconds` is every credit already applied to this
// entitlement's expiry from past outages. Only one of these is ever shown
// at a time since a paused entitlement's own gap isn't credited yet.
function renderOutageNote(entitlement) {
    if (!accessOutageNote)
        return;
    if (entitlement.pausedSince) {
        accessOutageNote.textContent = `Paused since ${new Date(entitlement.pausedSince).toLocaleString()} due to a network outage — this time will be added back once you're reconnected.`;
        accessOutageNote.classList.remove("hidden", "credited");
        accessOutageNote.classList.add("paused");
        return;
    }
    const creditedSeconds = Number(entitlement.totalCreditedSeconds || 0);
    if (creditedSeconds > 0) {
        accessOutageNote.textContent = `${formatDuration(creditedSeconds)} credited back for past network outages.`;
        accessOutageNote.classList.remove("hidden", "paused");
        accessOutageNote.classList.add("credited");
        return;
    }
    accessOutageNote.textContent = "";
    accessOutageNote.classList.add("hidden");
    accessOutageNote.classList.remove("paused", "credited");
}
// Renders the customer's registered-device list (see WifiEntitlementDevice
// on the backend). This is separate from RADIUS's own Simultaneous-Use
// concurrent-session cap -- that keeps working regardless of what's shown
// here -- this list only controls whether a device gets remembered for
// frictionless auto-reconnect next time.
function renderDeviceList(entitlement) {
    const devices = entitlement.devices || [];
    const limit = Number(entitlement.deviceLimit || 1);
    // A full package: signing a device out doesn't free its slot (every device
    // used counts), so no Sign out buttons -- the notice offers what works.
    const atLimit = accessDevices.classList.contains("at-limit");
    accessDevices.classList.remove("hidden");
    accessDevicesFeedback.classList.add("hidden");
    // A 1-device package shows just its device: a count and a code for
    // "another device" read as if a second device could join. Multi-device
    // packages show devices used out of how many different ones they allow.
    const multiDevice = limit > 1;
    accessDevicesCount.textContent = multiDevice ? `${devices.length}/${entitlement.deviceCap || limit} used` : "";
    // Package Upgrade now covers both a higher tier and adding devices, with
    // one shared upgrade limit for the term. Keep the legacy add-device panel
    // wired for older portal bundles, but show only the unified action.
    addDeviceBtn.classList.add("hidden");
    packageUpgradeBtn.classList.toggle("hidden", Boolean(entitlement.packageUpgradedAt));
    const devicesLabel = document.getElementById("access-devices-label");
    if (devicesLabel)
        devicesLabel.textContent = multiDevice ? "Devices" : "Device";
    accessDevicesList.innerHTML = devices.length
        ? devices
            .map((device) => {
            const isThisDevice = device.deviceMac === currentDeviceMac();
            return `<div class="device-row">
            <span class="mono">${esc(device.deviceMac)}</span>
            ${isThisDevice ? '<span class="device-tag">This device</span>' : ""}
            ${device.signedOut
                ? '<span class="device-tag signed-out">Signed out</span>'
                : isThisDevice || atLimit
                    ? ""
                    : `<button class="link-btn" type="button" data-remove-device-mac="${esc(device.deviceMac)}">Sign out</button>`}
          </div>`;
        })
            .join("")
        : '<div class="device-row-empty">No devices registered yet.</div>';
    accessConnectCodeValue.textContent = entitlement.connectCode || "";
    accessConnectCode.classList.toggle("hidden", !entitlement.connectCode || !multiDevice);
}
function hideDeviceLimitNotice() {
    accessDevicesNotice.classList.add("hidden");
    accessDevicesNotice.textContent = "";
    accessDevices.classList.remove("at-limit");
    document.getElementById("access-devices-limit-actions")?.classList.add("hidden");
}
// state.currentEntitlement is normally set by showConnectedPanel, but
// rememberDeviceForEntitlement can also fire from flows that haven't shown
// that panel yet (manual login, receipt code, promo claim) -- synthesize a
// minimal placeholder in that case so the device list still has
// username/password to act on (e.g. for the Remove button).
function showDeviceLimitNotice(message, devices, deviceLimit, username, password, deviceCap) {
    if (!state.currentEntitlement) {
        state.currentEntitlement = { username, password, expiresAt: "" };
    }
    state.currentEntitlement.devices = devices;
    if (deviceLimit)
        state.currentEntitlement.deviceLimit = deviceLimit;
    if (deviceCap)
        state.currentEntitlement.deviceCap = deviceCap;
    accessDevices.classList.remove("hidden");
    accessDevices.classList.add("at-limit");
    const active = devices.filter((device) => !device.signedOut).length;
    accessDevicesNotice.textContent = devices.length && deviceCap
        ? `Full: in use on ${active} device${active === 1 ? "" : "s"}, ${deviceCap} used in total. Or open it on one of these.`
        : message;
    accessDevicesNotice.classList.remove("hidden");
    const actions = document.getElementById("access-devices-limit-actions");
    if (actions) {
        actions.classList.remove("hidden");
        // Hide the duplicate upgrade link below; "Add this device" is the upgrade.
        packageUpgradeBtn.classList.add("hidden");
    }
    renderDeviceList(state.currentEntitlement);
    if (actions)
        packageUpgradeBtn.classList.add("hidden");
}
document.getElementById("limit-add-device-btn")?.addEventListener("click", () => {
    packageUpgradeBtn.click();
    packageUpgradePanel.scrollIntoView({ behavior: "smooth", block: "center" });
});
document.getElementById("limit-buy-btn")?.addEventListener("click", () => {
    hideDeviceLimitNotice();
    showPackages();
});
async function removeDevice(mac) {
    const entitlement = state.currentEntitlement;
    if (!entitlement)
        return;
    // Signing out the device you're holding goes through the full sign-out
    // (clears saved access) instead of being re-registered below.
    if (mac === currentDeviceMac()) {
        signOutDeviceBtn.click();
        return;
    }
    try {
        const response = await fetch(api("/entitlements/remove-device"), {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ username: entitlement.username, password: entitlement.password, deviceMac: mac })
        });
        const payload = await response.json().catch(() => ({}));
        if (!response.ok)
            throw new Error(payload.error || "Couldn't sign that device out.");
        entitlement.devices = (entitlement.devices || []).map((device) => (device.deviceMac === mac ? { ...device, signedOut: true } : device));
        hideDeviceLimitNotice();
        renderDeviceList(entitlement);
        // Freed a slot -- make sure this device is recorded on the package.
        await rememberDeviceForEntitlement(entitlement.username, entitlement.password, { rejoin: true });
    }
    catch (error) {
        showError(friendlyError(error, "Couldn't sign that device out."));
    }
}
document.addEventListener("click", (event) => {
    const target = event.target;
    if (!(target instanceof HTMLElement))
        return;
    const button = target.closest("[data-remove-device-mac]");
    if (!(button instanceof HTMLElement))
        return;
    event.preventDefault();
    void removeDevice(button.dataset.removeDeviceMac || "");
});
function clockLabel(remainingMs) {
    const totalMinutes = Math.max(0, Math.floor(remainingMs / 60000));
    const days = Math.floor(totalMinutes / 1440);
    const hours = Math.floor((totalMinutes % 1440) / 60);
    const minutes = totalMinutes % 60;
    if (days > 0)
        return `${days}d ${hours}h`;
    if (hours > 0)
        return `${hours}h ${String(minutes).padStart(2, "0")}m`;
    if (totalMinutes > 0)
        return `${minutes}m`;
    return `${Math.max(0, Math.floor(remainingMs / 1000))}s`;
}
// Time left as a ring: the arc is the share of the package still to run.
const CLOCK_CIRCUMFERENCE = 2 * Math.PI * 48;
function updateAccessTimeLeft(remainingMs, totalMs) {
    if (!accessTimeLeft)
        return;
    const share = totalMs && totalMs > 0 ? Math.min(1, Math.max(0, remainingMs / totalMs)) : 1;
    accessTimeLeft.innerHTML = `<svg viewBox="0 0 120 120" aria-hidden="true">
      <circle class="clock-track" cx="60" cy="60" r="48"/>
      <circle class="clock-fill" cx="60" cy="60" r="48" stroke-dasharray="${CLOCK_CIRCUMFERENCE.toFixed(1)}" stroke-dashoffset="${(CLOCK_CIRCUMFERENCE * (1 - share)).toFixed(1)}"/>
    </svg>
    <span class="clock-center"><strong>${esc(clockLabel(remainingMs))}</strong><small>left</small></span>`;
}
function startExpiryWatch(expiresAt, startsAt) {
    const target = new Date(expiresAt).getTime();
    const start = startsAt ? new Date(startsAt).getTime() : NaN;
    const totalMs = Number.isFinite(start) ? target - start : undefined;
    if (!Number.isFinite(target))
        return;
    if (state.expiryTimer)
        clearInterval(state.expiryTimer);
    // Topping up takes noticing plus ~20s of M-PESA; warn early enough.
    const WARN_MS = 10 * 60 * 1000;
    function tick() {
        const remainingMs = target - Date.now();
        updateAccessTimeLeft(remainingMs, totalMs);
        if (remainingMs <= 0) {
            expiryBanner.classList.remove("hidden");
            expiryBanner.classList.add("expired");
            expiryBanner.querySelector(".expiry-message").textContent = "Your WiFi access has expired — buy a new package to get back online.";
            clearInterval(state.expiryTimer);
            state.expiryTimer = null;
            clearRememberedAccess();
            return;
        }
        if (remainingMs <= WARN_MS) {
            expiryBanner.classList.remove("hidden");
            const totalSeconds = Math.ceil(remainingMs / 1000);
            const mm = Math.floor(totalSeconds / 60);
            const ss = String(totalSeconds % 60).padStart(2, "0");
            expiryCountdown.textContent = `${mm}:${ss}`;
        }
    }
    tick();
    state.expiryTimer = setInterval(tick, 1000);
}
function setDeviceFeedback(message, tone) {
    accessDevicesFeedback.textContent = message;
    accessDevicesFeedback.className = `access-devices-feedback ${tone}`;
    accessDevicesFeedback.classList.remove("hidden");
}
// Links this device to the package before signing in, so the returning-
// device lookup recognises it next time. Devices are recorded on the
// package by FreeRADIUS at sign-in regardless; a 409 here means the package
// has used its allowance of different devices.
// rejoin: this is a deliberate "use this package here" (paying, entering
// the device code, typing the package's login), which may bring back a
// device that was signed out. A remembered package re-linking itself
// passes false, so a sign-out sticks. Returns "signed_out" when the server
// refused for that reason.
async function rememberDeviceForEntitlement(username, password, { rejoin = false } = {}) {
    const mac = state.hotspot?.mac;
    if (!mac)
        return;
    try {
        const response = await fetch(api("/entitlements/link-device"), {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ username, password, deviceMac: mac, rejoin })
        });
        const payload = await response.json().catch(() => ({}));
        if (response.status === 409 && payload.error === "DEVICE_SIGNED_OUT")
            return "signed_out";
        if (response.status === 409) {
            showDeviceLimitNotice(payload.message || "This package has reached its device limit.", payload.data?.devices || [], payload.data?.deviceLimit, username, password, payload.data?.deviceCap);
            return;
        }
        hideDeviceLimitNotice();
        if (response.ok && payload.data?.devices) {
            if (!state.currentEntitlement)
                state.currentEntitlement = { username, password, expiresAt: "" };
            state.currentEntitlement.devices = payload.data.devices;
            if (payload.data.deviceLimit)
                state.currentEntitlement.deviceLimit = payload.data.deviceLimit;
            if (payload.data.deviceCap)
                state.currentEntitlement.deviceCap = payload.data.deviceCap;
            renderDeviceList(state.currentEntitlement);
        }
    }
    catch (_error) {
        // Best-effort -- never block the connection on this.
    }
}
// Saved before leaving for the router, so the page the router sends the
// device back to (/wifi/, no hotspot params) opens on the connected screen.
// Package status needs the package's login (in the body, never the URL).
function fetchEntitlementStatus(username, password) {
    return fetch(api("/entitlements/status"), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username, password })
    });
}
async function saveAccessBeforeLeaving(username, password) {
    try {
        const response = await fetchEntitlementStatus(username, password);
        const data = response.ok ? (await response.json())?.data : null;
        if (data?.expiresAt)
            saveRememberedAccess({ username, password, expiresAt: data.expiresAt, startsAt: data.startsAt, deviceLimit: data.deviceLimit });
    }
    catch (_error) { }
}
const FRESH_CONNECT_DELAY_SECONDS = 5;
function connectFreshGrantNow() {
    if (!pendingFreshConnect)
        return;
    const credentials = pendingFreshConnect;
    pendingFreshConnect = null;
    if (freshConnectInterval)
        clearInterval(freshConnectInterval);
    freshConnectInterval = null;
    accessConnectPrompt.classList.add("hidden");
    accessConnectNow.disabled = false;
    if (tapConnectCredentials)
        accessTapConnect.classList.remove("hidden");
    noteAutoSignIn();
    setTimeout(() => {
        showManualConnectFallback(credentials.username, credentials.password, {
            placement: manualConnectPlacement(),
            message: "If this device didn't connect, tap below.",
            buttonLabel: "Tap to connect"
        });
    }, 4000);
    autoCompleteHotspotLogin(credentials.username, credentials.password, { topLevel: true });
}
function holdFreshGrantConnection(username, password) {
    if (freshConnectInterval)
        clearInterval(freshConnectInterval);
    pendingFreshConnect = { username, password };
    accessConnectNow.disabled = false;
    accessConnectPrompt.classList.remove("hidden");
    accessTapConnect.classList.add("hidden");
    let secondsLeft = FRESH_CONNECT_DELAY_SECONDS;
    const renderCountdown = () => {
        accessConnectMessage.textContent = `Copy your device code or add another device before connecting. Wi-Fi will connect automatically in ${Math.floor(secondsLeft / 60)}:${String(secondsLeft % 60).padStart(2, "0")}.`;
    };
    renderCountdown();
    freshConnectInterval = window.setInterval(() => {
        if (!pendingFreshConnect)
            return;
        secondsLeft -= 1;
        if (secondsLeft <= 0) {
            connectFreshGrantNow();
            return;
        }
        renderCountdown();
    }, 1000);
}
accessConnectNow.addEventListener("click", connectFreshGrantNow);
access.addEventListener("click", (event) => {
    if (!pendingFreshConnect || !(event.target instanceof HTMLElement))
        return;
    if (event.target.closest("#access-connect-now"))
        return;
    // Only a deliberate action (copying the code, adding a device) holds the
    // connection; a stray tap on the panel used to stop the countdown for good.
    if (!event.target.closest("button, a, input, select"))
        return;
    if (freshConnectInterval)
        clearInterval(freshConnectInterval);
    freshConnectInterval = null;
    accessConnectMessage.textContent = "Take your time. Wi-Fi will connect when you tap Connect now.";
});
// ok: signed in. refused: RADIUS said no, with why -- show it here rather
// than sending the device through the router page to hear the same thing.
async function signInFromServer(username, password, deviceMac) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10000);
    try {
        const response = await fetch(api("/entitlements/sign-in-device"), {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ username, password, deviceMac }),
            signal: controller.signal
        });
        if (response.ok)
            return { ok: true };
        const payload = await response.json().catch(() => ({}));
        return { ok: false, refused: payload.error === "SIGN_IN_REFUSED" ? String(payload.message || "") : undefined };
    }
    catch (_error) {
        return { ok: false };
    }
    finally {
        clearTimeout(timer);
    }
}
function startSignInTiming(trigger) {
    const started = performance.now();
    const steps = {};
    let sent = false;
    return {
        mark(step) { steps[step] = Math.round(performance.now() - started); },
        report(path, outcome) {
            if (sent)
                return;
            sent = true;
            const body = JSON.stringify({ trigger, path, outcome, totalMs: Math.round(performance.now() - started), steps });
            try {
                if (navigator.sendBeacon?.(api("/sign-in-timing"), new Blob([body], { type: "application/json" })))
                    return;
            }
            catch (_error) { }
            void fetch(api("/sign-in-timing"), { method: "POST", headers: { "Content-Type": "application/json" }, body, keepalive: true }).catch(() => { });
        }
    };
}
async function attemptAutoConnect(username, password, statusEl, formEl, { freshGrant = false, holdBeforeConnect = freshGrant, rejoin = freshGrant } = {}) {
    const timing = startSignInTiming(freshGrant ? "new_access" : rejoin ? "manual" : "returning");
    const alreadyOnline = freshGrant ? false : await isOnlineOnWifi(900);
    timing.mark("online_check");
    if (!alreadyOnline && state.hotspot?.login) {
        setConnectState(statusEl, formEl, "connecting", "Signing this device in...");
        // Registered first, so a deliberate rejoin clears a past sign-out before
        // anything asks the router to sign this device in.
        const [linked] = await Promise.all([rememberDeviceForEntitlement(username, password, { rejoin }), saveAccessBeforeLeaving(username, password)]);
        timing.mark("registered");
        if (linked === "signed_out") {
            timing.report("none", "signed_out");
            setConnectState(statusEl, formEl, "failed", "This device was signed out of the package. Enter the device code to use it here again.");
            return;
        }
    }
    // Preferred: the server signs this device in through the router, so the
    // customer goes online without leaving this page (no countdown, no router
    // login page). Anything short of a yes falls back to the router page.
    let serverSignedIn = false;
    if (!alreadyOnline && state.hotspot?.mac) {
        let server = await signInFromServer(username, password, state.hotspot.mac);
        if (server.refused && hotspotRefusal(server.refused).action === "retry") {
            // The router was still signing this device in: give it a moment.
            await new Promise((resolve) => setTimeout(resolve, 3000));
            server = await signInFromServer(username, password, state.hotspot.mac);
        }
        serverSignedIn = server.ok;
        timing.mark(serverSignedIn ? "server_signed_in" : "server_sign_in_failed");
        if (server.refused) {
            timing.report("server", "refused");
            const refusal = showHotspotRefusal(server.refused);
            setConnectState(statusEl, formEl, "failed", refusal.message);
            return;
        }
    }
    // The router's login page is plain http and this portal is https, so a
    // hidden-iframe login is blocked as mixed content by browsers and
    // captive-portal webviews -- it never reached the router, and customers
    // only got online by finding "Tap to connect". Go to the router for real:
    // it signs the device in and redirects back to /wifi/. The fallback button
    // still appears if the navigation hasn't happened after a few seconds.
    if (!alreadyOnline && !serverSignedIn && state.hotspot?.login) {
        timing.report("router", "redirected_to_router");
        if (holdBeforeConnect) {
            updateAccessCopy("Package ready");
            holdFreshGrantConnection(username, password);
            return;
        }
        noteAutoSignIn();
        setTimeout(() => {
            showManualConnectFallback(username, password, {
                placement: manualConnectPlacement(),
                message: "If this device didn't connect, tap below.",
                buttonLabel: "Tap to connect"
            });
        }, 4000);
        autoCompleteHotspotLogin(username, password, { topLevel: true });
        return;
    }
    const ok = alreadyOnline || (await waitForConnection(8, 450, 900));
    timing.mark("online_confirmed");
    timing.report(serverSignedIn ? "server" : alreadyOnline ? "already_online" : "none", ok ? "connected" : "not_online");
    if (ok) {
        hideManualConnectFallback();
        clearError();
        // Say so the moment it's true; the package details below fill in after.
        setConnectState(statusEl, formEl, "connected", "You're connected.");
        verifyConnectedLater(username, password, statusEl, formEl);
        let expiresAt = null;
        let deviceLimit;
        let devices = [];
        let connectCode;
        let deviceCap;
        let startsAt;
        try {
            const [statusResponse, , devicesResponse] = await Promise.all([
                fetchEntitlementStatus(username, password),
                rememberDeviceForEntitlement(username, password, { rejoin }),
                fetch(api("/entitlements/devices/list"), {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ username, password })
                })
            ]);
            const data = statusResponse.ok ? (await statusResponse.json())?.data : null;
            expiresAt = data?.expiresAt || null;
            startsAt = data?.startsAt;
            deviceLimit = data?.deviceLimit;
            const devicesData = devicesResponse.ok ? (await devicesResponse.json())?.data : null;
            devices = devicesData?.devices || [];
            connectCode = devicesData?.connectCode;
            deviceCap = devicesData?.deviceCap;
        }
        catch (_error) { }
        if (expiresAt) {
            showConnectedPanel({ username, password, expiresAt, startsAt, deviceLimit, devices, connectCode, deviceCap }, { heading: "You're connected", message: "You're all set. You can browse now.", skipAutoConnect: true, confirmedOnline: true });
        }
        else {
            hideManualConnectFallback();
            setConnectState(statusEl, formEl, "connected", "You're connected. You can close this page.");
        }
    }
    else {
        updateAccessCopy("Access active");
        // Was "...is taking longer than expected" -- misleading when the retry
        // loop actually fails fast (a walled garden that resets blocked traffic
        // immediately rather than timing out silently makes this happen in a
        // couple seconds, not "longer"). Say what's actually true instead.
        setConnectState(statusEl, formEl, "failed", "Automatic sign-in didn't go through. Tap Connect below to finish.");
        showManualConnectFallback(username, password, {
            placement: manualConnectPlacement(),
            message: "Your access is active. Tap Connect to complete WiFi sign-in on this device.",
            buttonLabel: "Tap to connect"
        });
    }
}
const MOBILE_SHEET_QUERY = window.matchMedia("(max-width: 980px)");
function openCheckoutSheet() {
    if (!MOBILE_SHEET_QUERY.matches)
        return;
    checkoutPanel.classList.add("open");
    checkoutBackdrop.classList.add("open");
    document.body.classList.add("sheet-open");
}
function closeCheckoutSheet() {
    checkoutPanel.classList.remove("open");
    checkoutBackdrop.classList.remove("open");
    document.body.classList.remove("sheet-open");
}
checkoutCloseBtn?.addEventListener("click", closeCheckoutSheet);
checkoutBackdrop?.addEventListener("click", closeCheckoutSheet);
function currentPlan() {
    return state.plans.find((plan) => plan.id === state.selectedPlanId) || null;
}
function setStep(active) {
    const order = ["package", "mpesa", "access"];
    const activeIndex = order.indexOf(active);
    document.querySelectorAll(".step").forEach((step) => {
        const index = order.indexOf(step.dataset.step || "");
        step.classList.toggle("active", index === activeIndex);
        step.classList.toggle("done", activeIndex > index);
    });
}
function planCategory(plan) {
    return plan?.category === "limited" || Number(plan?.priceKsh || 0) === 0 ? "limited" : "standard";
}
function isWelcomePlan(plan) {
    return String(plan.name || "").toLowerCase() === "captyn welcome";
}
// A plan's family (mirrors classifyFamily() in dynamicPlanEngine.ts server-
// side, kept in sync by hand since the backend and this browser bundle
// don't share a module) is its fixed product identity -- Everyday/Fast/
// Gulfstream/Flash each own one value axis the governor is allowed to
// flex, so the family a plan belongs to doesn't change just because
// traffic pushed its current speed into a different Mbps range this hour.
function classifyFamily(name) {
    const n = String(name || "").toLowerCase();
    if (n.includes("gulfstream"))
        return "gulfstream";
    if (n.includes("highspeed"))
        return "fast";
    if (n.includes("epl"))
        return "occasion";
    if (n.includes("flash"))
        return "flash";
    return "everyday";
}
// The stored plan name (e.g. "Gulfstream 3 HR") is a fixed baseline label,
// but with dynamic pricing its actual speed/duration moves with traffic --
// keeping that name on screen means the title itself can claim a tier the
// plan isn't currently in. Displayed title is regenerated from the plan's
// family + duration instead. Exempt: non-speed-tiered plans (free access,
// occasion-based like EPL match day), since those aren't claiming anything
// about current speed -- and manualPricing plans, since dynamicPlanEngine
// never flexes those (excluded from mirroring on purpose), so there's no
// drift for the name to misrepresent. The admin's chosen name is the whole
// point of pinning a price manually; show it as-is until they untick it.
function displayPlanName(plan) {
    if (isWelcomePlan(plan) || planCategory(plan) === "limited" || plan.manualPricing)
        return plan.name;
    if (String(plan.name || "").toLowerCase().includes("epl"))
        return plan.name;
    const tier = speedTierForPlan(plan);
    return `${tier ? tier.label : "Standard"} · ${duration(plan.durationSeconds)}`;
}
function promotedBadge(plan) {
    const name = String(plan.name || "").toLowerCase();
    if (name === "cruise 4 hr")
        return "Recommended";
    if (name === "cruise weekly")
        return "Best value";
    // "Top speed" reflects the plan's *current* dynamic speed tier, not a
    // fixed name -- whichever plans are actually fastest right now earn it,
    // not whichever plan happened to be fastest at its baseline price.
    if (speedTierForPlan(plan)?.key === "gulfstream")
        return "Top speed";
    return "";
}
// Pitch copy keyed off the plan's current speed tier (same bucketing the
// speed tabs use) instead of its name -- a plan's rateLimit moves with
// traffic now, so a name-based pitch ("Top-speed access...") can end up
// describing a plan that's actually been throttled into a slower tier, or
// vice versa. Only non-speed claims (occasion, price tier) stay name-based.
function speedTierPitch(plan) {
    const tierKey = speedTierForPlan(plan)?.key;
    if (tierKey === "gulfstream")
        return "Top-speed access for heavy downloads, uploads, and urgent work.";
    if (tierKey === "fast")
        return "Faster access for calls, uploads, and heavier browsing.";
    if (tierKey === "everyday")
        return "Balanced access for browsing, TikTok, messaging and everyday use.";
    if (tierKey === "flash")
        return "Quick, affordable access for short sessions.";
    return "Clear speed and time for everyday browsing.";
}
function planTone(plan) {
    const name = String(plan.name || "").toLowerCase();
    const badge = promotedBadge(plan);
    if (isWelcomePlan(plan))
        return { badge, pitch: "Free welcome access while support checks the live network." };
    if (planCategory(plan) === "limited")
        return { badge, pitch: "Quick access for chats, updates, and light browsing." };
    if (name.includes("epl"))
        return { badge, pitch: "Built for match day — smooth HD streaming, no buffering." };
    if (name.includes("monthly"))
        return { badge, pitch: `${speedTierPitch(plan)} Billed for the full month.` };
    return { badge, pitch: speedTierPitch(plan) };
}
function formatKsh(value) {
    return value < 10 ? String(Math.round(value * 10) / 10) : String(Math.round(value));
}
// The line under the price says what the money buys, so cards can be
// compared at a glance: cost per hour (or per day), and for faster
// packages how much faster than standard.
function planValueLine(plan, price = Number(plan.priceKsh || 0)) {
    const hours = Number(plan.durationSeconds || 0) / 3600;
    if (!hours || !price)
        return "";
    const rate = hours >= 24 ? `KSh ${formatKsh(price / (hours / 24))}/day` : `KSh ${formatKsh(price / hours)}/hr`;
    if (!isFastPlan(plan))
        return rate;
    const multiple = rateParts(plan.rateLimit).download / standardDownloadMbps();
    return `${formatKsh(multiple)}× standard speed · ${rate}`;
}
// devices: price and describe the card for this many devices (the
// "Multiple devices" view shows every package at 2).
function planCard(plan, devices = plan.deviceLimit) {
    const selected = plan.id === state.selectedPlanId;
    const price = devicePriceFor(plan, devices);
    const tone = planTone(plan);
    const badgeHtml = tone.badge ? '<span class="plan-badge">' + esc(tone.badge) + '</span>' : "";
    // Only render the image slot when a real photo exists -- a placeholder
    // block for every photo-less card read as "this failed to load" rather
    // than an intentional empty state, especially since most utility plans
    // will likely never get a photo. Trade-off: a photo card and a text-only
    // card sharing a grid row can leave a short gap under the shorter one
    // (rows stretch to the tallest card), but that's minor next to a grid
    // full of blank color blocks.
    const imageHtml = plan.imageFile
        ? `<img class="plan-card-image" src="${servicePath(`/uploads/plan-images/${encodeURIComponent(plan.imageFile)}`)}" alt="" loading="lazy" decoding="async" />`
        : "";
    return `<button type="button" class="plan-card ${selected ? "selected" : ""} ${planCategory(plan) === "limited" ? "limited" : "standard"} ${isWelcomePlan(plan) ? "welcome" : ""}" data-plan-id="${esc(plan.id)}">
    ${imageHtml}
    <span class="plan-card-body plan-row">
      <span class="plan-main">
        <h3>${esc(displayPlanName(plan))}</h3>
        <span class="plan-facts">${duration(plan.durationSeconds)} · ${esc(devices)} device${Number(devices) === 1 ? "" : "s"}</span>
        <span class="speed-label"><span class="plan-speed ${speedTierClass(plan)}" style="${speedColorStyle(plan)}">${friendlyRate(plan.rateLimit)}</span>${rateBoostMarkup()}</span>
      </span>
      <span class="plan-side">
        ${badgeHtml}
        <strong class="plan-price">${money(price)}</strong>
        <span class="plan-value">${esc(planValueLine(plan, price))}</span>
      </span>
    </span>
  </button>`;
}
const UPGRADE_SUGGESTIONS = {
    "basic hour": "Starter 2 HR",
    "starter 2 hr": "Basic 4 HR",
    "basic 4 hr": "Basic 12 HR",
    "basic 12 hr": "Basic Day",
    "basic day": "Cruise 4 HR",
    "flash 7": "Cruise 4 HR",
    "cruise 4 hr": "Cruise Half Day",
    "cruise half day": "Cruise Day",
    "cruise day basic": "Cruise Day",
    "cruise day": "Cruise Weekly",
    "cruise weekly": "Cruise Monthly",
    "cruise monthly": "Highspeed Monthly",
    "highspeed hour": "Highspeed 6 HR",
    "highspeed 6 hr": "Highspeed Day",
    "highspeed day": "Highspeed Weekend",
    "highspeed weekend": "Highspeed Weekly",
    "highspeed weekly": "Highspeed Monthly",
    "gulfstream hour": "Gulfstream 3 HR",
    "gulfstream 3 hr": "Gulfstream 6 HR",
    "gulfstream 6 hr": "Gulfstream Day"
};
function findPlanByName(name) {
    const key = name.toLowerCase();
    return state.plans.find((plan) => planName(plan) === key) || null;
}
function suggestedUpgrade(plan, devices = checkoutDevices(plan)) {
    const currentPrice = devicePriceFor(plan, devices);
    const eligible = (candidate) => candidate.id !== plan.id
        && maxDevicesForPlan(candidate) >= devices
        && devicePriceFor(candidate, devices) > currentPrice;
    const mapped = UPGRADE_SUGGESTIONS[planName(plan)];
    if (mapped) {
        const target = findPlanByName(mapped);
        if (target && eligible(target))
            return target;
    }
    return state.plans.filter(eligible).sort((a, b) => devicePriceFor(a, devices) - devicePriceFor(b, devices))[0] || null;
}
function upgradeReason(plan, upgrade) {
    const currentRate = rateParts(plan.rateLimit);
    const nextRate = rateParts(upgrade.rateLimit);
    if (nextRate.download > currentRate.download)
        return `faster ↓ up to ${nextRate.download * BURST_MULTIPLIER} Mbps`;
    if (Number(upgrade.deviceLimit || 0) > Number(plan.deviceLimit || 0))
        return `${upgrade.deviceLimit} devices`;
    if (Number(upgrade.durationSeconds || 0) > Number(plan.durationSeconds || 0))
        return `${duration(upgrade.durationSeconds)} instead of ${duration(plan.durationSeconds)}`;
    return "a stronger option";
}
function upgradeCard(plan) {
    const devices = checkoutDevices(plan);
    const upgrade = suggestedUpgrade(plan, devices);
    if (!upgrade)
        return "";
    const extra = devicePriceFor(upgrade, devices) - devicePriceFor(plan, devices);
    if (extra <= 0)
        return "";
    return `<div class="upgrade-card">
    <button type="button" class="upgrade-main" data-plan-id="${esc(upgrade.id)}">
      <span><em>Compare</em><strong>${esc(displayPlanName(upgrade))}</strong></span>
      <span>+${money(extra)} for ${esc(upgradeReason(plan, upgrade))}</span>
    </button>
  </div>`;
}
// Mirrors src/services/devicePricing.ts for display; the server computes
// the real charge (and forces a top-up to the package's own device count).
const DEVICE_PRICE_MULTIPLIERS = { 1: 1, 2: 1.6, 3: 2.1 };
function maxDevicesForPlan(plan) {
    if (Number(plan.priceKsh || 0) <= 0)
        return plan.deviceLimit;
    return Math.max(plan.deviceLimit, Math.min(3, Number(plan.maxDevices ?? 3)));
}
function devicePriceFor(plan, devices) {
    if (devices <= plan.deviceLimit)
        return Number(plan.priceKsh || 0);
    return Math.round((Number(plan.priceKsh) * DEVICE_PRICE_MULTIPLIERS[devices]) / DEVICE_PRICE_MULTIPLIERS[plan.deviceLimit]);
}
// Adding time to an active package extends it at its own device count.
function lockedDeviceCount() {
    const entitlement = state.currentEntitlement;
    if (!entitlement?.expiresAt || new Date(entitlement.expiresAt).getTime() <= Date.now())
        return null;
    return Number(entitlement.deviceLimit || 1);
}
function checkoutDevices(plan) {
    const locked = lockedDeviceCount();
    if (locked)
        return locked;
    return Math.min(maxDevicesForPlan(plan), Math.max(plan.deviceLimit, state.selectedDevices || plan.deviceLimit));
}
function devicePicker(plan) {
    const locked = lockedDeviceCount();
    if (locked)
        return `<p class="device-locked">For your package's ${locked} device${locked === 1 ? "" : "s"}</p>`;
    const max = maxDevicesForPlan(plan);
    if (max <= plan.deviceLimit)
        return `<p class="device-locked">${plan.deviceLimit} device${plan.deviceLimit === 1 ? "" : "s"}</p>`;
    const chosen = checkoutDevices(plan);
    const options = [];
    for (let devices = plan.deviceLimit; devices <= max; devices += 1) {
        options.push(`<button type="button" class="device-option ${devices === chosen ? "active" : ""}" data-devices="${devices}" role="radio" aria-checked="${devices === chosen}">
      <strong>${devices}</strong><span>device${devices === 1 ? "" : "s"}</span><em>${money(devicePriceFor(plan, devices))}</em>
    </button>`);
    }
    return `<div class="device-picker" role="radiogroup" aria-label="Devices">${options.join("")}</div>`;
}
function renderSelectedPlan() {
    const plan = currentPlan();
    if (!plan) {
        checkoutTitle.textContent = "Select access";
        checkoutPrice.textContent = "KSh 0";
        selectedSummary.innerHTML = '<div class="empty-state">Select a package to continue.</div>';
        planIdInput.value = "";
        payButton.disabled = true;
        payButton.textContent = "Continue";
        phoneInput.required = true;
        phoneField?.classList.remove("hidden");
        setStep("package");
        return;
    }
    const isFree = Number(plan.priceKsh || 0) === 0;
    checkoutTitle.textContent = displayPlanName(plan);
    const price = devicePriceFor(plan, checkoutDevices(plan));
    checkoutPrice.textContent = money(price);
    planIdInput.value = plan.id;
    payButton.disabled = false;
    payButton.textContent = Number(plan.priceKsh || 0) === 0 ? paymentActionLabel(plan) : `Pay ${money(price)}`;
    phoneInput.required = !isFree;
    phoneField?.classList.toggle("hidden", isFree);
    selectedSummary.innerHTML = `<div class="summary-meta compact"><span class="summary-pill summary-duration">${duration(plan.durationSeconds)}</span><span class="summary-speed-group"><span class="summary-pill summary-speed ${speedTierClass(plan)}" style="${speedColorStyle(plan)}">${friendlyRate(plan.rateLimit)}</span>${rateBoostMarkup()}</span></div>${devicePicker(plan)}${upgradeCard(plan)}`;
}
function comparePlansByPrice(a, b) {
    const priceDelta = Number(a?.priceKsh || 0) - Number(b?.priceKsh || 0);
    if (priceDelta)
        return priceDelta;
    const durationDelta = Number(a?.durationSeconds || 0) - Number(b?.durationSeconds || 0);
    if (durationDelta)
        return durationDelta;
    return String(a?.name || "").localeCompare(String(b?.name || ""));
}
// Tabs group by product family, not live Mbps -- a family is a fixed
// identity (see classifyFamily), so a tab only goes empty if the catalog
// genuinely has no plans of that family, not because traffic shifted.
const SPEED_TIERS = [
    { key: "all", label: "All", range: "All packages", title: "All packages", description: "" },
    { key: "flash", label: "Flash", range: "Cheap & quick", title: "Flash", description: "" },
    { key: "everyday", label: "Everyday", range: "Balanced", title: "Everyday", description: "" },
    { key: "fast", label: "Fast", range: "High speed", title: "Fast", description: "" },
    { key: "gulfstream", label: "Gulfstream", range: "Top speed", title: "Gulfstream", description: "" }
];
function isSupportOnlyPlan(plan) {
    const name = String(plan.name || "").trim().toLowerCase();
    return name === "captyn welcome" || name.includes("welcome") || Number(plan.priceKsh || 0) === 0;
}
function customerPlans() {
    return state.plans.filter((plan) => !isSupportOnlyPlan(plan));
}
function planName(plan) {
    return String(plan.name || "").toLowerCase();
}
function plansByName(names) {
    const wanted = names.map((name) => name.toLowerCase());
    return wanted.map((name) => state.plans.find((plan) => planName(plan) === name)).filter((plan) => Boolean(plan));
}
function activeSpeedTierConfig() {
    return SPEED_TIERS.find((tier) => tier.key === state.activeNeed) || SPEED_TIERS[0];
}
function isNeedKey(value) {
    return SPEED_TIERS.some((tier) => tier.key === value);
}
// "occasion" plans (EPL match-day) don't get their own tab -- fold into
// Everyday for grouping purposes; displayPlanName still shows their real
// name, this only affects which tab they're browsable under.
function speedTierForPlan(plan) {
    const family = classifyFamily(plan.name);
    const key = family === "occasion" ? "everyday" : family;
    return SPEED_TIERS.find((tier) => tier.key === key) || null;
}
function renderPlanGrid(plans, devices) {
    return plans.length
        ? plans.map((plan) => planCard(plan, devices ? Math.min(maxDevicesForPlan(plan), Math.max(plan.deviceLimit, devices)) : plan.deviceLimit)).join("")
        : '<div class="empty-state">No packages in this group yet.</div>';
}
function isMultiDevicePlan(plan) {
    return plan.deviceLimit > 1 || maxDevicesForPlan(plan) > 1;
}
// Packages are grouped by what actually drives their price -- time and
// speed -- instead of by name, so a pricier card never sits unexplained
// between cheaper ones: hourly and multi-day packages each get their own
// section, and anything faster than standard gets its own space below.
const FAST_DOWNLOAD_MBPS = 10;
function isFastPlan(plan) {
    return rateParts(plan.rateLimit).download > FAST_DOWNLOAD_MBPS;
}
function standardDownloadMbps() {
    const speeds = customerPlans()
        .filter((plan) => !isFastPlan(plan))
        .map((plan) => rateParts(plan.rateLimit).download)
        .filter((mbps) => mbps > 0)
        .sort((a, b) => a - b);
    return speeds.length ? speeds[Math.floor(speeds.length / 2)] : FAST_DOWNLOAD_MBPS;
}
function renderPlanSection(title, plans, variant = "", devices) {
    if (!plans.length)
        return "";
    return `<section class="plan-section ${variant}">
    <h3 class="plan-section-title">${esc(title)}</h3>
    <div class="intent-grid">${renderPlanGrid(plans, devices)}</div>
  </section>`;
}
// All / Multiple devices / Faster: the filters under "Packages".
function renderPackageViews(visiblePlans) {
    const views = document.getElementById("package-views");
    if (!views)
        return;
    const available = { all: true, multi: visiblePlans.some(isMultiDevicePlan), fast: visiblePlans.some(isFastPlan) };
    if (!available[state.packageView])
        state.packageView = "all";
    views.querySelectorAll("[data-view]").forEach((button) => {
        const view = button.dataset.view;
        button.classList.toggle("hidden", !available[view]);
        button.classList.toggle("active", view === state.packageView);
        button.setAttribute("aria-selected", String(view === state.packageView));
    });
}
function renderPackageBrowser() {
    const visiblePlans = customerPlans();
    if (!visiblePlans.length) {
        plansEl.innerHTML = '<div class="empty-state">No WiFi packages are published yet.</div>';
        trackPlanViews();
        renderSelectedPlan();
        return;
    }
    renderPackageViews(visiblePlans);
    if (state.packageView === "multi") {
        const shownPlans = visiblePlans.filter(isMultiDevicePlan);
        plansEl.innerHTML = `<div class="plan-sections">${renderPlanSection("Priced for 2 devices", shownPlans, "", 2)}</div>`;
        trackPlanViews();
        renderSelectedPlan();
        return;
    }
    if (state.packageView === "fast") {
        const shownPlans = visiblePlans.filter(isFastPlan);
        plansEl.innerHTML = `<div class="plan-sections">${renderPlanSection("Faster speeds", shownPlans, "fast")}</div>`;
        trackPlanViews();
        renderSelectedPlan();
        return;
    }
    // All means every customer package in the same price order as the catalog.
    // Splitting this view by speed/duration made the faster packages look like
    // a separate filter result and easy to miss after the standard plans.
    plansEl.innerHTML = `<div class="plan-sections">${renderPlanSection("All packages", visiblePlans)}</div>`;
    trackPlanViews();
    renderSelectedPlan();
}
function renderPlans(sites) {
    state.plans = sites.flatMap((site) => site.plans.map((plan) => ({ ...plan, site }))).sort(comparePlansByPrice);
    const visiblePlans = customerPlans();
    if (!state.selectedPlanId && visiblePlans[0]) {
        state.activeNeed = "all";
        state.selectedPlanId = visiblePlans[0].id;
    }
    if (state.selectedPlanId && !state.plans.some((plan) => plan.id === state.selectedPlanId))
        state.selectedPlanId = visiblePlans[0]?.id || "";
    renderPackageBrowser();
}
async function loadPlans() {
    const [response, colorResponse] = await Promise.all([fetch(api("/sites")), fetch(api("/speed-colors")).catch(() => null)]);
    const payload = await readApiJson(response, "Unable to load WiFi packages.");
    if (!Array.isArray(payload.data)) {
        throw new Error("WiFi packages could not be loaded. Please try again.");
    }
    if (colorResponse?.ok) {
        try {
            const colorPayload = await readApiJson(colorResponse, "Unable to load WiFi package colors.");
            if (Array.isArray(colorPayload.data) && colorPayload.data.length === 4)
                state.speedColors = colorPayload.data;
        }
        catch {
            // Package colors are optional; keep the built-in palette if unavailable.
        }
    }
    renderPlans(payload.data || []);
}
function selectPlan(planId, isUpgrade = false) {
    const selected = state.plans.find((plan) => plan.id === planId);
    if (!selected)
        return;
    const previousPlanId = state.selectedPlanId;
    const previousPlan = state.plans.find((plan) => plan.id === previousPlanId);
    const previousDeviceCount = previousPlan ? checkoutDevices(previousPlan) : selected.deviceLimit;
    trackFunnel(isUpgrade ? "upgrade_selected" : "package_selected", planId, isUpgrade ? previousPlanId : undefined);
    state.selectedPlanId = planId;
    // A compare/upgrade action preserves the device count so its quoted price
    // remains the price shown after selecting the upgrade.
    state.selectedDevices = isUpgrade
        ? Math.min(maxDevicesForPlan(selected), Math.max(selected.deviceLimit, previousDeviceCount))
        // Picked from "Multiple devices": start checkout at 2 devices.
        : state.packageView === "multi"
            ? Math.min(maxDevicesForPlan(selected), Math.max(selected.deviceLimit, 2))
            : selected.deviceLimit;
    const selectedTier = speedTierForPlan(selected);
    if (selectedTier && !isSupportOnlyPlan(selected))
        state.activeNeed = selectedTier.key;
    access.classList.add("hidden");
    resetPaymentAttempt();
    showError("");
    renderPlans(state.plans.reduce((sites, plan) => {
        const existing = sites.find((site) => site.id === plan.site.id);
        const compactPlan = { ...plan };
        delete compactPlan.site;
        if (existing)
            existing.plans.push(compactPlan);
        else
            sites.push({ ...plan.site, plans: [compactPlan] });
        return sites;
    }, []));
    setStep("package");
    openCheckoutSheet();
}
function waitingMessage() {
    const elapsedMs = state.paymentStartedAt ? Date.now() - state.paymentStartedAt : 0;
    if (elapsedMs < 12000)
        return "Enter your M-PESA PIN.";
    // The prompt stays live for about a minute; a second one before then gets
    // M-PESA's "busy" errors, so don't invite a retry yet.
    if (elapsedMs < 60000)
        return "Check your phone for the M-PESA prompt.";
    return "Still waiting for M-PESA. No prompt? Dial *334# to clear old menus.";
}
// Remembers the last confirmed access on this device/browser so revisiting
// the portal (reload, reopened tab, no hotspot-redirect context at all)
// still shows the connected-status panel instead of the package list.
const REMEMBERED_ACCESS_KEY = "captynWifiAccess";
function saveRememberedAccess(entitlement) {
    try {
        localStorage.setItem(REMEMBERED_ACCESS_KEY, JSON.stringify({
            username: entitlement.username,
            password: entitlement.password,
            expiresAt: entitlement.expiresAt,
            startsAt: entitlement.startsAt,
            deviceLimit: entitlement.deviceLimit,
            // The router's post-login redirect back to /wifi/ carries no MAC, so
            // keep it here for "Sign out this device".
            deviceMac: state.hotspot?.mac || entitlement.deviceMac || loadRememberedAccess()?.deviceMac || ""
        }));
    }
    catch (_error) { }
}
function loadRememberedAccess() {
    try {
        const raw = localStorage.getItem(REMEMBERED_ACCESS_KEY);
        if (!raw)
            return null;
        const parsed = JSON.parse(raw);
        if (!parsed?.username || !parsed?.password || !parsed?.expiresAt)
            return null;
        if (new Date(parsed.expiresAt).getTime() <= Date.now()) {
            localStorage.removeItem(REMEMBERED_ACCESS_KEY);
            return null;
        }
        return parsed;
    }
    catch (_error) {
        return null;
    }
}
function currentDeviceMac() {
    return state.hotspot?.mac || loadRememberedAccess()?.deviceMac || "";
}
function clearRememberedAccess() {
    try {
        localStorage.removeItem(REMEMBERED_ACCESS_KEY);
    }
    catch (_error) { }
}
// Real, visible, user-initiated navigation — shown when the background
// auto-connect (hidden iframe) can't be confirmed, so the customer always
// has a way to finish connecting themselves regardless of why the
// automatic attempt failed (blocked, timed out, etc.).
function placeManualConnectFallback(placement = "default") {
    if (placement === "access" && !access.classList.contains("hidden")) {
        access.insertBefore(manualConnectFallback, extendPeriodBtn);
        return;
    }
    // "default" is a fixed, centered modal overlay (see portal.css) rather
    // than an inline page element -- previously it was inserted as a normal
    // sibling, which meant it silently rendered *behind* the mobile checkout
    // bottom sheet (position: fixed; z-index: 40) whenever a login attempt
    // failed mid-checkout, since a hidden-but-present element isn't visible
    // just because it's unhidden. Being a fixed overlay in front of
    // everything (and living outside .checkout-panel, so that panel's
    // transform can't turn it into a new containing block) means DOM
    // placement doesn't matter for visibility anymore -- it always appears
    // centered on top, regardless of what panel is open underneath it.
    const portalApp = document.querySelector(".portal-app");
    if (portalApp && manualConnectFallback.parentElement !== portalApp) {
        portalApp.insertBefore(manualConnectFallback, errorText);
    }
}
function manualConnectPlacement() {
    return access.classList.contains("hidden") ? "default" : "access";
}
function showManualConnectFallback(username, password, options = {}) {
    if (!manualConnectFallback)
        return;
    placeManualConnectFallback(options.placement);
    if (state.hotspot?.login && manualConnectForm) {
        if (manualConnectMessage) {
            manualConnectMessage.textContent = options.message || "Your access is active. Tap below if this device does not connect automatically.";
        }
        manualConnectSubmitBtn.textContent = options.buttonLabel || "Tap to connect";
        pendingManualConnect = { username, password };
        manualConnectForm.classList.remove("hidden");
        manualConnectOpenBtn?.classList.add("hidden");
    }
    else {
        if (manualConnectMessage) {
            manualConnectMessage.textContent = options.message || "Your package is active. Tap below to open your device's WiFi sign-in page, then this portal can activate the connection.";
        }
        manualConnectForm?.classList.add("hidden");
        manualConnectOpenBtn?.classList.remove("hidden");
    }
    manualConnectFallback.classList.remove("hidden");
}
function hideManualConnectFallback() {
    manualConnectFallback?.classList.add("hidden");
}
// Takes over from the package-browsing UI once a customer has confirmed,
// working access — used both right after a purchase and when a returning
// device already has valid access, so paying customers stop seeing package
// cards they don't need and see their status instead.
function updateAccessCopy(heading) {
    if (heading)
        accessHeading.textContent = heading;
}
async function loadConnectCode(entitlement) {
    try {
        const response = await fetch(api("/entitlements/devices/list"), {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ username: entitlement.username, password: entitlement.password })
        });
        const data = response.ok ? (await response.json())?.data : null;
        if (!data || state.currentEntitlement !== entitlement)
            return;
        entitlement.connectCode = data.connectCode;
        entitlement.deviceCap = data.deviceCap;
        entitlement.devices = data.devices || entitlement.devices;
        if (data.deviceLimit)
            entitlement.deviceLimit = data.deviceLimit;
        renderDeviceList(entitlement);
    }
    catch (_error) { }
}
let tapConnectCredentials = null;
function showTapToConnect(entitlement) {
    tapConnectCredentials = state.hotspot?.login && entitlement.password ? { username: entitlement.username, password: entitlement.password } : null;
    accessTapConnect.classList.toggle("hidden", !tapConnectCredentials || !accessConnectPrompt.classList.contains("hidden"));
}
accessTapConnect.addEventListener("click", () => {
    if (!tapConnectCredentials)
        return;
    accessTapConnect.disabled = true;
    accessTapConnect.textContent = "Connecting...";
    noteAutoSignIn();
    autoCompleteHotspotLogin(tapConnectCredentials.username, tapConnectCredentials.password, { topLevel: true });
    // Still here after a few seconds (the router page didn't open): let them try again.
    setTimeout(() => { accessTapConnect.disabled = false; accessTapConnect.textContent = "No internet? Tap to connect"; }, 6000);
});
function showConnectedPanel(entitlement, { heading, skipAutoConnect, confirmedOnline, freshGrant, recoveryReference, hideCredentials } = {}) {
    if (workspaceEl)
        workspaceEl.classList.add("hidden");
    hideManualConnectFallback();
    updateAccessCopy(heading || "Access active");
    accessUsername.textContent = entitlement.username;
    accessPassword.textContent = entitlement.password;
    if (accessRecovery)
        accessRecovery.textContent = recoveryReference || "";
    const shouldShowLoginDetails = Boolean(recoveryReference) || !hideCredentials;
    accessLoginDetails?.classList.toggle("hidden", !shouldShowLoginDetails);
    if (accessLoginDetails && !shouldShowLoginDetails)
        accessLoginDetails.open = false;
    accessUsernameCard?.classList.toggle("hidden", Boolean(hideCredentials));
    accessPasswordCard?.classList.toggle("hidden", Boolean(hideCredentials));
    accessRecoveryCard?.classList.toggle("hidden", !recoveryReference);
    accessExpires.textContent = new Date(entitlement.expiresAt).toLocaleString(undefined, { hour: "numeric", minute: "2-digit", month: "short", day: "numeric" });
    if (introRowEl)
        introRowEl.classList.add("hidden");
    renderOutageNote(entitlement);
    state.currentEntitlement = entitlement;
    renderRewards();
    void loadSellCta();
    hideDeviceLimitNotice();
    renderDeviceList(entitlement);
    // Remembered access (a later visit on this device) doesn't carry the
    // device code -- fetch it so "Code for another device" always shows.
    if (!entitlement.connectCode && entitlement.password)
        void loadConnectCode(entitlement);
    void loadNotifications(entitlement.username, entitlement.password);
    access.classList.remove("hidden");
    setStep("access");
    closeCheckoutSheet();
    access.scrollIntoView({ behavior: "smooth", block: "start" });
    startExpiryWatch(entitlement.expiresAt, entitlement.startsAt);
    saveRememberedAccess(entitlement);
    signOutDeviceBtn.classList.toggle("hidden", !currentDeviceMac());
    showTapToConnect(entitlement);
    if (skipAutoConnect) {
        // No automatic sign-in this time (e.g. one was tried moments ago), but a
        // device on the sign-in page that isn't online must still have a way on:
        // without this the panel showed the package and nothing to tap.
        if (!confirmedOnline && state.hotspot?.login) {
            showManualConnectFallback(entitlement.username, entitlement.password, {
                placement: manualConnectPlacement(),
                message: "Your package is active.",
                buttonLabel: "Connect now"
            });
        }
        return;
    }
    if (state.hotspot?.login) {
        // attemptAutoConnect navigates to the router's login page (a hidden
        // iframe login is blocked as mixed content -- see there).
        void attemptAutoConnect(entitlement.username, entitlement.password, paymentStatus, null, { freshGrant: Boolean(freshGrant) });
    }
    else {
        updateAccessCopy("Access active");
        setConnectState(paymentStatus, null, "failed", "This device still needs to complete WiFi sign-in before internet is available.");
        showManualConnectFallback(entitlement.username, entitlement.password, { placement: manualConnectPlacement() });
    }
}
extendPeriodBtn?.addEventListener("click", () => {
    if (workspaceEl)
        workspaceEl.classList.remove("hidden");
    if (introRowEl)
        introRowEl.classList.remove("hidden");
    resetPaymentAttempt();
    // Always land on "all" here rather than whatever tier happens to still be
    // selected from earlier in the session (e.g. the tier they originally
    // bought) -- someone adding time wants to see everything available, not
    // get funneled back into just one speed tier.
    state.activeNeed = "all";
    renderPackageBrowser();
    plansEl.scrollIntoView({ behavior: "smooth", block: "start" });
});
const failedPaymentFunnelEvents = new Set();
// Whether the failure modal's button resends the same prompt (see pollPayment).
let resendFailedPayment = false;
async function pollPayment() {
    if (!state.paymentId)
        return;
    const response = await fetch(api(`/payments/${encodeURIComponent(state.paymentId)}`));
    const payload = await response.json().catch(() => ({}));
    if (!response.ok)
        return;
    const payment = payload.data;
    if (payment.status === "pending_confirmation") {
        const message = waitingMessage();
        setConnectState(paymentStatus, null, "connecting", message);
        showPaymentModal("connecting", "Check your phone", message);
    }
    else if ((payment.status === "confirmed" || payment.status === "paid_pending_activation") && !payment.entitlement) {
        // The money is in; never suggest paying again while access is set up.
        setConnectState(paymentStatus, null, "connecting", "Payment received. Activating your access...");
        showPaymentModal("paid", "Payment received", "Activating your access...");
    }
    else if (payment.status === "payment_failed" || payment.status === "failed") {
        clearInterval(state.pollTimer);
        state.pollTimer = null;
        if (typeof payment.id === "string" && !failedPaymentFunnelEvents.has(payment.id)) {
            failedPaymentFunnelEvents.add(payment.id);
            trackFunnel("payment_prompt_failed", payment.plan?.id || currentPlan()?.id);
        }
        payButton.disabled = false;
        payButton.textContent = paymentActionLabel();
        const failureMessage = payment.failureReason || "No answer from M-PESA. Send the prompt again.";
        resendFailedPayment = payment.failureResendable !== false;
        const wait = Number(payment.retryAfterSeconds || 0);
        const message = wait > 0 ? `${failureMessage} Close the M-PESA pop-up if it's still on your phone.` : failureMessage;
        setConnectState(paymentStatus, null, "failed", message);
        showPaymentModal("bad", "Payment didn't go through", message);
        if (resendFailedPayment)
            holdResendFor(wait);
    }
    if (payment.entitlement) {
        clearInterval(state.pollTimer);
        state.pollTimer = null;
        hidePaymentModal();
        showConnectedPanel(payment.entitlement, {
            heading: addingDevice ? "Device added" : payment.extended ? "Access extended" : "Access ready",
            message: addingDevice
                ? "This device is on your package now. Activating WiFi."
                : payment.extended
                    ? "Your existing package's time has been topped up. Activating WiFi on this device now."
                    : "Payment complete. Activating WiFi on this device now.",
            recoveryReference: payment.receiptNumber || payment.providerReference || payment.sourceReference,
            hideCredentials: true,
            freshGrant: true
        });
    }
}
paymentForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    showError("");
    const plan = currentPlan();
    if (!plan) {
        showError("Choose a package first.");
        return;
    }
    payButton.disabled = true;
    trackFunnel("checkout_started", plan.id);
    const isFree = Number(plan.priceKsh || 0) === 0;
    if (isFree) {
        payButton.textContent = "Starting...";
        setConnectState(paymentStatus, null, "connecting", "Creating free access for this device...");
        setStep("mpesa");
        try {
            const response = await fetch(api("/access/free"), {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ planId: plan.id, deviceMac: state.hotspot?.mac || undefined, deviceIp: state.hotspot?.ip || undefined, funnelSessionId })
            });
            const payload = await response.json().catch(() => ({}));
            if (!response.ok) {
                // "CAPTYN Welcome" only blocks on a prior claim (see activateFreePlan),
                // active or long expired -- the API hands back whichever entitlement
                // triggered the block either way, so tell those two cases apart here:
                // still active means reconnect them to what they already have; a
                // long-expired one means they already used their one-time welcome
                // offer and this is a dead end, not something to reconnect to.
                if (response.status === 400 && payload?.entitlement) {
                    payButton.disabled = false;
                    payButton.textContent = paymentActionLabel(plan);
                    setConnectState(paymentStatus, null, "", "");
                    const stillActive = new Date(payload.entitlement.expiresAt).getTime() > Date.now();
                    if (stillActive) {
                        showConnectedPanel(payload.entitlement, {
                            heading: "Free access already active",
                            message: "This device already has active free access — reconnecting you now.",
                            hideCredentials: Boolean(state.hotspot?.login)
                        });
                    }
                    else {
                        showPaymentModal("welcome-used", "Nah bro \u{1F62D}", "Someone already used your welcome access on this device. It's a one-time thing — grab one of the packages below instead.");
                    }
                    return;
                }
                throw new Error(payload.error || "Unable to start free access.");
            }
            if (!payload?.data?.entitlement)
                throw new Error("Unable to start free access.");
            payButton.disabled = false;
            payButton.textContent = Number(plan.priceKsh || 0) === 0 ? paymentActionLabel(plan) : `Pay ${money(plan.priceKsh)}`;
            setConnectState(paymentStatus, null, "", "");
            showConnectedPanel(payload.data.entitlement, {
                heading: payload.data.extended ? "Free access extended" : "Free access ready",
                message: "Activating WiFi on this device now.",
                hideCredentials: Boolean(state.hotspot?.login),
                freshGrant: true
            });
            return;
        }
        catch (error) {
            showError(friendlyError(error, "Unable to start free access."));
            setConnectState(paymentStatus, null, "", "");
            payButton.disabled = false;
            payButton.textContent = Number(plan.priceKsh || 0) === 0 ? paymentActionLabel(plan) : `Pay ${money(plan.priceKsh)}`;
            setStep("package");
            return;
        }
    }
    const normalizedPhone = normalizeMpesaPhoneInput(phoneInput.value);
    if (!normalizedPhone) {
        showError("Enter your M-PESA number, e.g. 0712 345 678.");
        payButton.disabled = false;
        payButton.textContent = Number(plan.priceKsh || 0) === 0 ? paymentActionLabel(plan) : `Pay ${money(devicePriceFor(plan, checkoutDevices(plan)))}`;
        phoneInput.focus();
        setStep("package");
        return;
    }
    phoneInput.value = normalizedPhone;
    await requestStkPayment(plan, normalizedPhone);
});
async function requestStkPayment(plan, normalizedPhone, addToPackage = false) {
    payButton.textContent = "Sending prompt...";
    setConnectState(paymentStatus, null, "connecting", "Sending prompt...");
    showPaymentModal("connecting", "Sending prompt", "Sending prompt...");
    setStep("mpesa");
    try {
        const response = await fetch(api("/payments/mpesa/stk"), {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ planId: plan.id, phone: normalizedPhone, deviceMac: state.hotspot?.mac || undefined, deviceCount: checkoutDevices(plan), addToPackage: addToPackage || undefined, funnelSessionId, cancelPendingId: cancelPendingOnNextPay || undefined })
        });
        cancelPendingOnNextPay = null;
        const payload = await response.json().catch(() => ({}));
        // An earlier payment from this number isn't confirmed yet: paying again
        // now is how people ended up paying twice. Wait for it, or cancel it.
        if (response.status === 409 && payload.code === "MPESA_PAYMENT_PENDING" && payload.pendingPaymentId) {
            pendingPaymentChoice = String(payload.pendingPaymentId);
            resetPayButton(plan);
            showPaymentModal("pending", "Your last payment is still confirming", payload.error);
            return;
        }
        if (response.status === 409 && payload.code === "package_on_other_device") {
            offerAddToPackage(plan, normalizedPhone, payload);
            return;
        }
        if (response.status === 409 && payload.code === "package_upgrade_available" && state.currentEntitlement?.password) {
            hidePaymentModal();
            resetPayButton(plan);
            showError("");
            showConnectedPanel(state.currentEntitlement, { heading: "Upgrade your active package", skipAutoConnect: true });
            packageUpgradeBtn.click();
            return;
        }
        if (response.status === 429 && payload.code === "MPESA_PROMPT_SETTLING") {
            resendFailedPayment = true;
            payButton.disabled = false;
            payButton.textContent = paymentActionLabel();
            showPaymentModal("bad", "Almost ready to send", payload.error);
            holdResendFor(Number(payload.retryAfterSeconds || 0));
            return;
        }
        if (!response.ok)
            throw new Error(payload.error || "Unable to start M-PESA payment.");
        trackFunnel("payment_prompt_started", plan.id);
        addingDevice = addToPackage;
        state.paymentId = payload.data.id;
        state.paymentStartedAt = Date.now();
        payButton.textContent = "Waiting for M-PESA...";
        const message = payload.data.customerMessage || waitingMessage();
        setConnectState(paymentStatus, null, "connecting", message);
        showPaymentModal("connecting", "Check your phone", message);
        payButton.disabled = true;
        if (state.pollTimer)
            clearInterval(state.pollTimer);
        state.pollTimer = setInterval(pollPayment, 2500);
        setTimeout(pollPayment, 1000);
    }
    catch (error) {
        trackFunnel("payment_prompt_failed", plan.id);
        showError(friendlyError(error, "Unable to start payment."));
        setConnectState(paymentStatus, null, "", "");
        hidePaymentModal();
        payButton.disabled = false;
        payButton.textContent = Number(plan.priceKsh || 0) === 0 ? paymentActionLabel(plan) : `Pay ${money(plan.priceKsh)}`;
        setStep("package");
    }
}
function resetPayButton(plan) {
    payButton.disabled = false;
    payButton.textContent = Number(plan.priceKsh || 0) === 0 ? paymentActionLabel(plan) : `Pay ${money(devicePriceFor(plan, checkoutDevices(plan)))}`;
}
// The number's package is full on another device, so this payment would
// only add time there. Offer to add this device instead.
function offerAddToPackage(plan, phone, payload) {
    setConnectState(paymentStatus, null, "", "");
    resetPayButton(plan);
    setStep("package");
    const add = payload.package?.addDevice;
    if (!add) {
        pendingAddToPackage = { plan, phone };
        showPaymentModal("add-device", "Package device limit reached", `${payload.error} Change the M-PESA number to buy a separate package.`);
        paymentModalAddBtn.classList.add("hidden");
        paymentModalCancelBtn.textContent = "Use another number";
        return;
    }
    pendingAddToPackage = { plan, phone };
    const left = formatTimeLeft(new Date(payload.package.expiresAt).getTime() - Date.now());
    showPaymentModal("add-device", "Get this device online", `Your current package has ${left} left. Add this device for ${money(add.priceKsh)}; this adds a device slot and keeps the package time. To buy a separate package, use another M-PESA number.`);
    paymentModalAddBtn.textContent = `Add this device · ${money(add.priceKsh)}`;
}
paymentModalAddBtn.addEventListener("click", () => {
    if (!pendingAddToPackage)
        return;
    const { plan, phone } = pendingAddToPackage;
    pendingAddToPackage = null;
    payButton.disabled = true;
    requestStkPayment(plan, phone, true);
});
// Set by the 409 MPESA_PAYMENT_PENDING answer: the unconfirmed payment the
// customer can keep waiting for or cancel.
let pendingPaymentChoice = null;
let cancelPendingOnNextPay = null;
paymentModalCancelBtn.addEventListener("click", (event) => {
    if (pendingPaymentChoice) {
        // "Cancel it and pay again": the server stops waiting on it (if M-PESA
        // still reports it paid later, it becomes a credit, not extra time).
        event.stopImmediatePropagation();
        cancelPendingOnNextPay = pendingPaymentChoice;
        pendingPaymentChoice = null;
        paymentForm.dispatchEvent(new Event("submit", { cancelable: true }));
    }
}, { capture: true });
paymentModalRetryBtn.addEventListener("click", (event) => {
    if (!pendingPaymentChoice)
        return;
    // "Keep waiting": follow that payment as if it had just been sent.
    event.stopImmediatePropagation();
    state.paymentId = pendingPaymentChoice;
    pendingPaymentChoice = null;
    showPaymentModal("connecting", "Check your phone", waitingMessage());
    if (state.pollTimer)
        clearInterval(state.pollTimer);
    state.pollTimer = setInterval(pollPayment, 2500);
    setTimeout(pollPayment, 500);
}, { capture: true });
paymentModalCancelBtn.addEventListener("click", () => {
    const chooseAnotherNumber = Boolean(pendingAddToPackage);
    pendingAddToPackage = null;
    trackFunnel("checkout_cancelled", currentPlan()?.id);
    resetPaymentAttempt();
    setStep("package");
    if (chooseAnotherNumber) {
        showError("Change the M-PESA number to buy a separate package, or add this device to the current package.");
        phoneInput.focus();
    }
});
// After an unanswered prompt the phone keeps the M-PESA session open for a
// bit; a prompt sent into it fails at once ("DS timeout"). Send again waits
// it out, counting down, instead of failing a second and third time.
let resendTimer = null;
function holdResendFor(seconds) {
    if (resendTimer)
        clearInterval(resendTimer);
    resendTimer = null;
    let left = Math.max(0, Math.ceil(seconds));
    const render = () => {
        paymentModalRetryBtn.disabled = left > 0;
        paymentModalRetryBtn.textContent = left > 0 ? `Send again in ${left}s` : "Send again";
    };
    render();
    if (left <= 0)
        return;
    resendTimer = window.setInterval(() => {
        left -= 1;
        render();
        if (left <= 0 && resendTimer) {
            clearInterval(resendTimer);
            resendTimer = null;
        }
    }, 1000);
}
paymentModalRetryBtn.addEventListener("click", () => {
    const resend = resendFailedPayment;
    resendFailedPayment = false;
    resetPaymentAttempt();
    // A cancelled, ignored or mistyped prompt just needs sending again: same
    // package, same number, one tap -- not a trip back to the package list.
    if (resend && currentPlan()) {
        paymentForm.dispatchEvent(new Event("submit", { cancelable: true }));
        return;
    }
    setStep("package");
});
manualConnectSubmitBtn.addEventListener("click", () => {
    if (!pendingManualConnect)
        return;
    autoCompleteHotspotLogin(pendingManualConnect.username, pendingManualConnect.password, { topLevel: true });
});
plansEl.addEventListener("click", (event) => {
    const target = event.target;
    if (!(target instanceof HTMLElement))
        return;
    const speedButton = target.closest("[data-speed-key]");
    const speedKey = speedButton instanceof HTMLElement ? speedButton.dataset.speedKey || "" : "";
    if (isNeedKey(speedKey)) {
        state.activeNeed = speedKey;
        renderPackageBrowser();
        return;
    }
    const upgrade = target.closest(".upgrade-main");
    if (upgrade instanceof HTMLElement) {
        selectPlan(upgrade.dataset.planId || "", true);
        return;
    }
    const card = target.closest("[data-plan-id]");
    if (card instanceof HTMLElement)
        selectPlan(card.dataset.planId || "");
});
selectedSummary.addEventListener("click", (event) => {
    const target = event.target;
    if (!(target instanceof HTMLElement))
        return;
    const speedButton = target.closest("[data-view-speed-key]");
    const speedKey = speedButton instanceof HTMLElement ? speedButton.dataset.viewSpeedKey || "" : "";
    if (isNeedKey(speedKey)) {
        state.activeNeed = speedKey;
        renderPackageBrowser();
        closeCheckoutSheet();
        plansEl.scrollIntoView({ behavior: "smooth", block: "start" });
        return;
    }
    const upgrade = target.closest(".upgrade-main");
    if (upgrade instanceof HTMLElement) {
        selectPlan(upgrade.dataset.planId || "", true);
        return;
    }
    const compareCard = target.closest("[data-plan-id]");
    if (compareCard instanceof HTMLElement)
        selectPlan(compareCard.dataset.planId || "");
});
document.addEventListener("click", async (event) => {
    const target = event.target;
    if (!(target instanceof HTMLElement))
        return;
    const copyTarget = target.closest("[data-copy-target]");
    if (!(copyTarget instanceof HTMLElement))
        return;
    const value = document.getElementById(copyTarget.dataset.copyTarget || "")?.textContent || "";
    if (!value)
        return;
    try {
        await navigator.clipboard.writeText(value);
        const label = copyTarget.querySelector("em");
        if (label) {
            label.textContent = "Copied";
            setTimeout(() => { label.textContent = "Copy"; }, 1200);
        }
    }
    catch (_error) { }
});
expiryRenewBtn?.addEventListener("click", () => {
    closeCheckoutSheet();
    plansEl.scrollIntoView({ behavior: "smooth", block: "start" });
});
state.hotspot = readHotspotParams();
function hotspotRefusal(raw) {
    // The server already said which package ended and when.
    if (/^Your .+ ended at /.test(raw))
        return { message: raw, action: "buy" };
    // A phone whose private Wi-Fi address changed looks like a second device.
    if (/already logged in|simultaneous/i.test(raw))
        return { message: "This package is in use on another device. Same phone? Sign the old one out, or add this device.", action: "full" };
    if (/signed out of the package/i.test(raw))
        return { message: "This device was signed out of the package. Enter the device code to use it here.", action: "code" };
    if (/device limit/i.test(raw))
        return { message: "This package has reached its device limit. Use a device it's been on before, or choose a package.", action: "buy" };
    if (/expired|paused|invalid username or password|invalid user/i.test(raw))
        return { message: "This package isn't active right now. Choose a package to get back online.", action: "buy" };
    if (/already authorizing|retry later|not responding|timed out|timeout/i.test(raw))
        return { message: "The WiFi router was busy. Try again in a few seconds.", action: "retry" };
    return { message: raw, action: "none" };
}
function openDeviceCodeForm() {
    voucherLoginForm.classList.remove("hidden");
    voucherCodeInput.focus();
}
function showPackages() {
    setStep("package");
    plansEl.scrollIntoView({ behavior: "smooth", block: "start" });
}
function showHotspotRefusal(raw) {
    const refusal = hotspotRefusal(raw);
    const action = refusal.action === "buy" ? { label: "Choose a package", run: showPackages }
        : refusal.action === "code" ? { label: "Enter device code", run: openDeviceCodeForm }
            : refusal.action === "retry" ? { label: "Try again", run: retryWithoutRouterError }
                : undefined;
    showError(refusal.message, { scope: "router", action });
    if (refusal.action === "code")
        openDeviceCodeForm();
    if (refusal.action === "full")
        void explainFullPackage(refusal.message);
    return refusal;
}
// The router only said "busy": reopen the page without its error, so the
// normal sign-in runs again (a refusal blocks automatic sign-in on purpose).
function retryWithoutRouterError() {
    const url = new URL(window.location.href);
    url.searchParams.delete("error");
    window.location.assign(url.toString());
}
// "Busy" on arrival: one quiet retry for a device with a saved package,
// at most once every 2 minutes, before telling the customer anything.
const BUSY_RETRY_KEY = "captynWifiBusyRetryAt";
function busyRetryAllowed() {
    try {
        const last = Number(sessionStorage.getItem(BUSY_RETRY_KEY) || 0);
        if (Date.now() - last < 2 * 60 * 1000)
            return false;
        sessionStorage.setItem(BUSY_RETRY_KEY, String(Date.now()));
        return true;
    }
    catch (_error) {
        return false;
    }
}
// A full package: say which package and how many devices it's on, and
// offer the device list (sign one out, or add this device) right here.
async function explainFullPackage(fallback) {
    const access = state.currentEntitlement || loadRememberedAccess();
    if (!access?.username || !access.password)
        return;
    try {
        const response = await fetch(api("/entitlements/devices/list"), {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ username: access.username, password: access.password })
        });
        const data = response.ok ? (await response.json())?.data : null;
        if (!data)
            return;
        const devices = data.devices || [];
        const limit = Number(data.deviceLimit) || undefined;
        const active = devices.filter((device) => !device.signedOut).length;
        const message = limit
            ? `Your ${limit}-device package is in use on ${active} device${active === 1 ? "" : "s"}. Sign one out, or add this device.`
            : fallback;
        showError(message, {
            scope: "router",
            action: {
                label: "Manage devices",
                run: () => {
                    showConnectedPanel(access, { heading: "Package full", skipAutoConnect: true });
                    const deviceCap = Number(data.deviceCap) || undefined;
                    // Every device it allows already used: signing out frees nothing,
                    // so the limit notice offers adding a device or a new package.
                    if (deviceCap && devices.length >= deviceCap) {
                        showDeviceLimitNotice(message, devices, limit, access.username, access.password, deviceCap);
                    }
                    else {
                        // Only too many online at once: signing one out lets this one in.
                        state.currentEntitlement = { ...(state.currentEntitlement || access), devices, deviceLimit: limit, deviceCap, connectCode: data.connectCode };
                        hideDeviceLimitNotice();
                        renderDeviceList(state.currentEntitlement);
                    }
                    accessDevices.scrollIntoView({ behavior: "smooth", block: "center" });
                }
            }
        });
    }
    catch (_error) {
        // The plain message above still says what to do.
    }
}
// The router just turned this device away (the error param is only set on
// a failed sign-in). Auto-signing in again would bounce straight back here
// -- a device on a full package reloaded the portal every few seconds and
// could never reach the packages to buy. So: no automatic sign-in after a
// refusal, and never more than once per 2 minutes on this device.
const AUTO_SIGN_IN_KEY = "captynWifiAutoSignInAt";
function autoSignInAllowed() {
    if (state.hotspot?.error)
        return false;
    try {
        const last = Number(sessionStorage.getItem(AUTO_SIGN_IN_KEY) || 0);
        return Date.now() - last > 2 * 60 * 1000;
    }
    catch (_error) {
        return true;
    }
}
function noteAutoSignIn() {
    try {
        sessionStorage.setItem(AUTO_SIGN_IN_KEY, String(Date.now()));
    }
    catch (_error) { }
}
if (state.hotspot?.error) {
    const routerError = decodeURIComponent(state.hotspot.error);
    if (hotspotRefusal(routerError).action === "retry" && loadRememberedAccess() && busyRetryAllowed()) {
        // Usually a second tap while the router was still signing the first in.
        showError("Connecting you...", { scope: "router" });
        setTimeout(retryWithoutRouterError, 3000);
    }
    else {
        showHotspotRefusal(routerError);
        void explainEndedPackage();
    }
}
// The router just refused this device. If the package saved on this device
// has run out, say which one and when instead of the router's bare refusal.
async function explainEndedPackage() {
    const remembered = loadRememberedAccess();
    if (!remembered?.username)
        return;
    try {
        if (!remembered.password)
            return;
        const response = await fetchEntitlementStatus(remembered.username, remembered.password);
        const data = response.ok ? (await response.json())?.data : null;
        if (!data?.expiresAt || new Date(data.expiresAt).getTime() > Date.now())
            return;
        const end = new Date(data.expiresAt);
        const sameDay = end.toDateString() === new Date().toDateString();
        const time = end.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
        const day = sameDay ? "today" : `on ${end.toLocaleDateString(undefined, { day: "numeric", month: "short" })}`;
        showHotspotRefusal(`Your ${data.planName || "package"} ended at ${time} ${day}. Choose a package to get back online.`);
    }
    catch (_error) { }
}
voucherLoginToggle?.addEventListener("click", () => {
    voucherLoginForm.classList.toggle("hidden");
    if (!voucherLoginForm.classList.contains("hidden"))
        voucherCodeInput.focus();
});
// On mobile the checkout panel is a bottom sheet that only opens via
// selectPlan() — without this, someone with a voucher/receipt/existing
// login has no way to reach those forms without first tapping a package
// they don't intend to buy.
haveCodeBtn?.addEventListener("click", () => {
    if (workspaceEl)
        workspaceEl.classList.remove("hidden");
    access.classList.add("hidden");
    resetPaymentAttempt();
    voucherLoginForm.classList.remove("hidden");
    receiptLoginForm.classList.add("hidden");
    existingLoginForm.classList.add("hidden");
    setStep("package");
    openCheckoutSheet();
    setTimeout(() => {
        voucherCodeInput.focus();
        checkoutPanel.scrollIntoView({ behavior: "smooth", block: "nearest" });
    }, 40);
});
// Links this device to the tenant's phone and house (no SMS: Housing vouched
// for them), then starts the house-link reward here if one was given.
async function redeemHousingLinkCode(code) {
    if (!state.hotspot?.login || !state.hotspot.mac) {
        setConnectState(voucherLoginStatus, null, "failed", "Connect to CAPTYN WiFi first, then reopen this page and enter your code.");
        return;
    }
    setConnectState(voucherLoginStatus, voucherLoginForm, "connecting", "Checking your code...");
    try {
        const response = await fetch(api("/account/link-code"), {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ code, deviceMac: state.hotspot.mac })
        });
        const payload = await response.json().catch(() => ({}));
        if (!response.ok || !payload?.data?.token)
            throw new Error(payload.error || "That code isn't valid.");
        try {
            localStorage.setItem("captyn-wifi-account", payload.data.token);
        }
        catch (_error) { }
        const reward = payload.data.linkReward;
        const house = payload.data.houseNumber;
        // A tenants-only promo is running: claim it now that this device is
        // linked. The linking reward (if any) stays in the notifications for later.
        const livePromo = await fetch(api("/promo")).then((r) => (r.ok ? r.json() : null)).then((p) => p?.data).catch(() => null);
        if (livePromo?.active && livePromo.tenantsOnly) {
            clearError();
            setConnectState(voucherLoginStatus, voucherLoginForm, "connected", `House ${house} linked.${reward?.status === "granted" ? ` Your ${reward.hours} free hours are saved for later.` : ""}`);
            const granted = await claimTenantsOnlyPromo(livePromo);
            if (granted)
                return;
        }
        if (reward?.status === "granted" && reward.creditId) {
            setConnectState(voucherLoginStatus, voucherLoginForm, "connecting", `House ${house} linked. Starting your ${reward.hours} hours of free WiFi...`);
            await activateCredit(reward.creditId);
            return;
        }
        const note = reward?.status === "declined_overdue"
            ? `House ${house} linked. Clear what's overdue in the CAPTYN Housing app to get your free hours.`
            : `House ${house} linked. Village Inn offers will reach this device.`;
        setConnectState(voucherLoginStatus, voucherLoginForm, "connected", note);
        void loadAccountCredits();
    }
    catch (error) {
        setConnectState(voucherLoginStatus, voucherLoginForm, "failed", friendlyError(error, "That code isn't valid."));
    }
}
voucherLoginForm?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const code = voucherCodeInput.value.trim().toUpperCase();
    if (!code)
        return;
    // Device codes (shown on an already-connected device) are 6 characters;
    // vouchers are 8+, so length alone tells them apart.
    const deviceCode = code.replace(/[\s-]/g, "");
    // 7 characters: a Village Inn code from the Housing app's "Get free WiFi".
    if (deviceCode.length === 7) {
        await redeemHousingLinkCode(deviceCode);
        return;
    }
    if (deviceCode.length === 6) {
        if (!state.hotspot?.login) {
            setConnectState(voucherLoginStatus, null, "failed", "Connect to this WiFi network first, then reopen this page to enter your code.");
            return;
        }
        setConnectState(voucherLoginStatus, voucherLoginForm, "connecting", "Checking your code...");
        try {
            const response = await fetch(api("/entitlements/connect-code/redeem"), {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ code: deviceCode })
            });
            const payload = await response.json().catch(() => ({}));
            if (!response.ok || !payload?.data?.username)
                throw new Error(payload.error || "That code isn't valid.");
            await attemptAutoConnect(payload.data.username, payload.data.password, voucherLoginStatus, voucherLoginForm, { rejoin: true });
        }
        catch (error) {
            setConnectState(voucherLoginStatus, voucherLoginForm, "failed", friendlyError(error, "That code isn't valid."));
        }
        return;
    }
    if (!state.hotspot?.login) {
        setConnectState(voucherLoginStatus, null, "failed", "Connect to this WiFi network first, then reopen this page to redeem your code.");
        showManualConnectFallback(code, code, { placement: manualConnectPlacement() });
        return;
    }
    setConnectState(voucherLoginStatus, voucherLoginForm, "connecting", "Checking your voucher and activating WiFi...");
    try {
        const response = await fetchEntitlementStatus(code, code);
        const payload = await response.json().catch(() => ({}));
        if (!response.ok || payload?.data?.status !== "active") {
            throw new Error(payload.error || "That voucher is expired or was not found.");
        }
        showConnectedPanel({ username: code, password: code, expiresAt: payload.data.expiresAt, deviceLimit: payload.data.deviceLimit }, {
            heading: "Voucher accepted",
            message: "Activating WiFi on this device now.",
            freshGrant: true
        });
    }
    catch (error) {
        setConnectState(voucherLoginStatus, voucherLoginForm, "failed", friendlyError(error, "Voucher could not be redeemed."));
    }
});
existingLoginToggle?.addEventListener("click", () => {
    existingLoginForm.classList.toggle("hidden");
    if (!existingLoginForm.classList.contains("hidden"))
        existingUsernameInput.focus();
});
existingLoginForm?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const username = existingUsernameInput.value.trim();
    const password = existingPasswordInput.value;
    if (!username || !password)
        return;
    if (!state.hotspot?.login) {
        setConnectState(existingLoginStatus, null, "failed", "Connect to this WiFi network first, then reopen this page to log in.");
        return;
    }
    // Phone + device code is the everyday login; a generated package login
    // typed into the same boxes still works.
    const phone = normalizeMpesaPhoneInput(username);
    const deviceCode = password.replace(/[\s-]/g, "").toUpperCase();
    if (phone && /^[A-Z0-9]{6}$/.test(deviceCode)) {
        setConnectState(existingLoginStatus, existingLoginForm, "connecting", "Checking...");
        try {
            const response = await fetch(api("/account/code-sign-in"), {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ phone, code: deviceCode, deviceMac: state.hotspot?.mac || null })
            });
            const payload = await response.json().catch(() => ({}));
            if (!response.ok || !payload?.data?.username)
                throw new Error(payload.error || "That number and device code don't match an active package.");
            await attemptAutoConnect(payload.data.username, payload.data.password, existingLoginStatus, existingLoginForm, { rejoin: true });
        }
        catch (error) {
            setConnectState(existingLoginStatus, existingLoginForm, "failed", friendlyError(error, "That number and device code don't match an active package."));
        }
        return;
    }
    await attemptAutoConnect(username, password, existingLoginStatus, existingLoginForm, { rejoin: true });
});
receiptLoginToggle?.addEventListener("click", () => {
    receiptLoginForm.classList.toggle("hidden");
    if (!receiptLoginForm.classList.contains("hidden"))
        receiptCodeInput.focus();
});
receiptLoginForm?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const receipt = receiptCodeInput.value.trim().toUpperCase();
    const phone = normalizeMpesaPhoneInput(receiptPhoneInput.value);
    if (!receipt)
        return;
    if (!phone) {
        setConnectState(receiptLoginStatus, receiptLoginForm, "failed", "Enter the Safaricom phone number used for this payment.");
        return;
    }
    if (!state.hotspot?.login) {
        setConnectState(receiptLoginStatus, null, "failed", "Connect to this WiFi network first, then reopen this page to log in.");
        return;
    }
    setConnectState(receiptLoginStatus, receiptLoginForm, "connecting", "Checking your M-PESA code...");
    try {
        const response = await fetch(api("/payments/lookup-by-receipt"), {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ receipt, phone })
        });
        const payload = await response.json().catch(() => ({}));
        if (!response.ok)
            throw new Error(payload.error || "Couldn't find that M-PESA code.");
        await attemptAutoConnect(payload.data.username, payload.data.password, receiptLoginStatus, receiptLoginForm, { rejoin: true });
    }
    catch (error) {
        setConnectState(receiptLoginStatus, receiptLoginForm, "failed", friendlyError(error, "Couldn't find that M-PESA code."));
    }
});
async function attemptReturningDeviceAutoConnect() {
    if (!state.hotspot?.login || !autoSignInAllowed())
        return false;
    const remembered = loadRememberedAccess();
    if (remembered) {
        // Was hideCredentials: true -- but that left someone who'd genuinely
        // forgotten their password with no way to see it again short of the
        // M-PESA receipt lookup, even though they're looking right at their own
        // valid session. Showing it here lets them copy it straight to a 2nd
        // device instead.
        showConnectedPanel(remembered, {
            heading: "Welcome back",
            message: "You already have WiFi access saved in this browser. Reconnecting you now."
        });
        return true;
    }
    // localStorage misses a lot of devices that should still be recognized --
    // the captive-portal helper (iOS/Android's built-in sign-in webview) often
    // opens a fresh, non-persistent context on each reconnect, wiping storage
    // even when the device's own MAC hasn't changed. Fall back to a
    // server-side MAC lookup before giving up and showing someone who already
    // paid the package list again.
    const mac = state.hotspot?.mac;
    if (!mac)
        return false;
    try {
        const ip = state.hotspot?.ip;
        if (!ip)
            return false;
        const response = await fetch(api(`/entitlements/by-device/${encodeURIComponent(mac)}?ip=${encodeURIComponent(ip)}`));
        if (!response.ok)
            return false;
        const payload = await response.json();
        if (!payload?.data?.username)
            return false;
        showConnectedPanel(payload.data, {
            heading: "Welcome back",
            message: "You already have WiFi access on this device — reconnecting you now."
        });
        return true;
    }
    catch (_error) {
        return false;
    }
}
function startPromoCountdown(endsAt) {
    const target = new Date(endsAt).getTime();
    if (!Number.isFinite(target))
        return;
    if (promoCountdownTimer)
        clearInterval(promoCountdownTimer);
    function tick() {
        const remainingMs = target - Date.now();
        if (remainingMs <= 0) {
            promoCountdown.textContent = "Ending now";
            if (promoCountdownTimer)
                clearInterval(promoCountdownTimer);
            promoCountdownTimer = null;
            return;
        }
        promoCountdown.textContent = formatTimeLeft(remainingMs).replace(/ left$/, "");
    }
    tick();
    promoCountdownTimer = window.setInterval(tick, 30000);
}
// A live promo takes priority over everything else -- including a returning
// device's own paid entitlement, which is safe to leave alone since it's
// frozen (promoPausedAt) rather than being spent while the free grant is in
// use. Anyone hitting the portal while a promo is active sees this instead
// of the normal package list, whether they've paid before or not.
async function checkPromo() {
    let promo;
    try {
        const response = await fetch(api("/promo"));
        if (!response.ok)
            return false;
        const payload = await response.json();
        if (!payload?.data?.active)
            return false;
        promo = payload.data;
    }
    catch (_error) {
        return false;
    }
    if (promo.tenantsOnly)
        return claimTenantsOnlyPromo(promo);
    if (workspaceEl)
        workspaceEl.classList.add("hidden");
    if (introRowEl)
        introRowEl.classList.add("hidden");
    access.classList.add("hidden");
    promoHeading.textContent = promo.heading || "Thank you for choosing CAPTYN";
    promoMessage.textContent = promo.message || "Every device on the network gets full-speed access, on us — no purchase, no fine print.";
    promoNote.textContent = "Got an active package? It's on pause, not spent — every minute picks back up the second this event ends.";
    promoSection.classList.remove("hidden");
    promoSection.scrollIntoView({ behavior: "smooth", block: "start" });
    startPromoCountdown(promo.endsAt);
    const mac = state.hotspot?.mac;
    if (!mac) {
        promoStatus.textContent = "Connect to the CAPTYN WiFi network, then reopen this page to grab your free access.";
        return true;
    }
    promoStatus.textContent = "Unlocking your free access...";
    try {
        const response = await fetch(api("/promo/claim"), {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ deviceMac: mac })
        });
        const payload = await response.json().catch(() => ({}));
        if (!response.ok)
            throw new Error(payload.error || "Couldn't activate free access.");
        // No device-code countdown here: the access panel that shows it (and its
        // Connect now button) is hidden during a promo, so the hold was a silent
        // 15-second wait on "Signing this device in...".
        await attemptAutoConnect(payload.data.username, payload.data.password, promoStatus, null, { freshGrant: true, holdBeforeConnect: false });
    }
    catch (error) {
        promoStatus.textContent = friendlyError(error, "Couldn't activate free access.");
    }
    return true;
}
// Tenants-only promo: check first, quietly. A tenant in good standing gets
// the free-access screen; everyone else keeps the normal packages, and a
// tenant with something overdue is told why (it stays until dismissed).
async function claimTenantsOnlyPromo(promo, options = {}) {
    const move = Boolean(options.move);
    const verifiedIdentity = String(options.identityNumber ?? promoIdentityNumber.value).trim();
    const mac = state.hotspot?.mac;
    if (!mac)
        return false;
    const buildingName = promo.tenantsOnly.buildingName || "Village Inn";
    pendingTenantsOnlyPromo = promo;
    if (workspaceEl)
        workspaceEl.classList.add("hidden");
    if (introRowEl)
        introRowEl.classList.add("hidden");
    access.classList.add("hidden");
    promoHeading.textContent = promo.heading || `Thank you, ${buildingName}`;
    promoMessage.textContent = promo.message || `Free access for ${buildingName} tenants with rent, utilities, and deposit fully paid.`;
    promoNote.textContent = "";
    promoIdentityForm.classList.remove("hidden");
    promoSection.classList.remove("hidden");
    promoSection.scrollIntoView({ behavior: "smooth", block: "start" });
    startPromoCountdown(promo.endsAt);
    if (!verifiedIdentity) {
        promoStatus.textContent = "Enter the ID or passport number registered in Housing.";
        return true;
    }
    promoStatus.textContent = "Checking your Housing account...";
    let payload;
    const token = accountToken();
    try {
        const response = await fetch(api("/promo/claim"), {
            method: "POST",
            headers: { "Content-Type": "application/json", ...(token ? { "x-captyn-wifi-account": token } : {}) },
            body: JSON.stringify({ deviceMac: mac, move, identityNumber: verifiedIdentity })
        });
        payload = await response.json().catch(() => ({}));
        if (!response.ok) {
            // The house's one free device is elsewhere: offer to move it here.
            if (payload.code === "promo_on_other_device" && payload.error) {
                showError(payload.error, {
                    action: { label: "Move it here", run: () => { clearError(); void claimTenantsOnlyPromo(promo, { move: true, identityNumber: verifiedIdentity }); } }
                });
                return false;
            }
            // No confirmed phone links this device to a house yet.
            if (payload.code === "no_phone" && payload.error) {
                showError(payload.error, { action: { label: "Enter a code", run: openDeviceCodeForm } });
                return false;
            }
            if (payload.code === "not_a_tenant" && payload.error) {
                showError(payload.error, { action: { label: "Enter a code", run: openDeviceCodeForm } });
                return false;
            }
            if (payload.code === "identity_required" && payload.error) {
                promoStatus.textContent = payload.error;
                promoIdentityNumber.focus();
                return false;
            }
            if (payload.code === "identity_mismatch" && payload.error) {
                promoStatus.textContent = payload.error;
                promoIdentityNumber.focus();
                return false;
            }
            if (payload.error) {
                const retry = ["rent_overdue", "utilities_overdue", "deposit_due", "housing_unavailable"].includes(payload.code);
                const actionLabel = payload.code === "deposit_due" ? "Confirm deposit" : "Check again";
                showError(payload.error, retry
                    ? { action: { label: actionLabel, run: () => { clearError(); void claimTenantsOnlyPromo(promo, { identityNumber: verifiedIdentity }); } } }
                    : {});
            }
            return false;
        }
    }
    catch (_error) {
        promoStatus.textContent = "Housing could not check your account. Try again shortly.";
        return false;
    }
    promoIdentityForm.classList.add("hidden");
    promoStatus.textContent = "Unlocking your free access...";
    try {
        await attemptAutoConnect(payload.data.username, payload.data.password, promoStatus, null, { freshGrant: true, holdBeforeConnect: false });
    }
    catch (error) {
        promoStatus.textContent = friendlyError(error, "Couldn't activate free access.");
    }
    return true;
}
promoIdentityForm.addEventListener("submit", (event) => {
    event.preventDefault();
    const identityNumber = promoIdentityNumber.value.trim();
    if (!identityNumber || !pendingTenantsOnlyPromo) {
        promoStatus.textContent = "Enter the ID or passport number registered in Housing.";
        promoIdentityNumber.focus();
        return;
    }
    promoIdentitySubmit.disabled = true;
    void claimTenantsOnlyPromo(pendingTenantsOnlyPromo, { identityNumber }).finally(() => {
        promoIdentitySubmit.disabled = false;
    });
});
// The router's own Sign out (status page) only ends the router session. Its
// "See you soon" page sends the device here with ?signedOut=1&mac=..., so
// the sign-out sticks like the portal's button: the device is marked signed
// out on the package and this browser forgets the access, instead of being
// signed straight back in on its next visit.
async function finishRouterSignOut() {
    const params = new URLSearchParams(window.location.search);
    if (!params.has("signedOut"))
        return;
    const remembered = loadRememberedAccess();
    const deviceMac = params.get("mac") || remembered?.deviceMac || "";
    clearRememberedAccess();
    if (!remembered || !deviceMac)
        return;
    try {
        await fetch(api("/entitlements/sign-out-device"), {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ username: remembered.username, password: remembered.password, deviceMac })
        });
    }
    catch (_error) { }
}
// My WiFi keeps the router's sign-in details (the URL this page was opened
// with), so coming back from it still knows which device this is.
document.querySelectorAll('a[href="devices.html"]').forEach((link) => {
    link.href = `devices.html${window.location.search}`;
});
async function bootstrap() {
    await finishRouterSignOut();
    const loadPlansPromise = loadPlans().catch((error) => showError(friendlyError(error, "Unable to load packages.")));
    const promoActive = await checkPromo();
    if (promoActive) {
        await loadPlansPromise;
        return;
    }
    void loadRedeemableCredits(null);
    void loadDeviceCredits();
    // My WiFi's "Use on this device" comes back here with the credit to start.
    const creditToActivate = new URLSearchParams(window.location.search).get("activateCredit");
    if (creditToActivate) {
        const url = new URL(window.location.href);
        url.searchParams.delete("activateCredit");
        try {
            window.history.replaceState(null, "", url.toString());
        }
        catch (_error) { }
    }
    void loadAccountCredits().then(() => { if (creditToActivate && state.hotspot?.mac)
        void activateCredit(creditToActivate); });
    void loadRewards();
    // Recognizes a returning device two ways, in order: this browser's own
    // remembered access (fast, no network call), then a server-side by-device
    // MAC lookup as a fallback for when storage didn't survive a fresh
    // captive-portal webview. Receipt/voucher/technical login remain the
    // manual fallback for whatever neither of those two catches (e.g. the
    // device's MAC itself rotated too).
    const reconnectedViaDevice = await attemptReturningDeviceAutoConnect();
    if (!reconnectedViaDevice) {
        const remembered = loadRememberedAccess();
        if (remembered) {
            // This is also reachable outside the captive-portal redirect (e.g. a
            // bookmarked visit from a device that's already fully connected) --
            // showing credentials here is what makes it possible to grab your
            // password to sign in a 2nd device without needing the M-PESA receipt
            // recovery flow.
            // After a refusal, leave the packages on screen so this device can
            // still buy; the error above says why it was turned away.
            if (!state.hotspot?.error) {
                showConnectedPanel(remembered, {
                    heading: "Access active",
                    skipAutoConnect: !state.hotspot?.login || !autoSignInAllowed()
                });
            }
        }
    }
    await loadPlansPromise;
}
void bootstrap();
signOutDeviceBtn.addEventListener("click", async () => {
    const entitlement = state.currentEntitlement;
    const deviceMac = currentDeviceMac();
    if (!entitlement || !deviceMac)
        return;
    if (!window.confirm("Sign out this device? Your package time keeps running."))
        return;
    signOutDeviceBtn.disabled = true;
    signOutDeviceBtn.textContent = "Signing out...";
    try {
        const response = await fetch(api("/entitlements/sign-out-device"), {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ username: entitlement.username, password: entitlement.password, deviceMac })
        });
        const payload = await response.json().catch(() => ({}));
        if (!response.ok)
            throw new Error(payload.error || "Couldn't sign this device out.");
        clearRememberedAccess();
        window.location.replace(`${portalReturnUrl()}?signedOut=1`);
    }
    catch (error) {
        signOutDeviceBtn.disabled = false;
        signOutDeviceBtn.textContent = "Sign out this device";
        showError(friendlyError(error, "Couldn't sign this device out."));
    }
});
if (new URLSearchParams(window.location.search).has("signedOut")) {
    const note = document.querySelector(".intro-note");
    if (note)
        note.textContent = "This device is signed out. Your package time keeps running.";
}
selectedSummary.addEventListener("click", (event) => {
    const option = event.target instanceof Element ? event.target.closest("[data-devices]") : null;
    if (!option)
        return;
    state.selectedDevices = Number(option.dataset.devices || 1);
    renderSelectedPlan();
});
let selectedUpgradePlanId = "";
packageUpgradeBtn.addEventListener("click", async () => {
    const entitlement = state.currentEntitlement;
    if (!entitlement)
        return;
    packageUpgradePanel.classList.remove("hidden");
    packageUpgradeStatus.textContent = "";
    packageUpgradeOptions.innerHTML = '<p class="device-locked">Checking available upgrades...</p>';
    try {
        const response = await fetch(api("/entitlements/package-upgrade/quote"), {
            method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ username: entitlement.username, password: entitlement.password })
        });
        const payload = await response.json().catch(() => ({}));
        const options = payload.data?.options || [];
        if (!response.ok || !options.length) {
            packageUpgradeOptions.innerHTML = `<p class="device-locked">${payload.data?.pending ? "An upgrade payment is already waiting for confirmation." : payload.data?.used ? "This package has already been upgraded. You can upgrade again after your next renewal." : "No eligible package upgrade is available right now."}</p>`;
            packageUpgradePay.disabled = true;
            return;
        }
        selectedUpgradePlanId = options[0].planId;
        const render = () => {
            packageUpgradeOptions.innerHTML = `<div class="device-picker">${options.map((option) => `<button type="button" class="device-option ${option.planId === selectedUpgradePlanId ? "active" : ""}" data-upgrade-plan="${esc(option.planId)}" data-upgrade-devices="${option.deviceLimit}"><strong>${esc(option.name)}</strong><span>${option.deviceLimit} devices</span><em>+${money(option.priceKsh)}</em></button>`).join("")}</div>`;
            const chosen = options.find((option) => option.planId === selectedUpgradePlanId);
            packageUpgradePay.textContent = chosen ? `Pay ${money(chosen.priceKsh)}` : "Pay upgrade";
            packageUpgradePay.disabled = !chosen;
        };
        packageUpgradeOptions.onclick = (event) => {
            const button = event.target instanceof Element ? event.target.closest("[data-upgrade-plan]") : null;
            if (!button)
                return;
            selectedUpgradePlanId = button.dataset.upgradePlan || "";
            render();
        };
        render();
    }
    catch (_error) {
        packageUpgradeOptions.innerHTML = "<p class=\"device-locked\">Couldn't load upgrade options. Try again.</p>";
    }
});
packageUpgradePay.addEventListener("click", async () => {
    const entitlement = state.currentEntitlement;
    const phone = normalizeMpesaPhoneInput(packageUpgradePhone.value);
    if (!entitlement || !selectedUpgradePlanId)
        return;
    if (!phone) {
        packageUpgradeStatus.textContent = "Enter the M-PESA number to pay with.";
        return;
    }
    packageUpgradePay.disabled = true;
    packageUpgradeStatus.textContent = "Check your phone for the M-PESA prompt.";
    try {
        const response = await fetch(api("/payments/mpesa/package-upgrade"), {
            method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ username: entitlement.username, password: entitlement.password, planId: selectedUpgradePlanId, deviceCount: Number(packageUpgradeOptions.querySelector("[data-upgrade-plan].active")?.dataset.upgradeDevices || 0), phone: phone.replace(/^\+/, ""), funnelSessionId })
        });
        const payload = await response.json().catch(() => ({}));
        if (!response.ok)
            throw new Error(payload.error || "Couldn't send the M-PESA prompt.");
        const paymentId = payload.data.id;
        const startedAt = Date.now();
        const poll = async () => {
            const result = await fetch(api(`/payments/${encodeURIComponent(paymentId)}`)).then((r) => r.json()).catch(() => null);
            if (result?.data?.status === "activated" && result.data.entitlement) {
                packageUpgradePanel.classList.add("hidden");
                packageUpgradePay.disabled = false;
                showConnectedPanel(result.data.entitlement, { heading: "Package upgraded", message: "Your package has been upgraded. Your login and expiry stay the same.", hideCredentials: true, freshGrant: true });
                return;
            }
            if (result?.data?.status === "failed") {
                packageUpgradeStatus.textContent = result?.data?.failureReason || "Payment didn't go through. Try again.";
                packageUpgradePay.disabled = false;
                return;
            }
            if (Date.now() - startedAt > 3 * 60 * 1000) {
                packageUpgradeStatus.textContent = "Still waiting for M-PESA. If you paid, the package will update shortly.";
                packageUpgradePay.disabled = false;
                return;
            }
            setTimeout(poll, 3000);
        };
        setTimeout(poll, 3000);
    }
    catch (error) {
        packageUpgradeStatus.textContent = friendlyError(error, "Couldn't send the M-PESA prompt.");
        packageUpgradePay.disabled = false;
    }
});
// "Add a device": pay the time-left share to raise this package's device
// limit (POST /payments/mpesa/add-device); RADIUS lets the extra device in
// as soon as the payment confirms.
let addDeviceChoice = 0;
addDeviceBtn.addEventListener("click", async () => {
    const entitlement = state.currentEntitlement;
    if (!entitlement)
        return;
    addDeviceBtn.classList.add("hidden");
    addDevicePanel.classList.remove("hidden");
    addDeviceStatus.textContent = "";
    addDeviceOptions.innerHTML = '<p class="device-locked">Loading prices...</p>';
    if (!addDevicePhone.value && /^254\d{9}$/.test(entitlement.username))
        addDevicePhone.value = `+${entitlement.username}`;
    try {
        const response = await fetch(api("/entitlements/add-device/quote"), {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ username: entitlement.username, password: entitlement.password })
        });
        const payload = await response.json().catch(() => ({}));
        const options = payload.data?.options || [];
        if (!response.ok || !options.length) {
            addDeviceOptions.innerHTML = '<p class="device-locked">This package can\'t take more devices.</p>';
            addDevicePay.disabled = true;
            return;
        }
        addDeviceChoice = options[0].devices;
        const render = () => {
            addDeviceOptions.innerHTML = `<div class="device-picker">${options
                .map((option) => `<button type="button" class="device-option ${option.devices === addDeviceChoice ? "active" : ""}" data-add-devices="${option.devices}"><strong>${option.devices}</strong><span>devices</span><em>+${money(option.priceKsh)}</em></button>`)
                .join("")}</div>`;
            const chosen = options.find((option) => option.devices === addDeviceChoice);
            addDevicePay.textContent = chosen ? `Pay ${money(chosen.priceKsh)}` : "Pay";
            addDevicePay.disabled = !chosen;
        };
        addDeviceOptions.onclick = (event) => {
            const button = event.target instanceof Element ? event.target.closest("[data-add-devices]") : null;
            if (!button)
                return;
            addDeviceChoice = Number(button.dataset.addDevices);
            render();
        };
        render();
    }
    catch (_error) {
        addDeviceOptions.innerHTML = '<p class="device-locked">Couldn\'t load prices. Try again.</p>';
    }
});
addDevicePay.addEventListener("click", async () => {
    const entitlement = state.currentEntitlement;
    const phone = normalizeMpesaPhoneInput(addDevicePhone.value);
    if (!entitlement || !addDeviceChoice)
        return;
    if (!phone) {
        addDeviceStatus.textContent = "Enter the M-PESA number to pay with.";
        return;
    }
    addDevicePay.disabled = true;
    trackFunnel("checkout_started", entitlement.planId);
    addDeviceStatus.textContent = "Check your phone for the M-PESA prompt.";
    try {
        const response = await fetch(api("/payments/mpesa/add-device"), {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ username: entitlement.username, password: entitlement.password, phone: phone.replace(/^\+/, ""), deviceCount: addDeviceChoice, funnelSessionId })
        });
        const payload = await response.json().catch(() => ({}));
        if (!response.ok || payload.data?.status === "failed")
            throw new Error(payload.error || "Couldn't send the M-PESA prompt.");
        const paymentId = payload.data.id;
        const startedAt = Date.now();
        const poll = async () => {
            const result = await fetch(api(`/payments/${encodeURIComponent(paymentId)}`)).then((r) => r.json()).catch(() => null);
            const status = result?.data?.status;
            if (status === "activated") {
                entitlement.deviceLimit = addDeviceChoice;
                addDevicePanel.classList.add("hidden");
                addDevicePay.disabled = false;
                await loadConnectCode(entitlement);
                renderDeviceList(entitlement);
                setDeviceFeedback(`Done. This package now covers ${addDeviceChoice} devices.`, "ok");
                return;
            }
            if (status === "failed") {
                addDeviceStatus.textContent = result?.data?.failureReason || "Payment didn't go through. Try again.";
                addDevicePay.disabled = false;
                return;
            }
            if (Date.now() - startedAt > 3 * 60 * 1000) {
                addDeviceStatus.textContent = "Still waiting for M-PESA. If you paid, your devices will update shortly.";
                addDevicePay.disabled = false;
                return;
            }
            setTimeout(poll, 3000);
        };
        setTimeout(poll, 3000);
    }
    catch (error) {
        addDeviceStatus.textContent = friendlyError(error, "Couldn't send the M-PESA prompt.");
        addDevicePay.disabled = false;
    }
});
document.getElementById("package-views")?.addEventListener("click", (event) => {
    const button = event.target instanceof Element ? event.target.closest("[data-view]") : null;
    if (!button)
        return;
    state.packageView = button.dataset.view || "all";
    renderPackageBrowser();
});
