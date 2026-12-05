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
const receiptPhone = document.querySelector<HTMLInputElement>("#pppoe-receipt-phone")!;
const basePath = window.location.pathname.startsWith("/wifi") ? "/wifi" : "";
const api = (path: string) => `${basePath}/api/public${path}`;
let plans: Plan[] = [];
let selectedPlan: Plan | null = null;
const dayNote = document.querySelector<HTMLElement>("#pppoe-day-note")!;
type ExistingAccount = { planId: string; planName: string; expiresAt: string; active: boolean };
let pricing = { minDays: 15, fullRateDays: 30, maxDays: 3650 };
// Same rule as the server (services/pppoe.ts pppoePriceKsh), which prices
// the payment itself: the plan's daily rate, +20% under 30 days, rounded up
// to KSh 10.
function priceFor(plan: Plan, days: number) {
  const planDays = Math.max(1, Math.round(plan.durationSeconds / 86400));
  const percent = 100 + (days < pricing.fullRateDays ? 20 : 0);
  return Math.ceil((plan.priceKsh * days * percent) / (planDays * 100 * 10)) * 10;
}
// Days: 15 / 30 / 60, or Custom, which opens its own "Custom days" box (a
// bare number box beside the presets read as a fourth preset).
function dayPicker(presets: HTMLElement, input: HTMLInputElement, customBox: HTMLElement, onChange: () => void) {
  let custom = false;
  let preset = 30;
  const picker = {
    custom: () => custom,
    days(): number | null {
      if (custom && !input.value.trim()) return null;
      const days = custom ? Math.floor(Number(input.value)) : preset;
      return Number.isFinite(days) && days >= pricing.minDays && days <= pricing.maxDays ? days : null;
    },
    set(days: number) { custom = false; preset = days; picker.render(); },
    render() {
      presets.querySelectorAll<HTMLButtonElement>("button").forEach((b) => b.classList.toggle("selected", b.hasAttribute("data-custom") ? custom : !custom && Number(b.dataset.days) === preset));
      customBox.classList.toggle("hidden", !custom);
      input.min = String(pricing.minDays);
    }
  };
  presets.addEventListener("click", (event) => {
    const button = (event.target as HTMLElement).closest<HTMLButtonElement>("button");
    if (!button) return;
    custom = button.hasAttribute("data-custom");
    if (!custom) preset = Number(button.dataset.days) || 30;
    picker.render();
    if (custom) input.focus();
    onChange();
  });
  input.addEventListener("input", onChange);
  return picker;
}
const endDate = (from: number, days: number) => new Date(from + days * 86400000).toLocaleDateString("en-KE", { timeZone: "Africa/Nairobi", weekday: "short", day: "numeric", month: "short", year: new Date(from + days * 86400000).getFullYear() === new Date().getFullYear() ? undefined : "numeric" });
// What the days choice means: too few, the under-30 premium, when it ends.
function daysNote(picker: { custom: () => boolean; days: () => number | null }, endsFrom: number | null) {
  const days = picker.days();
  if (days === null) return picker.custom() ? `Type how many days: ${pricing.minDays} or more.` : "";
  const parts = endsFrom === null ? [] : [`Runs until ${endDate(endsFrom, days)}.`];
  if (days < pricing.fullRateDays) parts.push(`Under ${pricing.fullRateDays} days costs 20% more per day.`);
  return parts.join(" ");
}
const payLabel = (plan: Plan | null | undefined, picker: { custom: () => boolean; days: () => number | null }) => {
  const days = picker.days();
  if (!plan) return "Choose a speed";
  if (days === null) return picker.custom() ? `Enter ${pricing.minDays} days or more` : "Choose days";
  return `Pay ${money(priceFor(plan, days))} for ${days} days`;
};
let waiting = false;
const money = (amount: number) => `KSh ${new Intl.NumberFormat("en-KE").format(amount)}`;
const duration = (seconds: number) => `${Math.round(seconds / 86400)} days`;
const speedName = (name: string) => name.replace(/\s*monthly$/i, "");
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
// Each speed shows its price for the days chosen (the monthly price until
// a valid number of days is in).
function renderPlans() {
  const days = newDays.days();
  plansEl.innerHTML = plans.map((plan) => `<button class="pppoe-plan${selectedPlan?.id === plan.id ? " selected" : ""}" type="button" data-plan="${esc(plan.id)}" aria-pressed="${selectedPlan?.id === plan.id}"><span class="pppoe-plan-name">${esc(speedName(plan.name))}</span><span class="pppoe-plan-price">${days === null ? `${money(plan.priceKsh)}<small>per ${duration(plan.durationSeconds)}</small>` : `${money(priceFor(plan, days))}<small>${days} days</small>`}</span></button>`).join("") || '<p class="pppoe-muted">Speeds are unavailable right now. Try again shortly.</p>';
  newDays.render();
  dayNote.textContent = daysNote(newDays, Date.now());
  payButton.disabled = !selectedPlan || days === null || waiting;
  payButton.textContent = payLabel(selectedPlan, newDays);
}
function showAccount(account: Account) {
  resultEl.classList.remove("hidden");
  resultEl.innerHTML = `<h3>Router login</h3><p class="pppoe-muted">${account.planName ? esc(account.planName) + " · " : ""}Active until ${new Date(account.expiresAt).toLocaleString("en-KE", { timeZone: "Africa/Nairobi" })} EAT</p><p>Username</p><p class="pppoe-credentials">${esc(account.username)}</p><p>Password</p><p class="pppoe-credentials">${esc(account.password)}</p><button id="pppoe-copy" class="primary pppoe-wide" type="button">Copy login details</button><p class="pppoe-muted">Save these credentials. Enter them in the Tenda WAN settings under PPPoE.</p>`;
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
    // Opened from a ?phone= link: look the account up once speeds are known.
    if (findPhone.value) setTimeout(() => void findAccount(), 0);
    selectedPlan = plans[0] || null;
    renderPlans();
  } catch (error) {
    plansEl.innerHTML = `<p class="pppoe-muted">${esc(error instanceof Error ? error.message : "Unable to load speeds.")}</p>`;
  }
}
const newDays = dayPicker(
  document.querySelector<HTMLElement>("#pppoe-day-presets")!,
  document.querySelector<HTMLInputElement>("#pppoe-days")!,
  document.querySelector<HTMLElement>("#pppoe-day-custom")!,
  () => renderPlans()
);

// Find account: the phone number registered to the package finds it -- its
// speed and end date (never the login) -- and they pay to add days there.
const findForm = document.querySelector<HTMLFormElement>("#pppoe-find-form")!;
const findPhone = document.querySelector<HTMLInputElement>("#pppoe-find-phone")!;
const findStatus = document.querySelector<HTMLParagraphElement>("#pppoe-find-status")!;
const findResult = document.querySelector<HTMLDivElement>("#pppoe-find-result")!;
const findSummary = document.querySelector<HTMLParagraphElement>("#pppoe-find-summary")!;
const findSpeed = document.querySelector<HTMLSelectElement>("#pppoe-find-speed")!;
const findNote = document.querySelector<HTMLElement>("#pppoe-find-note")!;
const findPay = document.querySelector<HTMLButtonElement>("#pppoe-find-pay")!;
let found: ExistingAccount | null = null;
let findPaying = false;
const when = (iso: string) => new Date(iso).toLocaleString("en-KE", { timeZone: "Africa/Nairobi", weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
function timeLeft(ms: number) {
  const hours = Math.floor(ms / 3600000);
  return hours >= 48 ? `${Math.floor(hours / 24)} days left` : hours >= 24 ? `1 day ${hours - 24} h left` : `${Math.max(1, hours)} h left`;
}
const findDays = dayPicker(
  document.querySelector<HTMLElement>("#pppoe-find-presets")!,
  document.querySelector<HTMLInputElement>("#pppoe-find-days")!,
  document.querySelector<HTMLElement>("#pppoe-find-custom")!,
  () => renderFound()
);
function renderFound() {
  if (!found) { findResult.classList.add("hidden"); return; }
  findResult.classList.remove("hidden");
  const leftMs = new Date(found.expiresAt).getTime() - Date.now();
  const active = found.active && leftMs > 0;
  const soon = active && leftMs <= 3 * 86400000;
  findSummary.className = `pppoe-account${!active || soon ? " warn" : ""}`;
  findSummary.textContent = active
    ? `${speedName(found.planName)} · ends ${when(found.expiresAt)} (${timeLeft(leftMs)})${soon ? ". Add days now to stay connected." : ""}`
    : `${speedName(found.planName)} · ended ${when(found.expiresAt)}. Paying turns it back on with the same router login.`;
  const plan = plans.find((p) => p.id === findSpeed.value);
  const days = findDays.days();
  findDays.render();
  // Same speed: the days go on after the current end (server: pppoeExtendedExpiry).
  // New speed: days left are converted by value, so no single end date to show.
  const changing = Boolean(plan && plan.id !== found.planId);
  findNote.textContent = changing
    ? [daysNote(findDays, null), days === null ? "" : "Your days left are converted to the new speed by value."].filter(Boolean).join(" ")
    : daysNote(findDays, Math.max(Date.now(), new Date(found.expiresAt).getTime()));
  findPay.disabled = !plan || days === null || findPaying;
  findPay.textContent = payLabel(plan, findDays);
}
async function findAccount() {
  const phone = findPhone.value.replace(/[\s-]/g, "");
  found = null;
  renderFound();
  if (!/^(?:\+?254|0)[17]\d{8}$/.test(phone)) { findStatus.textContent = "Enter the phone number registered to the package."; return; }
  findStatus.textContent = "Finding…";
  try {
    const response = await fetch(api(`/pppoe/account?phone=${encodeURIComponent(phone)}`));
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(payload.error || "Couldn't look that up. Try again.");
    if (!payload.data) { findStatus.textContent = "No PPPoE account for that number. Choose a speed below to start one."; return; }
    found = payload.data as ExistingAccount;
    findSpeed.innerHTML = plans.map((p) => `<option value="${esc(p.id)}">${esc(speedName(p.name))}</option>`).join("");
    if (plans.some((p) => p.id === found!.planId)) findSpeed.value = found.planId;
    findDays.set(pricing.fullRateDays);
    findStatus.textContent = "";
    renderFound();
  } catch (error) {
    findStatus.textContent = error instanceof Error ? error.message : "Couldn't look that up. Try again.";
  }
}
findForm.addEventListener("submit", (event) => { event.preventDefault(); void findAccount(); });
findSpeed.addEventListener("change", renderFound);
findPay.addEventListener("click", async () => {
  const days = findDays.days();
  if (!found || days === null || findPaying) return;
  findPaying = true;
  renderFound();
  findStatus.textContent = "Sending M-PESA prompt…";
  try {
    const response = await fetch(api("/payments/mpesa/stk"), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ accessType: "pppoe", planId: findSpeed.value, phone: findPhone.value.trim(), days }) });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || "Unable to start M-PESA payment.");
    findStatus.textContent = payload.data.customerMessage || "Enter your M-PESA PIN to complete payment.";
    await pollPayment(payload.data.id, findStatus, async () => {
      findStatus.textContent = "Payment received. Days added.";
      await findAccount();
      findStatus.textContent = "Payment received. Days added.";
    });
  } catch (error) {
    findStatus.textContent = error instanceof Error ? error.message : "Unable to complete payment.";
  } finally {
    findPaying = false;
    renderFound();
  }
});
// A link with ?phone=07... opens the account straight away (to send to
// customers whose days are running low).
const linkedPhone = new URLSearchParams(window.location.search).get("phone");
if (linkedPhone) findPhone.value = linkedPhone;
plansEl.addEventListener("click", (event) => {
  const button = (event.target as HTMLElement).closest<HTMLButtonElement>("[data-plan]");
  if (!button) return;
  selectedPlan = plans.find((plan) => plan.id === button.dataset.plan) || null;
  renderPlans();
});
async function pollPayment(paymentId: string, target: HTMLElement = statusEl, onRenewed?: () => Promise<void>) {
  for (let attempt = 0; attempt < 90; attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 2000));
    const response = await fetch(api(`/payments/${encodeURIComponent(paymentId)}`));
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || "Unable to check payment status.");
    const payment = payload.data;
    if (payment.status === "activated" && payment.pppoeAccount) {
      // Paid from Find account: days added, no need to show the login again.
      if (onRenewed) { await onRenewed(); return; }
      showAccount(payment.pppoeAccount);
      statusEl.textContent = "Payment received. Your PPPoE login is ready.";
      return;
    }
    if (payment.status === "activated" && payment.pppoeExpired) {
      throw new Error("That subscription has expired. Buy more days to renew the router login.");
    }
    if (payment.status === "failed") throw new Error(payment.failureReason || "Payment failed or was cancelled. You can try again.");
    target.textContent = "Waiting for M-PESA confirmation…";
  }
  target.textContent = "Payment is still processing. This page will keep your request; use the receipt code below to restore your login once confirmed.";
}
form.addEventListener("submit", async (event) => {
  event.preventDefault();
  const days = newDays.days();
  if (!selectedPlan || waiting || days === null) return;
  waiting = true;
  resultEl.classList.add("hidden");
  renderPlans();
  statusEl.textContent = "Sending M-PESA prompt…";
  try {
    const response = await fetch(api("/payments/mpesa/stk"), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ accessType: "pppoe", planId: selectedPlan.id, phone: phoneEl.value.trim(), days }) });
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
    const response = await fetch(api("/payments/lookup-by-receipt"), { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ receipt: receiptEl.value.trim(), phone: receiptPhone.value.trim() }) });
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
