const mongoose = require('mongoose');
const StockItem = require('../models/stockItemModel');
const StockMovement = require('../models/stockMovementModel');
const DishRecipe = require('../models/dishRecipeModel');
const StockUsageRun = require('../models/stockUsageRunModel');
const MealDelivery = require('../models/mealDeliveryModel');
const Subscription = require('../models/subscriptionModel');
const MealDietaryPreference = require('../models/mealDietaryPreferenceModel');
const Meal = require('../models/mealModel');
const MealLibraryItem = require('../models/mealLibraryItemModel');
const { carbTypeForSlot } = require('./carbTypeCatalog');
const { parseCalendarDate, calendarDateRangeUTC, istDayBoundsUTC } = require('./dateUtils');

const RECIPE_UNITS = { kg: 'g', L: 'ml' };
const UNKNOWN_CARB = 'unknown';

const recipeUnitFor = (unit) => RECIPE_UNITS[unit] || unit;
const recipeFactor = (unit) => (RECIPE_UNITS[unit] ? 1000 : 1);

const round = (value, places = 4) => {
  const factor = 10 ** places;
  return Math.round((Number(value) || 0) * factor) / factor;
};

const isNonVegType = (type) => String(type || '').toLowerCase().includes('non');
const textKey = (value) => String(value || '').trim().toLowerCase();

const eatersFor = (item, nonVegCategories) => {
  if (isNonVegType(item.type)) return ['non-veg'];
  const key = textKey(item.category);
  return key && nonVegCategories.has(key) ? ['veg'] : ['veg', 'non-veg'];
};

const dietOf = (sub, preference) => {
  if (sub.mealType === 'non-veg') return 'non-veg';
  if (sub.mealType === 'both') return preference === 'non-veg' ? 'non-veg' : 'veg';
  return 'veg';
};

const countServings = async (dateKey, slot) => {
  const { start, end } = istDayBoundsUTC(dateKey);
  const deliveries = await MealDelivery.find({ mealType: slot, date: { $gte: start, $lte: end } }, 'userId subscriptionId').lean();
  const subIds = [...new Set(deliveries.map((delivery) => String(delivery.subscriptionId || '')).filter(Boolean))];
  const subs = subIds.length ? await Subscription.find({ _id: { $in: subIds } }, 'userId mealType carbType dinnerCarbType').lean() : [];
  const subMap = new Map(subs.map((sub) => [String(sub._id), sub]));
  const bothUserIds = subs.filter((sub) => sub.mealType === 'both').map((sub) => sub.userId);
  const dayRange = calendarDateRangeUTC(dateKey);
  const prefs = bothUserIds.length
    ? await MealDietaryPreference.find(
        { userId: { $in: bothUserIds }, mealSlot: slot, date: { $gte: dayRange.start, $lte: dayRange.end } },
        'userId preference'
      ).lean()
    : [];
  const prefMap = new Map(prefs.map((pref) => [String(pref.userId), pref.preference]));

  const counts = { veg: new Map(), 'non-veg': new Map() };
  let served = 0;
  deliveries.forEach((delivery) => {
    const sub = subMap.get(String(delivery.subscriptionId || ''));
    if (!sub) return;
    const diet = dietOf(sub, prefMap.get(String(sub.userId)));
    const carb = carbTypeForSlot(sub, slot) || UNKNOWN_CARB;
    counts[diet].set(carb, (counts[diet].get(carb) || 0) + 1);
    served += 1;
  });
  return { counts, served };
};

const loadDayMenu = async (dateKey, slot) => {
  const { start, end } = calendarDateRangeUTC(dateKey);
  const meals = await Meal.find({ date: { $gte: start, $lte: end }, mealType: slot }, 'items').lean();
  return meals.flatMap((meal) => meal.items || []);
};

const computeUsage = async (dateKey, slot) => {
  const [menuItems, servings, library] = await Promise.all([
    loadDayMenu(dateKey, slot),
    countServings(dateKey, slot),
    MealLibraryItem.find({}, 'name').lean()
  ]);
  const { counts, served } = servings;
  const byId = new Map(library.map((entry) => [String(entry._id), entry]));
  const byName = new Map();
  library.forEach((entry) => {
    const key = textKey(entry.name);
    if (!byName.has(key)) byName.set(key, entry);
  });

  const nonVegCategories = new Set(menuItems.filter((item) => isNonVegType(item.type)).map((item) => textKey(item.category)).filter(Boolean));
  const dishes = menuItems.map((item) => {
    const linked = item.libraryItemId ? byId.get(String(item.libraryItemId)) : null;
    const libraryItem = linked || byName.get(textKey(item.name)) || null;
    const portionsByCarb = new Map();
    eatersFor(item, nonVegCategories).forEach((diet) => {
      counts[diet].forEach((count, carb) => portionsByCarb.set(carb, (portionsByCarb.get(carb) || 0) + count));
    });
    return { name: item.name, libraryItemId: libraryItem ? libraryItem._id : null, portionsByCarb };
  });

  const libraryIds = dishes.map((dish) => dish.libraryItemId).filter(Boolean);
  const recipes = libraryIds.length ? await DishRecipe.find({ libraryItemId: { $in: libraryIds } }).lean() : [];
  const recipeMap = new Map(recipes.map((recipe) => [String(recipe.libraryItemId), recipe]));
  const stockIds = [...new Set(recipes.flatMap((recipe) => recipe.lines.map((line) => String(line.itemId))))];
  const stockItems = stockIds.length ? await StockItem.find({ _id: { $in: stockIds } }, 'unit').lean() : [];
  const unitMap = new Map(stockItems.map((item) => [String(item._id), item.unit]));

  const usage = new Map();
  const portions = [];
  const missing = [];
  dishes.forEach((dish) => {
    dish.portionsByCarb.forEach((count, carb) => {
      if (!count) return;
      portions.push({ dishName: dish.name, libraryItemId: dish.libraryItemId, carbTypeSlug: carb, portions: count });
      if (!dish.libraryItemId) {
        missing.push({ dishName: dish.name, carbTypeSlug: carb, portions: count, reason: 'not_in_library' });
        return;
      }
      const recipe = recipeMap.get(String(dish.libraryItemId));
      if (!recipe || recipe.lines.length === 0) {
        missing.push({ dishName: dish.name, carbTypeSlug: carb, portions: count, reason: 'no_recipe' });
        return;
      }
      const lines = recipe.lines
        .map((line) => ({ line, perServing: (line.quantities.find((entry) => entry.carbTypeSlug === carb) || {}).quantity || 0 }))
        .filter((entry) => entry.perServing > 0 && unitMap.has(String(entry.line.itemId)));
      if (lines.length === 0) {
        missing.push({ dishName: dish.name, carbTypeSlug: carb, portions: count, reason: 'no_quantities' });
        return;
      }
      lines.forEach(({ line, perServing }) => {
        const key = String(line.itemId);
        const quantity = (perServing * count) / recipeFactor(unitMap.get(key));
        const entry = usage.get(key) || { total: 0, breakdown: [] };
        entry.total += quantity;
        entry.breakdown.push({ dishName: dish.name, libraryItemId: dish.libraryItemId, carbTypeSlug: carb, portions: count, quantity: round(quantity) });
        usage.set(key, entry);
      });
    });
  });

  return { hasMenu: menuItems.length > 0, served, portions, missing, usage };
};

const slotLabel = (slot) => (slot === 'dinner' ? 'Dinner' : 'Lunch');

const recordStockUsage = async (dateKey, slot, { runBy = 'auto' } = {}) => {
  const date = parseCalendarDate(dateKey);
  const result = await computeUsage(dateKey, slot);
  const run = await StockUsageRun.findOneAndUpdate(
    { date, slot },
    {
      $set: {
        mealsServed: result.served,
        hasMenu: result.hasMenu,
        portions: result.portions,
        missing: result.missing,
        itemsUsed: result.usage.size,
        runBy,
        runAt: new Date()
      }
    },
    { upsert: true, new: true, setDefaultsOnInsert: true }
  );
  await StockMovement.deleteMany({ usageRunId: run._id });
  if (result.usage.size > 0) {
    await StockMovement.insertMany(
      [...result.usage.entries()].map(([itemId, entry]) => ({
        itemId,
        date,
        kind: 'usage',
        quantity: -round(entry.total),
        slot,
        usageRunId: run._id,
        breakdown: entry.breakdown,
        note: `${slotLabel(slot)} meals on ${dateKey}`,
        createdByName: runBy
      }))
    );
  }
  return run;
};

const inventoryIsSetUp = async () => Boolean(await DishRecipe.exists({ 'lines.0': { $exists: true } }));

const toObjectIds = (ids) => ids.filter((id) => mongoose.Types.ObjectId.isValid(String(id))).map((id) => new mongoose.Types.ObjectId(String(id)));

const balancesAsOf = async (endDate, itemIds = null) => {
  const match = { date: { $lte: endDate } };
  if (itemIds) match.itemId = { $in: toObjectIds(itemIds) };
  const rows = await StockMovement.aggregate([{ $match: match }, { $group: { _id: '$itemId', quantity: { $sum: '$quantity' } } }]);
  return new Map(rows.map((row) => [String(row._id), round(row.quantity)]));
};

const averageCosts = async (endDate) => {
  const match = { kind: { $in: ['opening', 'purchase'] }, quantity: { $gt: 0 } };
  if (endDate) match.date = { $lte: endDate };
  const rows = await StockMovement.aggregate([
    { $match: match },
    { $group: { _id: '$itemId', quantity: { $sum: '$quantity' }, amount: { $sum: '$amount' } } }
  ]);
  return new Map(rows.map((row) => [String(row._id), row.quantity > 0 ? row.amount / row.quantity : 0]));
};

const inRange = (start, kind) => ({
  $sum: {
    $cond: [{ $and: [{ $gte: ['$date', start] }, ...(kind ? [{ $eq: ['$kind', kind] }] : [])] }, '$quantity', 0]
  }
});

const summaryRows = async (startDate, endDate) => {
  const rows = await StockMovement.aggregate([
    { $match: { date: { $lte: endDate } } },
    {
      $group: {
        _id: '$itemId',
        before: { $sum: { $cond: [{ $lt: ['$date', startDate] }, '$quantity', 0] } },
        openingEntries: inRange(startDate, 'opening'),
        purchased: inRange(startDate, 'purchase'),
        used: inRange(startDate, 'usage'),
        wasted: inRange(startDate, 'wastage'),
        adjusted: inRange(startDate, 'adjustment'),
        closing: { $sum: '$quantity' }
      }
    }
  ]);
  return new Map(
    rows.map((row) => [
      String(row._id),
      {
        opening: round(row.before + row.openingEntries),
        purchased: round(row.purchased),
        used: round(-row.used),
        wasted: round(-row.wasted),
        adjusted: round(row.adjusted),
        closing: round(row.closing)
      }
    ])
  );
};

module.exports = {
  RECIPE_UNITS,
  UNKNOWN_CARB,
  recipeUnitFor,
  recipeFactor,
  round,
  eatersFor,
  computeUsage,
  recordStockUsage,
  inventoryIsSetUp,
  balancesAsOf,
  averageCosts,
  summaryRows
};
