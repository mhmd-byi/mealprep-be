const { loadAllPlans, DEFAULT_PLANS, planPrices, lunchDinnerOfSub, pricePerMealOfPlan } = require('./planCatalog');

const pricingOf = (plan) => ({ price: plan.price, prices: planPrices(plan), meals: plan.meals });

let pricingByName = Object.fromEntries(DEFAULT_PLANS.map((plan) => [plan.name, pricingOf(plan)]));

const refreshPricing = async () => {
  const plans = await loadAllPlans();
  pricingByName = Object.fromEntries(plans.map((plan) => [plan.name, pricingOf(plan)]));
};

const hasRealPayment = (sub) => Boolean(sub.orderId) || Boolean(sub.paymentMethod);

const pricePerMealFor = (sub) => {
  if (Number.isFinite(sub.pricePerMeal) && sub.pricePerMeal > 0) return sub.pricePerMeal;
  const pricing = pricingByName[sub.plan];
  return pricing ? pricePerMealOfPlan(pricing, lunchDinnerOfSub(sub, pricing)) : 0;
};

const computeGrossAmount = (sub) => {
  if (!sub.totalMeals) return 0;
  return Math.round(pricePerMealFor(sub) * sub.totalMeals);
};

const computeNetRevenue = (sub) => {
  if (!hasRealPayment(sub)) return 0;
  if (sub.refundId) return 0;
  return computeGrossAmount(sub);
};

module.exports = {
  refreshPricing,
  hasRealPayment,
  pricePerMealFor,
  computeGrossAmount,
  computeNetRevenue
};
