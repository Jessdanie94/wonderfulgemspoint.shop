/**
 * reconciliationPayout.js
 * Jesse's Digital Ventures — Saskatchewan (CST)
 * Purpose: Read-only reconciliation & payout guardrails.
 * Policy: NEVER execute charges, transfers, refunds, or renewals automatically.
 */

export const RECONCILIATION_CONFIG = {
  timezone: "America/Regina", // Saskatchewan (CST year-round)
  reviewer: "Jesse Daniels",
  currencyPrimary: "CAD",
  currencySecondary: "USD",

  // Guardrails: hard stops to protect personal cash & Visa 1696
  guardrails: {
    allowAutoCharge: false,
    allowAutoTopUp: false,
    allowAutoFulfillment: false,
    allowAutoRenewal: false,
    allowPersonalCashFulfillment: false,
    metaUnpaidBalanceHeld: { amount: 6.02, currency: "CAD", intentionallyUnpaid: true },
    protectedCardLast4: "1696",
    payoutBankLast4: "1731", // CIBC
  },

  // Pending / scheduled risks to flag immediately
  deadlines: [
    {
      id: "sellvia_ad_plan_1",
      provider: "Stripe / Sellvia",
      amountPerDay: 12.80,
      currency: "USD",
      renewalDate: "2026-12-28",
      cardLast4: "1696",
      action: "CANCEL_BEFORE_RENEWAL",
    },
    {
      id: "sellvia_ad_plan_2",
      provider: "Stripe / Sellvia",
      amountPerDay: 11.20,
      currency: "USD",
      renewalDate: "2026-12-28",
      cardLast4: "1696",
      action: "CANCEL_BEFORE_RENEWAL",
    },
  ],

  // Expected payout tracking baselines
  sellviaBaseline: {
    trackedIncomingAmount: 110.26,
    currency: "USD",
  },
};

/**
 * Evaluates a daily reconciliation snapshot and returns flags + summary.
 * Pure read-only function — performs no network or financial mutations.
 */
export function runReconciliation(snapshot = {}, config = RECONCILIATION_CONFIG) {
  const nowIso = new Date().toISOString();
  const alerts = [];
  const checks = [];

  const {
    sellvia = {},
    visa1696 = {},
    square = {},
    payhip = {},
    automation = {},
  } = snapshot;

  // 1. Sellvia balance & Incoming $110.26 tracking
  const incoming = Number(sellvia.incomingBalance ?? 0);
  const available = Number(sellvia.availableBalance ?? 0);
  const processingCreditsIncreasedByAuto = Boolean(sellvia.processingCreditsAutoTransfer);

  if (incoming < config.sellviaBaseline.trackedIncomingAmount && available < config.sellviaBaseline.trackedIncomingAmount) {
    alerts.push({
      level: "HIGH",
      area: "SELLVIA",
      message: `Tracked $${config.sellviaBaseline.trackedIncomingAmount.toFixed(2)} Incoming is neither in Incoming ($${incoming.toFixed(2)}) nor Available ($${available.toFixed(2)}).`,
    });
  } else {
    checks.push("PASS: Sellvia $110.26 Incoming tracked or cleared to Available.");
  }

  if (processingCreditsIncreasedByAuto) {
    alerts.push({
      level: "CRITICAL",
      area: "SELLVIA",
      message: "Processing Credits increased due to an automatic transfer. Pause and review immediately.",
    });
  }

  // 2. Visa 1696 charge guard
  const forbiddenCharges = [
    ["newSellviaCharge", "Sellvia charge"],
    ["newStripeCharge", "Stripe charge"],
    ["newMetaCharge", "Meta ad charge"],
    ["newPlootoCharge", "Plooto charge"],
    ["unknownCharge", "Unknown verification/tax/renewal charge"],
  ];

  for (const [key, label] of forbiddenCharges) {
    if (visa1696[key]) {
      alerts.push({
        level: "CRITICAL",
        area: "VISA_1696",
        message: `Unexpected ${label} detected on Visa ${config.guardrails.protectedCardLast4}.`,
      });
    }
  }

  // 3. Square -> CIBC 1731 payout check
  if (square.transferDestinationLast4 && square.transferDestinationLast4 !== config.guardrails.payoutBankLast4) {
    alerts.push({
      level: "CRITICAL",
      area: "SQUARE",
      message: `Transfer destination mismatch: expected CIBC ${config.guardrails.payoutBankLast4}, got ${square.transferDestinationLast4}.`,
    });
  } else if (square.transferDestinationLast4 === config.guardrails.payoutBankLast4) {
    checks.push(`PASS: Square payout destination confirmed as CIBC ${config.guardrails.payoutBankLast4}.`);
  }

  // 4. Payhip / PayPal readiness
  if (payhip.paypalRestricted) {
    alerts.push({
      level: "MEDIUM",
      area: "PAYHIP_PAYPAL",
      message: "PayPal account verification pending (upload Business_Registration_Summary.pdf + signed Letter of authorisation).",
    });
  }

  // 5. Automation safety switches
  const requiredOff = [
    ["sellviaAdsOn", "Sellvia ads"],
    ["metaCampaignOn", "Meta parent campaign"],
    ["sellviaAutoTopUpOn", "Sellvia auto top-up"],
    ["sellviaAutoFulfillmentOn", "Sellvia auto-fulfillment"],
  ];

  for (const [key, label] of requiredOff) {
    if (automation[key]) {
      alerts.push({
        level: "CRITICAL",
        area: "AUTOMATION",
        message: `${label} is ON. Must remain OFF.`,
      });
    }
  }

  // 6. Pending deadline check
  const pendingDeadlines = config.deadlines.filter((d) => !snapshot.canceledDeadlines?.includes(d.id));
  if (pendingDeadlines.length > 0) {
    for (const d of pendingDeadlines) {
      alerts.push({
        level: "HIGH",
        area: "DEADLINE",
        message: `Pending cancellation: ${d.provider} ($${d.amountPerDay.toFixed(2)}/day ${d.currency}) renews ${d.renewalDate} on Visa ${d.cardLast4}.`,
      });
    }
  }

  return {
    timestampUtc: nowIso,
    reviewer: config.reviewer,
    status: alerts.some((a) => a.level === "CRITICAL")
      ? "ACTION_REQUIRED_CRITICAL"
      : alerts.length > 0
      ? "REVIEW_NEEDED"
      : "ALL_CLEAR",
    checks,
    alerts,
  };
}
