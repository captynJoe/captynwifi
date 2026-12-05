type Plan = { id: string; name: string; priceKsh: number; durationSeconds: number; rateLimit: string | null; site?: { name: string } };
type Account = { username: string; password: string; startsAt: string; expiresAt: string; rateLimit?: string | null; planName?: string | null };
const plansEl = document.querySelector<HTMLDivElement>("#pppoe-plans")!;
const form = document.querySelector<HTMLFormElement>("#pppoe-form")!;
const phoneEl = document.querySelector<HTMLInputElement>("#pppoe-phone")!;
const payButton = document.querySelector<HTMLButtonElement>("#pppoe-pay")!;
const statusEl = document.querySelector<HTMLParagraphElement>("#pppoe-status")!;
const resultEl = document.querySelector<HTMLDivElement>("#pppoe-result")!;
const receiptForm = document.querySelector<HTMLFormElement>("#pppoe-receipt-form")!;
const receiptEl = document.querySelector<HTMLInputElement>("#pppoe-receipt")!;
const receiptStatus = document.querySelector<HTMLParagraphElement>("#pppoe-receipt-status")!;
const basePath = window.location.pathname.startsWith("/wifi") ? "/wifi" : "";
const api = (path: string) => `${basePath}/api/public${path}`;
let plans: Plan[] = [];
let selectedPlan: Plan | null = null;
const daysEl = document.querySelector<HTMLInputElement>("#pppoe-days")!;
const dayPresets = document.querySelector<HTMLDivElement>("#pppoe-day-presets")!;
const dayNote = document.querySelector<HTMLElement>("#pppoe-day-note")!;
const accountEl = document.querySelector<HTMLParagraphElement>("#pppoe-account")!;
type ExistingAccount = { planId: string; planName: string; expiresAt: string; active: boolean };
let lookedUpPhone = "";
let pricing = { minDays: 15, fullRateDays: 30, maxDays: 3650 };
// Same rule as the server (services/pppoe.ts pppoePriceKsh), which prices
// the payment itself: the plan's daily rate, +20% under 30 days, rounded up
// to KSh 10.
function priceFor(plan: Plan, days: number) {
  const planDays = Math.max(1, Math.round(plan.durationSeconds / 86400));
  const percent = 100 + (days < pricing.fullRateDays ? 20 : 0);
  return Math.ceil((plan.priceKsh * days * percent) / (planDays * 100 * 10)) * 10;
}
function chosenDays() {
  const days = Math.floor(Number(daysEl.value));
  return Number.isFinite(days) && days >= pricing.minDays && days <= pricing.maxDays ? days : null;
}
let waiting = false;
const money = (amount: number) => `KSh ${new Intl.NumberFormat("en-KE").format(amount)}`;
const duration = (seconds: number) => `${Math.round(seconds / 86400)} days`;
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
function renderPlans() {
  plansEl.innerHTML = plans.map((plan) => `<button class="pppoe-plan${selectedPlan?.id === plan.id ? " selected" : ""}" type="button" data-plan="${esc(plan.id)}"><span><strong>${esc(plan.name.replace(/\s*monthly$/i, ""))}</strong><small>${money(plan.priceKsh)} per ${duration(plan.durationSeconds)}${plan.rateLimit ? ` · ${esc(plan.rateLimit)}` : ""}</small></span></button>`).join("") || '<p class="pppoe-muted">Plans are temporarily unavailable.</p>';
  const days = chosenDays();
  dayPresets.querySelectorAll<HTMLButtonElement>("[data-days]").forEach((b) => b.classList.toggle("selected", Number(b.dataset.days) === days));
  dayNote.textContent = days === null ? `${pricing.minDays} days or more.` : days < pricing.fullRateDays ? `Under ${pricing.fullRateDays} days costs 20% more per day.` : "";
  payButton.disabled = !selectedPlan || days === null || waiting;
  payButton.textContent = !selectedPlan ? "Choose a speed" : days === null ? `Choose ${pricing.minDays} days or more` : `Pay ${money(priceFor(selectedPlan, days))} for ${days} days`;
}
function showAccount(account: Account) {
  resultEl.classList.remove("hidden");
  resultEl.innerHTML = `<h3>Router login</h3><p class="pppoe-muted">${account.planName ? esc(account.planName) + " · " : ""}Active until ${new Date(account.expiresAt).toLocaleString("en-KE", { timeZone: "Africa/Nairobi" })} EAT</p><p>Username</p><p class="pppoe-credentials">${esc(account.username)}</p><p>Password</p><p class="pppoe-credentials">${esc(account.password)}</p><button id="pppoe-copy" class="pppoe-button" type="button">Copy login details</button><p class="pppoe-muted">Save these credentials. Enter them in the Tenda WAN settings under PPPoE.</p>`;
  document.querySelector<HTMLButtonElement>("#pppoe-copy")?.addEventListener("click", async () => {
    await navigator.clipboard.writeText(`Username: ${account.username}\nPassword: ${account.password}`);
    statusEl.textContent = "Login details copied.";
  });
}
async function loadPlans() {
  try {
    const response = await fetch(api("/pppoe/plans"));
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || "Unable to load monthly plans.");
    plans = payload.data || [];
    if (payload.pricing) pricing = { ...pricing, ...payload.pricing };
    daysEl.min = String(pricing.minDays);
    selectedPlan = plans[0] || null;
    renderPlans();
  } catch (error) {
    plansEl.innerHTML = `<p class="pppoe-muted">${esc(error instanceof Error ? error.message : "Unable to load monthly plans.")}</p>`;
  }
}
dayPresets.addEventListener("click", (event) => {
  const button = (event.target as HTMLElement).closest<HTMLButtonElement>("[data-days]");
  if (!button) return;
  daysEl.value = button.dataset.days || "30";
  renderPlans();
});
daysEl.addEventListener("input", renderPlans);

// Renew: the number they pay with finds their account, so they see what
// they have, their speed is pre-selected, and paying adds days to it.
const when = (iso: string) => new Date(iso).toLocaleString("en-KE", { timeZone: "Africa/Nairobi", weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
function timeLeft(ms: number) {
  const hours = Math.floor(ms / 3600000);
  return hours >= 48 ? `${Math.floor(hours / 24)} days left` : hours >= 24 ? `1 day ${hours - 24} h left` : `${Math.max(1, hours)} h left`;
}
function showExisting(account: ExistingAccount | null) {
  if (!account) { accountEl.classList.add("hidden"); return; }
  const plan = plans.find((p) => p.id === account.planId);
  const speed = (plan?.name ?? account.planName).replace(/\s*monthly$/i, "");
  const leftMs = new Date(account.expiresAt).getTime() - Date.now();
  if (account.active && leftMs > 0) {
    const soon = leftMs <= 3 * 86400000;
    accountEl.className = `pppoe-account${soon ? " warn" : ""}`;
    accountEl.textContent = `Your PPPoE: ${speed}, ends ${when(account.expiresAt)} (${timeLeft(leftMs)}).${soon ? " Add days now to stay connected." : ""} Paying adds days to it, same router login.`;
  } else {
    accountEl.className = "pppoe-account warn";
    accountEl.textContent = `Your PPPoE (${speed}) ended ${when(account.expiresAt)}. Paying turns it back on with the same router login.`;
  }
  if (plan) { selectedPlan = plan; renderPlans(); }
}
async function lookUpAccount() {
  const phone = phoneEl.value.replace(/[\s-]/g, "");
  if (!/^(?:\+?254|0)[17]\d{8}$/.test(phone) || phone === lookedUpPhone) return;
  lookedUpPhone = phone;
  try {
    const response = await fetch(api(`/pppoe/account?phone=${encodeURIComponent(phone)}`));
    const payload = await response.json().catch(() => ({}));
    if (phone === lookedUpPhone) showExisting(response.ok ? payload.data : null);
  } catch (_error) {
    showExisting(null);
  }
}
phoneEl.addEventListener("input", () => { void lookUpAccount(); });
phoneEl.addEventListener("change", () => { void lookUpAccount(); });
plansEl.addEventListener("click", (event) => {
  const button = (event.target as HTMLElement).closest<HTMLButtonElement>("[data-plan]");
  if (!button) return;
  selectedPlan = plans.find((plan) => plan.id === button.dataset.plan) || null;
  renderPlans();
});
async function pollPayment(paymentId: string) {
  for (let attempt = 0; attempt < 90; attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 2000));
    const response = await fetch(api(`/payments/${encodeURIComponent(paymentId)}`));
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || "Unable to check payment status.");
    const payment = payload.data;
    if (payment.status === "activated" && payment.pppoeAccount) {
      showAccount(payment.pppoeAccount);
      statusEl.textContent = "Payment received. Your PPPoE login is ready.";
      lookedUpPhone = "";
      void lookUpAccount();
      return;
    }
    if (payment.status === "activated" && payment.pppoeExpired) {
      throw new Error("That subscription has expired. Buy more days to renew the router login.");
    }
    if (payment.status === "failed") throw new Error(payment.failureReason || "Payment failed or was cancelled. You can try again.");
    statusEl.textContent = "Waiting for M-PESA confirmation…";
  }
  statusEl.textContent = "Payment is still processing. This page will keep your request; use the receipt code below to restore your login once confirmed.";
}
form.addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!selectedPlan || waiting || chosenDays() === null) return;
  waiting = true;
  resultEl.classList.add("hidden");
  renderPlans();
  statusEl.textContent = "Sending M-PESA prompt…";
  try {
    const response = await fetch(api("/payments/mpesa/stk"), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ accessType: "pppoe", planId: selectedPlan.id, phone: phoneEl.value.trim(), days: chosenDays() ?? pricing.fullRateDays }) });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || "Unable to start M-PESA payment.");
    statusEl.textContent = payload.data.customerMessage || "Enter your M-PESA PIN to complete payment.";
    await pollPayment(payload.data.id);
  } catch (error) {
    statusEl.textContent = error instanceof Error ? error.message : "Unable to complete payment.";
  } finally {
    waiting = false;
    renderPlans();
  }
});
receiptForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  receiptStatus.textContent = "Looking up your payment…";
  try {
    const response = await fetch(api("/payments/lookup-by-receipt"), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ receipt: receiptEl.value.trim(), phone: phoneEl.value.trim() }) });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || "Could not restore this PPPoE login.");
    showAccount(payload.data);
    receiptStatus.textContent = "Your active PPPoE login has been restored.";
  } catch (error) {
    receiptStatus.textContent = error instanceof Error ? error.message : "Could not restore this PPPoE login.";
  }
});
void loadPlans();

export {};
