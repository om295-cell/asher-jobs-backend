/**
 * Single Source of Truth for subscription plan pricing & discount math.
 * Always reads from the Subscription document controlled by Super Admin
 * at /admin/companies?tab=plans.
 */
const CYCLE_DISCOUNTS = {
  1: 0,
  3: 5,
  6: 10,
  9: 15,
  12: 20
};

function resolveEffectivePlanPrice(plan, billingMonths = 1, now = new Date()) {
  if (!plan) return null;

  const months = [1, 3, 6, 9, 12].includes(Number(billingMonths)) ? Number(billingMonths) : 1;
  // Prefer priceEgp; fall back to priceMonthlyEgp only if priceEgp is null/undefined
  const rawBase = plan.priceEgp != null && Number(plan.priceEgp) > 0
    ? Number(plan.priceEgp)
    : Number(plan.priceMonthlyEgp || 0);
  const basePricePerMonth = Math.max(0, Math.round(rawBase));

  const configuredDiscountPct = Math.min(100, Math.max(0, Number(plan.discountPct) || 0));
  const isDiscountActive = Boolean(
    configuredDiscountPct > 0 &&
    (!plan.discountStartsAt || new Date(plan.discountStartsAt) <= now) &&
    (!plan.discountEndsAt || new Date(plan.discountEndsAt) >= now)
  );

  const planDiscountPct = isDiscountActive ? configuredDiscountPct : 0;
  const effectiveMonthlyPrice = Math.max(0, Math.round(basePricePerMonth * (1 - planDiscountPct / 100)));

  const cycleDiscountPct = CYCLE_DISCOUNTS[months] || 0;
  const totalBeforeCycleDiscount = (basePricePerMonth * (1 - planDiscountPct / 100)) * months;
  const cycleDiscountAmount = Math.round((totalBeforeCycleDiscount * cycleDiscountPct) / 100);
  const totalAmountEgp = Math.max(0, Math.round(totalBeforeCycleDiscount - cycleDiscountAmount));

  const totalBeforeAnyDiscount = basePricePerMonth * months;
  const discountAmount = Math.max(0, totalBeforeAnyDiscount - totalAmountEgp);
  const discountPct = totalBeforeAnyDiscount > 0
    ? Math.round((discountAmount / totalBeforeAnyDiscount) * 100)
    : 0;

  return {
    planName: plan.planName,
    billingMonths: months,
    basePricePerMonth,
    effectiveMonthlyPrice,
    isDiscountActive,
    planDiscountPct,
    planDiscountLabel: isDiscountActive ? (plan.discountLabel || '') : '',
    cycleDiscountPct,
    discountPct,
    discountAmount,
    totalAmountEgp
  };
}

module.exports = {
  CYCLE_DISCOUNTS,
  resolveEffectivePlanPrice
};
