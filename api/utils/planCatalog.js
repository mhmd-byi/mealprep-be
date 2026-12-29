const Plan = require('../models/planModel');
const Subscription = require('../models/subscriptionModel');

const LUNCH_DINNER_VALUES = ['lunch', 'dinner', 'lunchAndDinner'];

const DEFAULT_PLANS = [
  {
    name: 'Trial Meal Pack',
    price: 349,
    meals: 1,
    period: 'Only',
    description: 'Best to know us',
    features: [
      'Assorted Meal Box',
      'Both Veg & Non Veg Available',
      'Just heat and eat, and CRUSH your goals',
      'Real food, real ingredients',
      'Meals will be delivered from Monday To Saturday only.'
    ],
    color: '#d97706',
    sortOrder: 1,
    websiteTitle: 'Taste & Try Pack',
    validityText: 'Valid for 7 days'
  },
  {
    name: 'Weekly Plan',
    price: 1699,
    meals: 6,
    period: 'Weekly',
    description: 'Perfect to try out weeks recipe',
    features: [
      '6 Days Plan',
      'Try New Recipe everyday',
      'Signature Meals',
      'Order now and save time',
      'Meals will be delivered from Monday To Saturday only.'
    ],
    color: '#16a34a',
    sortOrder: 2,
    websiteTitle: 'Smart Weekly Fuel',
    validityText: 'Valid for 7 days'
  },
  {
    name: 'Monthly Plan',
    price: 5999,
    meals: 26,
    period: 'Monthly',
    description: 'Go healthy for a month',
    features: [
      '26 Days Meal Plan',
      'Never be bored with our monthly rotating menus!',
      'Dietician recommended meals.',
      'Both Veg & Non veg plan available',
      'Real food, real ingredients',
      'Meals will be delivered from Monday To Saturday only.'
    ],
    color: '#2563eb',
    sortOrder: 3,
    websiteTitle: 'Commit To Monthly Fit Plan',
    validityText: 'Valid for 26 days'
  }
];

const positive = (value) => {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : null;
};

const planPrices = (plan) => {
  const base = positive(plan && plan.price) || 0;
  const stored = (plan && plan.prices) || {};
  return {
    lunch: positive(stored.lunch) || base,
    dinner: positive(stored.dinner) || base,
    lunchAndDinner: positive(stored.lunchAndDinner) || base * 2
  };
};

const startingPrice = (prices) => Math.min(prices.lunch, prices.dinner);

const lunchDinnerOfSub = (sub, plan) => {
  if (plan && positive(plan.meals) && Number(sub.totalMeals) >= plan.meals * 2) return 'lunchAndDinner';
  const lunch = (sub.lunchMeals || 0) + (sub.nextDayLunchMeals || 0) > 0;
  const dinner = (sub.dinnerMeals || 0) + (sub.nextDayDinnerMeals || 0) > 0;
  if (lunch && dinner) return 'lunchAndDinner';
  if (dinner) return 'dinner';
  return 'lunch';
};

const shapePlan = (plan) => ({
  _id: plan._id || null,
  name: plan.name,
  price: plan.price,
  meals: plan.meals,
  period: plan.period || '',
  description: plan.description || '',
  features: plan.features || [],
  prices: planPrices(plan),
  color: plan.color || '#6b7280',
  isActive: plan.isActive !== false,
  sortOrder: plan.sortOrder || 0,
  websiteTitle: plan.websiteTitle || '',
  validityText: plan.validityText || '',
  imageUrl: plan.imageUrl || ''
});

const loadAllPlans = async () => {
  const stored = await Plan.find().sort({ sortOrder: 1, createdAt: 1 }).lean();
  return stored.length > 0 ? stored : DEFAULT_PLANS;
};

const loadActivePlans = async () => (await loadAllPlans()).filter((plan) => plan.isActive !== false);

const findPlanByName = async (name, { activeOnly = false } = {}) => {
  const wanted = String(name || '').trim().toLowerCase();
  if (!wanted) return null;
  const plans = activeOnly ? await loadActivePlans() : await loadAllPlans();
  return plans.find((plan) => plan.name.toLowerCase() === wanted) || null;
};

const quotePlan = (plan, lunchDinner) => {
  const choice = LUNCH_DINNER_VALUES.includes(lunchDinner) ? lunchDinner : 'lunch';
  return { price: planPrices(plan)[choice], meals: plan.meals * (choice === 'lunchAndDinner' ? 2 : 1) };
};

const pricePerMealOfPlan = (plan, lunchDinner = 'lunch') => {
  const { price, meals } = quotePlan(plan, lunchDinner);
  return price / meals;
};

const MISSING_PRICE = { $or: [{ pricePerMeal: { $exists: false } }, { pricePerMeal: null }] };
const HAS_LUNCH = { $or: [{ lunchMeals: { $gt: 0 } }, { nextDayLunchMeals: { $gt: 0 } }] };
const HAS_DINNER = { $or: [{ dinnerMeals: { $gt: 0 } }, { nextDayDinnerMeals: { $gt: 0 } }] };
const NO_LUNCH = { lunchMeals: { $not: { $gt: 0 } }, nextDayLunchMeals: { $not: { $gt: 0 } } };

const backfillPricePerMeal = async (planName, plan) => {
  const set = (lunchDinner) => ({ $set: { pricePerMeal: pricePerMealOfPlan(plan, lunchDinner) } });
  const both = { $or: [{ $and: [HAS_LUNCH, HAS_DINNER] }, { totalMeals: { $gte: plan.meals * 2 } }] };
  await Subscription.updateMany({ plan: planName, $and: [MISSING_PRICE, both] }, set('lunchAndDinner'), { timestamps: false });
  await Subscription.updateMany({ plan: planName, $and: [MISSING_PRICE, HAS_DINNER, NO_LUNCH] }, set('dinner'), { timestamps: false });
  await Subscription.updateMany({ plan: planName, $and: [MISSING_PRICE] }, set('lunch'), { timestamps: false });
};

module.exports = {
  LUNCH_DINNER_VALUES,
  DEFAULT_PLANS,
  shapePlan,
  loadAllPlans,
  loadActivePlans,
  findPlanByName,
  planPrices,
  startingPrice,
  lunchDinnerOfSub,
  quotePlan,
  pricePerMealOfPlan,
  backfillPricePerMeal
};
