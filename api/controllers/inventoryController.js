const mongoose = require('mongoose');
const StockCategory = require('../models/stockCategoryModel');
const StockItem = require('../models/stockItemModel');
const { STOCK_UNITS } = require('../models/stockItemModel');
const StockMovement = require('../models/stockMovementModel');
const { MOVEMENT_KINDS } = require('../models/stockMovementModel');
const DishRecipe = require('../models/dishRecipeModel');
const StockUsageRun = require('../models/stockUsageRunModel');
const MealLibraryItem = require('../models/mealLibraryItemModel');
const Expense = require('../models/expenseModel');
const ExpenseCategory = require('../models/expenseCategoryModel');
const { requireAdmin } = require('../utils/requireAdmin');
const { loadAllCarbTypes, shapeCarbType } = require('../utils/carbTypeCatalog');
const { parseCalendarDate, todayCalendarDateUTC, calendarDateKey } = require('../utils/dateUtils');
const inv = require('../utils/inventory');

const DEFAULT_CATEGORIES = ['Vegetables', 'Dairy', 'Meat & Poultry', 'Grains & Pulses', 'Sauces & Condiments', 'Spices', 'Oils', 'Packaging', 'Other'];
const RAW_MATERIAL_CATEGORY = 'Raw Material';
const MANUAL_KINDS = ['opening', 'purchase', 'wastage', 'adjustment'];
const MAX_QUANTITY = 1000000;
const MAX_AMOUNT = 10000000;
const MAX_RECIPE_QUANTITY = 100000;
const MAX_LIST = 1000;

const isObjectId = (value) => mongoose.Types.ObjectId.isValid(String(value || '')) && /^[a-f0-9]{24}$/i.test(String(value));
const isDateKey = (value) => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(parseCalendarDate(value).getTime());
const todayKey = () => calendarDateKey(todayCalendarDateUTC());
const text = (value, max) => (typeof value === 'string' ? value.trim().replace(/\s+/g, ' ').slice(0, max) : '');
const toNumber = (value) => (value === '' || value === null || value === undefined ? NaN : Number(value));
const round2 = (value) => Math.round((Number(value) || 0) * 100) / 100;
const adminName = (admin) => `${admin.firstName || ''} ${admin.lastName || ''}`.trim() || admin.email || 'Admin';
const formatQty = (value) => String(inv.round(value, 3));

const serverError = (res, label, error) => {
  console.error(`Error ${label}:`, error);
  res.status(500).json({ message: 'Something went wrong. Please try again.' });
};

const findByName = (Model, name, excludeId) =>
  Model.findOne({ name, ...(excludeId ? { _id: { $ne: excludeId } } : {}) }).collation({ locale: 'en', strength: 2 });

const checkDate = (value, label = 'date') => {
  if (!isDateKey(value)) return { error: `Choose a ${label}.` };
  if (value > todayKey()) return { error: `The ${label} can't be in the future.` };
  return { value };
};

const rangeFromQuery = (query) => {
  const end = isDateKey(query.end) ? query.end : todayKey();
  const start = isDateKey(query.start) ? query.start : `${end.slice(0, 8)}01`;
  return start <= end ? { start, end } : { start: end, end: start };
};

const ensureCategories = async () => {
  if ((await StockCategory.countDocuments()) > 0) return;
  try {
    await StockCategory.bulkWrite(
      DEFAULT_CATEGORIES.map((name, index) => ({
        updateOne: { filter: { name }, update: { $setOnInsert: { sortOrder: index + 1 } }, upsert: true }
      }))
    );
  } catch (error) {
    if (error.code !== 11000) throw error;
  }
};

const categoryNames = async () => new Map((await StockCategory.find({}, 'name').lean()).map((category) => [String(category._id), category.name]));

const shapeItem = (item, names) => ({
  _id: item._id,
  name: item.name,
  unit: item.unit,
  recipeUnit: inv.recipeUnitFor(item.unit),
  categoryId: item.categoryId || null,
  categoryName: (item.categoryId && names.get(String(item.categoryId))) || '',
  reorderLevel: item.reorderLevel || 0,
  isActive: item.isActive !== false
});

const usageOf = async () => {
  const [movementCounts, recipeCounts] = await Promise.all([
    StockMovement.aggregate([{ $group: { _id: '$itemId', count: { $sum: 1 } } }]),
    DishRecipe.aggregate([{ $unwind: '$lines' }, { $group: { _id: '$lines.itemId', count: { $sum: 1 } } }])
  ]);
  return {
    movements: new Map(movementCounts.map((row) => [String(row._id), row.count])),
    recipes: new Map(recipeCounts.map((row) => [String(row._id), row.count]))
  };
};

const listCategories = async (req, res) => {
  try {
    const admin = await requireAdmin(req, res);
    if (!admin) return;
    await ensureCategories();
    const [categories, counts] = await Promise.all([
      StockCategory.find().sort({ sortOrder: 1, name: 1 }).lean(),
      StockItem.aggregate([{ $group: { _id: '$categoryId', count: { $sum: 1 } } }])
    ]);
    const countMap = new Map(counts.map((row) => [String(row._id), row.count]));
    res.json(categories.map((category) => ({ _id: category._id, name: category.name, itemCount: countMap.get(String(category._id)) || 0 })));
  } catch (error) {
    serverError(res, 'listing stock categories', error);
  }
};

const cleanCategoryName = (value) => {
  const name = text(value, 40);
  return name ? { value: name } : { error: 'Enter a category name.' };
};

const createCategory = async (req, res) => {
  try {
    const admin = await requireAdmin(req, res);
    if (!admin) return;
    const checked = cleanCategoryName(req.body && req.body.name);
    if (checked.error) return res.status(400).json({ message: checked.error });
    if (await findByName(StockCategory, checked.value)) return res.status(400).json({ message: 'A category with this name already exists.' });
    const last = await StockCategory.findOne().sort({ sortOrder: -1 }).lean();
    const category = await StockCategory.create({ name: checked.value, sortOrder: (last ? last.sortOrder : 0) + 1 });
    res.status(201).json({ _id: category._id, name: category.name, itemCount: 0 });
  } catch (error) {
    serverError(res, 'creating a stock category', error);
  }
};

const updateCategory = async (req, res) => {
  try {
    const admin = await requireAdmin(req, res);
    if (!admin) return;
    if (!isObjectId(req.params.categoryId)) return res.status(404).json({ message: 'Category not found.' });
    const category = await StockCategory.findById(req.params.categoryId);
    if (!category) return res.status(404).json({ message: 'Category not found.' });
    const checked = cleanCategoryName(req.body && req.body.name);
    if (checked.error) return res.status(400).json({ message: checked.error });
    if (await findByName(StockCategory, checked.value, category._id)) return res.status(400).json({ message: 'A category with this name already exists.' });
    category.name = checked.value;
    await category.save();
    res.json({ _id: category._id, name: category.name });
  } catch (error) {
    serverError(res, 'renaming a stock category', error);
  }
};

const deleteCategory = async (req, res) => {
  try {
    const admin = await requireAdmin(req, res);
    if (!admin) return;
    if (!isObjectId(req.params.categoryId)) return res.status(404).json({ message: 'Category not found.' });
    const inUse = await StockItem.countDocuments({ categoryId: req.params.categoryId });
    if (inUse > 0) {
      return res.status(409).json({ message: `${inUse} stock item${inUse === 1 ? ' uses' : 's use'} this category. Move them to another category first.` });
    }
    const deleted = await StockCategory.findByIdAndDelete(req.params.categoryId);
    if (!deleted) return res.status(404).json({ message: 'Category not found.' });
    res.json({ message: 'Category deleted.' });
  } catch (error) {
    serverError(res, 'deleting a stock category', error);
  }
};

const listItems = async (req, res) => {
  try {
    const admin = await requireAdmin(req, res);
    if (!admin) return;
    await ensureCategories();
    const asOfKey = isDateKey(req.query.asOf) ? req.query.asOf : todayKey();
    const asOf = parseCalendarDate(asOfKey);
    const [items, names, balances, costs, openings, usage] = await Promise.all([
      StockItem.find().collation({ locale: 'en' }).sort({ name: 1 }).lean(),
      categoryNames(),
      inv.balancesAsOf(asOf),
      inv.averageCosts(asOf),
      StockMovement.find({ kind: 'opening' }, 'itemId date quantity unitCost').lean(),
      usageOf()
    ]);
    const openingMap = new Map(openings.map((entry) => [String(entry.itemId), entry]));
    res.json({
      asOf: asOfKey,
      units: STOCK_UNITS,
      items: items.map((item) => {
        const id = String(item._id);
        const balance = balances.get(id) || 0;
        const avgCost = costs.get(id) || 0;
        const opening = openingMap.get(id);
        return {
          ...shapeItem(item, names),
          balance,
          avgCost: round2(avgCost),
          value: round2(Math.max(balance, 0) * avgCost),
          isLow: item.isActive !== false && (item.reorderLevel || 0) > 0 && balance <= item.reorderLevel,
          opening: opening ? { date: calendarDateKey(opening.date), quantity: opening.quantity, unitCost: opening.unitCost || 0 } : null,
          entryCount: usage.movements.get(id) || 0,
          recipeCount: usage.recipes.get(id) || 0
        };
      })
    });
  } catch (error) {
    serverError(res, 'listing stock items', error);
  }
};

const cleanItem = async (body, existing) => {
  const value = {};
  if (body.name !== undefined || !existing) {
    const name = text(body.name, 60);
    if (!name) return { error: 'Enter the item name.' };
    if (await findByName(StockItem, name, existing && existing._id)) return { error: 'A stock item with this name already exists.' };
    value.name = name;
  }
  if (body.unit !== undefined || !existing) {
    if (!STOCK_UNITS.includes(body.unit)) return { error: 'Choose a unit.' };
    value.unit = body.unit;
  }
  if (body.categoryId !== undefined) {
    if (body.categoryId === null || body.categoryId === '') {
      value.categoryId = null;
    } else {
      if (!isObjectId(body.categoryId) || !(await StockCategory.exists({ _id: body.categoryId }))) return { error: 'Choose a category.' };
      value.categoryId = body.categoryId;
    }
  }
  if (body.reorderLevel !== undefined) {
    const level = body.reorderLevel === '' || body.reorderLevel === null ? 0 : Number(body.reorderLevel);
    if (!Number.isFinite(level) || level < 0 || level > MAX_QUANTITY) return { error: 'Enter a low-stock level of 0 or more.' };
    value.reorderLevel = inv.round(level, 3);
  }
  if (body.isActive !== undefined) {
    if (typeof body.isActive !== 'boolean') return { error: 'isActive must be true or false.' };
    value.isActive = body.isActive;
  }
  return { value };
};

const createItem = async (req, res) => {
  try {
    const admin = await requireAdmin(req, res);
    if (!admin) return;
    const cleaned = await cleanItem(req.body || {}, null);
    if (cleaned.error) return res.status(400).json({ message: cleaned.error });
    const item = await StockItem.create(cleaned.value);
    res.status(201).json(shapeItem(item, await categoryNames()));
  } catch (error) {
    serverError(res, 'creating a stock item', error);
  }
};

const updateItem = async (req, res) => {
  try {
    const admin = await requireAdmin(req, res);
    if (!admin) return;
    if (!isObjectId(req.params.itemId)) return res.status(404).json({ message: 'Stock item not found.' });
    const item = await StockItem.findById(req.params.itemId);
    if (!item) return res.status(404).json({ message: 'Stock item not found.' });
    const cleaned = await cleanItem(req.body || {}, item);
    if (cleaned.error) return res.status(400).json({ message: cleaned.error });
    if (cleaned.value.unit && cleaned.value.unit !== item.unit) {
      const [hasEntries, inRecipes] = await Promise.all([
        StockMovement.exists({ itemId: item._id }),
        DishRecipe.exists({ 'lines.itemId': item._id })
      ]);
      if (hasEntries || inRecipes) {
        return res.status(400).json({ message: "This item already has stock entries or recipes, so its unit can't change. Add a new item instead." });
      }
    }
    Object.assign(item, cleaned.value);
    await item.save();
    res.json(shapeItem(item, await categoryNames()));
  } catch (error) {
    serverError(res, 'updating a stock item', error);
  }
};

const deleteItem = async (req, res) => {
  try {
    const admin = await requireAdmin(req, res);
    if (!admin) return;
    if (!isObjectId(req.params.itemId)) return res.status(404).json({ message: 'Stock item not found.' });
    const [hasEntries, inRecipes] = await Promise.all([
      StockMovement.exists({ itemId: req.params.itemId }),
      DishRecipe.exists({ 'lines.itemId': req.params.itemId })
    ]);
    if (hasEntries || inRecipes) {
      return res.status(409).json({ message: 'This item has stock entries or is used in recipes, so it can only be archived.' });
    }
    const deleted = await StockItem.findByIdAndDelete(req.params.itemId);
    if (!deleted) return res.status(404).json({ message: 'Stock item not found.' });
    res.json({ message: 'Stock item deleted.' });
  } catch (error) {
    serverError(res, 'deleting a stock item', error);
  }
};

const saveOpeningBalances = async (req, res) => {
  try {
    const admin = await requireAdmin(req, res);
    if (!admin) return;
    const body = req.body || {};
    const date = checkDate(body.date, 'opening date');
    if (date.error) return res.status(400).json({ message: date.error });
    const entries = Array.isArray(body.entries) ? body.entries : null;
    if (!entries || entries.length === 0 || entries.length > MAX_LIST) return res.status(400).json({ message: 'Add at least one opening balance.' });

    const ids = entries.map((entry) => entry && entry.itemId);
    if (!ids.every(isObjectId) || new Set(ids.map(String)).size !== ids.length) {
      return res.status(400).json({ message: 'The item list changed. Refresh the page and try again.' });
    }
    const items = await StockItem.find({ _id: { $in: ids } }, 'name').lean();
    if (items.length !== ids.length) return res.status(400).json({ message: 'One of the items no longer exists. Refresh the page and try again.' });
    const names = new Map(items.map((item) => [String(item._id), item.name]));

    const plan = [];
    for (const entry of entries) {
      const quantity = toNumber(entry.quantity);
      if (Number.isNaN(quantity)) {
        plan.push({ itemId: entry.itemId, remove: true });
        continue;
      }
      const unitCost = entry.unitCost === '' || entry.unitCost === null || entry.unitCost === undefined ? 0 : Number(entry.unitCost);
      if (!Number.isFinite(quantity) || quantity < 0 || quantity > MAX_QUANTITY) {
        return res.status(400).json({ message: `Enter an opening quantity of 0 or more for ${names.get(String(entry.itemId))}.` });
      }
      if (!Number.isFinite(unitCost) || unitCost < 0 || unitCost > MAX_AMOUNT) {
        return res.status(400).json({ message: `Enter a cost of 0 or more for ${names.get(String(entry.itemId))}.` });
      }
      plan.push({ itemId: entry.itemId, quantity: inv.round(quantity, 3), unitCost: round2(unitCost) });
    }

    const openingDate = parseCalendarDate(date.value);
    let saved = 0;
    let removed = 0;
    for (const step of plan) {
      if (step.remove) {
        const result = await StockMovement.deleteMany({ itemId: step.itemId, kind: 'opening' });
        removed += result.deletedCount || 0;
        continue;
      }
      await StockMovement.findOneAndUpdate(
        { itemId: step.itemId, kind: 'opening' },
        {
          $set: {
            date: openingDate,
            quantity: step.quantity,
            unitCost: step.unitCost,
            amount: round2(step.quantity * step.unitCost),
            note: 'Opening balance',
            createdBy: admin._id,
            createdByName: adminName(admin)
          }
        },
        { upsert: true, setDefaultsOnInsert: true }
      );
      saved += 1;
    }
    res.json({ saved, removed });
  } catch (error) {
    serverError(res, 'saving opening balances', error);
  }
};

const ensureRawMaterialCategory = async () => {
  try {
    await ExpenseCategory.updateOne(
      { name: RAW_MATERIAL_CATEGORY },
      { $setOnInsert: { color: '#2C7A4B', subcategories: [] } },
      { upsert: true }
    );
  } catch (error) {
    if (error.code !== 11000) throw error;
  }
};

const expenseFields = (purchase, item) => ({
  date: purchase.date,
  category: RAW_MATERIAL_CATEGORY,
  subcategory: '',
  amount: purchase.amount,
  description: `Stock purchase: ${formatQty(purchase.quantity)} ${item.unit} ${item.name}${purchase.supplier ? ` from ${purchase.supplier}` : ''}`.slice(0, 500),
  paymentMethod: purchase.paymentMethod
});

const findItem = async (itemId) => (isObjectId(itemId) ? StockItem.findById(itemId).lean() : null);

const cleanEntry = async (body, kind) => {
  const date = checkDate(body.date);
  if (date.error) return { error: date.error };
  const item = await findItem(body.itemId);
  if (!item) return { error: 'Choose an item.' };
  const quantity = toNumber(body.quantity);
  if (!Number.isFinite(quantity) || quantity <= 0 || quantity > MAX_QUANTITY) return { error: 'Enter a quantity above 0.' };
  const value = { date: parseCalendarDate(date.value), itemId: item._id, quantity: inv.round(quantity, 3), note: text(body.note, 300) };

  if (kind === 'wastage') {
    if (!value.note) return { error: 'Add a reason, for example "Spoiled" or "Dropped".' };
    return { value, item };
  }

  const amount = body.amount === '' || body.amount === null || body.amount === undefined ? 0 : Number(body.amount);
  if (!Number.isFinite(amount) || amount < 0 || amount > MAX_AMOUNT) return { error: 'Enter the total price paid, or 0.' };
  value.amount = round2(amount);
  value.unitCost = round2(amount / quantity);
  value.supplier = text(body.supplier, 80);
  const addToExpenses = body.addToExpenses !== false;
  if (addToExpenses && value.amount > 0) {
    if (!Expense.PAYMENT_METHODS.includes(body.paymentMethod)) return { error: 'Choose how it was paid.' };
    value.paymentMethod = body.paymentMethod;
  } else {
    value.paymentMethod = Expense.PAYMENT_METHODS.includes(body.paymentMethod) ? body.paymentMethod : '';
  }
  return { value, item, addToExpenses: addToExpenses && value.amount > 0 };
};

const shapeMovement = (movement, item) => ({
  _id: movement._id,
  date: calendarDateKey(movement.date),
  kind: movement.kind,
  itemId: movement.itemId,
  itemName: item ? item.name : 'Deleted item',
  unit: item ? item.unit : '',
  quantity: movement.quantity,
  unitCost: movement.unitCost || 0,
  amount: movement.amount || 0,
  supplier: movement.supplier || '',
  note: movement.note || '',
  paymentMethod: movement.paymentMethod || '',
  inExpenses: Boolean(movement.expenseId),
  slot: movement.slot || '',
  breakdown: movement.breakdown || [],
  countedQuantity: movement.countedQuantity,
  systemQuantity: movement.systemQuantity,
  createdByName: movement.createdByName || '',
  createdAt: movement.createdAt
});

const createPurchase = async (req, res) => {
  try {
    const admin = await requireAdmin(req, res);
    if (!admin) return;
    const cleaned = await cleanEntry(req.body || {}, 'purchase');
    if (cleaned.error) return res.status(400).json({ message: cleaned.error });
    let expense = null;
    if (cleaned.addToExpenses) {
      await ensureRawMaterialCategory();
      expense = await Expense.create(expenseFields(cleaned.value, cleaned.item));
    }
    try {
      const movement = await StockMovement.create({
        ...cleaned.value,
        kind: 'purchase',
        expenseId: expense ? expense._id : null,
        createdBy: admin._id,
        createdByName: adminName(admin)
      });
      res.status(201).json(shapeMovement(movement, cleaned.item));
    } catch (error) {
      if (expense) await Expense.deleteOne({ _id: expense._id });
      throw error;
    }
  } catch (error) {
    serverError(res, 'recording a purchase', error);
  }
};

const updatePurchase = async (req, res) => {
  try {
    const admin = await requireAdmin(req, res);
    if (!admin) return;
    if (!isObjectId(req.params.movementId)) return res.status(404).json({ message: 'Purchase not found.' });
    const movement = await StockMovement.findOne({ _id: req.params.movementId, kind: 'purchase' });
    if (!movement) return res.status(404).json({ message: 'Purchase not found.' });
    const cleaned = await cleanEntry(req.body || {}, 'purchase');
    if (cleaned.error) return res.status(400).json({ message: cleaned.error });

    const linked = movement.expenseId ? await Expense.findById(movement.expenseId) : null;
    if (cleaned.addToExpenses) {
      if (linked) {
        Object.assign(linked, expenseFields(cleaned.value, cleaned.item));
        await linked.save();
      } else {
        await ensureRawMaterialCategory();
        const expense = await Expense.create(expenseFields(cleaned.value, cleaned.item));
        movement.expenseId = expense._id;
      }
    } else if (movement.expenseId) {
      await Expense.deleteOne({ _id: movement.expenseId });
      movement.expenseId = null;
    }
    Object.assign(movement, cleaned.value);
    await movement.save();
    res.json(shapeMovement(movement, cleaned.item));
  } catch (error) {
    serverError(res, 'updating a purchase', error);
  }
};

const createWastage = async (req, res) => {
  try {
    const admin = await requireAdmin(req, res);
    if (!admin) return;
    const cleaned = await cleanEntry(req.body || {}, 'wastage');
    if (cleaned.error) return res.status(400).json({ message: cleaned.error });
    const movement = await StockMovement.create({
      ...cleaned.value,
      quantity: -cleaned.value.quantity,
      kind: 'wastage',
      createdBy: admin._id,
      createdByName: adminName(admin)
    });
    res.status(201).json(shapeMovement(movement, cleaned.item));
  } catch (error) {
    serverError(res, 'recording wastage', error);
  }
};

const updateWastage = async (req, res) => {
  try {
    const admin = await requireAdmin(req, res);
    if (!admin) return;
    if (!isObjectId(req.params.movementId)) return res.status(404).json({ message: 'Wastage entry not found.' });
    const movement = await StockMovement.findOne({ _id: req.params.movementId, kind: 'wastage' });
    if (!movement) return res.status(404).json({ message: 'Wastage entry not found.' });
    const cleaned = await cleanEntry(req.body || {}, 'wastage');
    if (cleaned.error) return res.status(400).json({ message: cleaned.error });
    Object.assign(movement, { ...cleaned.value, quantity: -cleaned.value.quantity });
    await movement.save();
    res.json(shapeMovement(movement, cleaned.item));
  } catch (error) {
    serverError(res, 'updating wastage', error);
  }
};

const deleteMovement = async (req, res) => {
  try {
    const admin = await requireAdmin(req, res);
    if (!admin) return;
    if (!isObjectId(req.params.movementId)) return res.status(404).json({ message: 'Entry not found.' });
    const movement = await StockMovement.findById(req.params.movementId).lean();
    if (!movement) return res.status(404).json({ message: 'Entry not found.' });
    if (!MANUAL_KINDS.includes(movement.kind)) {
      return res.status(400).json({ message: 'Meal usage is worked out automatically. Fix the recipe or menu, then recalculate that day.' });
    }
    if (movement.expenseId) await Expense.deleteOne({ _id: movement.expenseId });
    await StockMovement.deleteOne({ _id: movement._id });
    res.json({ message: 'Entry deleted.', removedExpense: Boolean(movement.expenseId) });
  } catch (error) {
    serverError(res, 'deleting a stock entry', error);
  }
};

const listMovements = async (req, res) => {
  try {
    const admin = await requireAdmin(req, res);
    if (!admin) return;
    const { start, end } = rangeFromQuery(req.query);
    const filter = { date: { $gte: parseCalendarDate(start), $lte: parseCalendarDate(end) } };
    if (MOVEMENT_KINDS.includes(req.query.kind)) filter.kind = req.query.kind;
    if (isObjectId(req.query.itemId)) filter.itemId = req.query.itemId;
    const movements = await StockMovement.find(filter).sort({ date: -1, createdAt: -1 }).limit(MAX_LIST).lean();
    const items = await StockItem.find({ _id: { $in: [...new Set(movements.map((m) => String(m.itemId)))] } }, 'name unit').lean();
    const itemMap = new Map(items.map((item) => [String(item._id), item]));
    res.json({
      start,
      end,
      truncated: movements.length === MAX_LIST,
      movements: movements.map((movement) => shapeMovement(movement, itemMap.get(String(movement.itemId))))
    });
  } catch (error) {
    serverError(res, 'listing stock entries', error);
  }
};

const saveStockCount = async (req, res) => {
  try {
    const admin = await requireAdmin(req, res);
    if (!admin) return;
    const body = req.body || {};
    const date = checkDate(body.date, 'count date');
    if (date.error) return res.status(400).json({ message: date.error });
    const counts = (Array.isArray(body.counts) ? body.counts : []).filter((entry) => entry && !Number.isNaN(toNumber(entry.counted)));
    if (counts.length === 0 || counts.length > MAX_LIST) return res.status(400).json({ message: 'Enter the counted quantity for at least one item.' });
    const ids = counts.map((entry) => entry.itemId);
    if (!ids.every(isObjectId) || new Set(ids.map(String)).size !== ids.length) {
      return res.status(400).json({ message: 'The item list changed. Refresh the page and try again.' });
    }
    const items = await StockItem.find({ _id: { $in: ids } }, 'name unit').lean();
    if (items.length !== ids.length) return res.status(400).json({ message: 'One of the items no longer exists. Refresh the page and try again.' });
    const itemMap = new Map(items.map((item) => [String(item._id), item]));
    for (const entry of counts) {
      const counted = Number(entry.counted);
      if (!Number.isFinite(counted) || counted < 0 || counted > MAX_QUANTITY) {
        return res.status(400).json({ message: `Enter a counted quantity of 0 or more for ${itemMap.get(String(entry.itemId)).name}.` });
      }
    }

    const countDate = parseCalendarDate(date.value);
    const balances = await inv.balancesAsOf(countDate, ids);
    const note = text(body.note, 200) || 'Stock count';
    const results = counts.map((entry) => {
      const system = balances.get(String(entry.itemId)) || 0;
      const counted = inv.round(Number(entry.counted), 3);
      return { itemId: entry.itemId, system, counted, difference: inv.round(counted - system, 3) };
    });
    const adjustments = results.filter((result) => Math.abs(result.difference) >= 0.001);
    if (adjustments.length > 0) {
      await StockMovement.insertMany(
        adjustments.map((result) => ({
          itemId: result.itemId,
          date: countDate,
          kind: 'adjustment',
          quantity: result.difference,
          countedQuantity: result.counted,
          systemQuantity: result.system,
          note,
          createdBy: admin._id,
          createdByName: adminName(admin)
        }))
      );
    }
    res.status(201).json({ checked: results.length, adjusted: adjustments.length, results });
  } catch (error) {
    serverError(res, 'saving a stock count', error);
  }
};

const itemHistory = async (req, res) => {
  try {
    const admin = await requireAdmin(req, res);
    if (!admin) return;
    if (!isObjectId(req.params.itemId)) return res.status(404).json({ message: 'Stock item not found.' });
    const item = await StockItem.findById(req.params.itemId).lean();
    if (!item) return res.status(404).json({ message: 'Stock item not found.' });
    const { start, end } = rangeFromQuery(req.query);
    const startDate = parseCalendarDate(start);
    const endDate = parseCalendarDate(end);
    const [before, movements, names] = await Promise.all([
      StockMovement.aggregate([
        { $match: { itemId: item._id, date: { $lt: startDate } } },
        { $group: { _id: null, quantity: { $sum: '$quantity' } } }
      ]),
      StockMovement.find({ itemId: item._id, date: { $gte: startDate, $lte: endDate } }).sort({ date: 1, createdAt: 1 }).limit(MAX_LIST).lean(),
      categoryNames()
    ]);
    const openingBalance = inv.round(before[0] ? before[0].quantity : 0);
    let running = openingBalance;
    const rows = movements.map((movement) => {
      running = inv.round(running + movement.quantity);
      return { ...shapeMovement(movement, item), balance: running };
    });
    res.json({ item: shapeItem(item, names), start, end, openingBalance, closingBalance: running, movements: rows });
  } catch (error) {
    serverError(res, 'loading item history', error);
  }
};

const stockSummary = async (req, res) => {
  try {
    const admin = await requireAdmin(req, res);
    if (!admin) return;
    const { start, end } = rangeFromQuery(req.query);
    const startDate = parseCalendarDate(start);
    const endDate = parseCalendarDate(end);
    const [items, names, rows, costs, spend, runs] = await Promise.all([
      StockItem.find().collation({ locale: 'en' }).sort({ name: 1 }).lean(),
      categoryNames(),
      inv.summaryRows(startDate, endDate),
      inv.averageCosts(endDate),
      StockMovement.aggregate([
        { $match: { kind: 'purchase', date: { $gte: startDate, $lte: endDate } } },
        { $group: { _id: null, amount: { $sum: '$amount' } } }
      ]),
      StockUsageRun.find({ date: { $gte: startDate, $lte: endDate } }, 'missing mealsServed').lean()
    ]);
    const empty = { opening: 0, purchased: 0, used: 0, wasted: 0, adjusted: 0, closing: 0 };
    const lines = items
      .filter((item) => item.isActive !== false || rows.has(String(item._id)))
      .map((item) => {
        const id = String(item._id);
        const row = rows.get(id) || empty;
        const avgCost = costs.get(id) || 0;
        return {
          ...shapeItem(item, names),
          ...row,
          avgCost: round2(avgCost),
          value: round2(Math.max(row.closing, 0) * avgCost),
          isLow: item.isActive !== false && (item.reorderLevel || 0) > 0 && row.closing <= item.reorderLevel
        };
      });
    res.json({
      start,
      end,
      lines,
      totals: {
        stockValue: round2(lines.reduce((sum, line) => sum + line.value, 0)),
        purchaseSpend: round2(spend[0] ? spend[0].amount : 0),
        lowStock: lines.filter((line) => line.isLow).length,
        belowZero: lines.filter((line) => line.closing < 0).length,
        mealsServed: runs.reduce((sum, run) => sum + (run.mealsServed || 0), 0),
        usageWarnings: runs.filter((run) => (run.missing || []).length > 0).length
      }
    });
  } catch (error) {
    serverError(res, 'loading the stock summary', error);
  }
};

const carbTypeList = async () => (await loadAllCarbTypes()).map(shapeCarbType).map(({ slug, name, shortCode, color, isActive }) => ({ slug, name, shortCode, color, isActive }));

const listRecipes = async (req, res) => {
  try {
    const admin = await requireAdmin(req, res);
    if (!admin) return;
    const recipes = await DishRecipe.find({}, 'libraryItemId lines').lean();
    res.json(
      recipes.map((recipe) => ({
        libraryItemId: recipe.libraryItemId,
        lineCount: recipe.lines.length,
        carbTypeSlugs: [...new Set(recipe.lines.flatMap((line) => line.quantities.map((entry) => entry.carbTypeSlug)))]
      }))
    );
  } catch (error) {
    serverError(res, 'listing recipes', error);
  }
};

const getRecipe = async (req, res) => {
  try {
    const admin = await requireAdmin(req, res);
    if (!admin) return;
    if (!isObjectId(req.params.libraryItemId)) return res.status(404).json({ message: 'Dish not found.' });
    const dish = await MealLibraryItem.findById(req.params.libraryItemId, 'name dietType category').lean();
    if (!dish) return res.status(404).json({ message: 'Dish not found.' });
    const [recipe, carbTypes, items, names] = await Promise.all([
      DishRecipe.findOne({ libraryItemId: dish._id }).lean(),
      carbTypeList(),
      StockItem.find().collation({ locale: 'en' }).sort({ name: 1 }).lean(),
      categoryNames()
    ]);
    res.json({
      dish: { _id: dish._id, name: dish.name, dietType: dish.dietType, category: dish.category },
      carbTypes,
      stockItems: items.map((item) => shapeItem(item, names)),
      lines: recipe
        ? recipe.lines.map((line) => ({
            itemId: line.itemId,
            quantities: Object.fromEntries(line.quantities.map((entry) => [entry.carbTypeSlug, entry.quantity]))
          }))
        : [],
      updatedAt: recipe ? recipe.updatedAt : null
    });
  } catch (error) {
    serverError(res, 'loading a recipe', error);
  }
};

const cleanRecipeLines = (lines, carbSlugs, itemMap) => {
  if (!Array.isArray(lines)) return { error: 'Recipe lines must be a list.' };
  if (lines.length > 60) return { error: 'A recipe can have up to 60 ingredients.' };
  const seen = new Set();
  const value = [];
  for (const line of lines) {
    const id = String((line && line.itemId) || '');
    const item = isObjectId(id) ? itemMap.get(id) : null;
    if (!item) return { error: 'One of the ingredients no longer exists. Refresh and try again.' };
    if (seen.has(id)) return { error: `${item.name} is listed twice. Keep one row per ingredient.` };
    seen.add(id);
    const source = line.quantities && typeof line.quantities === 'object' ? line.quantities : {};
    const quantities = [];
    for (const [slug, raw] of Object.entries(source)) {
      if (!carbSlugs.has(slug) || raw === '' || raw === null || raw === undefined) continue;
      const quantity = Number(raw);
      if (!Number.isFinite(quantity) || quantity < 0 || quantity > MAX_RECIPE_QUANTITY) {
        return { error: `Enter a quantity between 0 and ${MAX_RECIPE_QUANTITY} for ${item.name}.` };
      }
      if (quantity > 0) quantities.push({ carbTypeSlug: slug, quantity: inv.round(quantity, 3) });
    }
    if (quantities.length > 0) value.push({ itemId: item._id, quantities });
  }
  return { value };
};

const saveRecipe = async (req, res) => {
  try {
    const admin = await requireAdmin(req, res);
    if (!admin) return;
    if (!isObjectId(req.params.libraryItemId)) return res.status(404).json({ message: 'Dish not found.' });
    const dish = await MealLibraryItem.findById(req.params.libraryItemId, '_id').lean();
    if (!dish) return res.status(404).json({ message: 'Dish not found.' });
    const [carbTypes, items] = await Promise.all([carbTypeList(), StockItem.find({}, 'name').lean()]);
    const cleaned = cleanRecipeLines(
      (req.body || {}).lines,
      new Set(carbTypes.map((carbType) => carbType.slug)),
      new Map(items.map((item) => [String(item._id), item]))
    );
    if (cleaned.error) return res.status(400).json({ message: cleaned.error });
    if (cleaned.value.length === 0) {
      await DishRecipe.deleteOne({ libraryItemId: dish._id });
      return res.json({ message: 'Recipe cleared.', lineCount: 0 });
    }
    await DishRecipe.findOneAndUpdate(
      { libraryItemId: dish._id },
      { $set: { lines: cleaned.value, updatedBy: admin._id } },
      { upsert: true, setDefaultsOnInsert: true }
    );
    res.json({ message: 'Recipe saved.', lineCount: cleaned.value.length });
  } catch (error) {
    serverError(res, 'saving a recipe', error);
  }
};

const shapeRun = (run) => ({
  _id: run._id,
  date: calendarDateKey(run.date),
  slot: run.slot,
  mealsServed: run.mealsServed || 0,
  hasMenu: Boolean(run.hasMenu),
  itemsUsed: run.itemsUsed || 0,
  portions: run.portions || [],
  missing: run.missing || [],
  runBy: run.runBy || 'auto',
  runAt: run.runAt
});

const listUsageRuns = async (req, res) => {
  try {
    const admin = await requireAdmin(req, res);
    if (!admin) return;
    const { start, end } = rangeFromQuery(req.query);
    const [runs, carbTypes] = await Promise.all([
      StockUsageRun.find({ date: { $gte: parseCalendarDate(start), $lte: parseCalendarDate(end) } }).sort({ date: -1, slot: -1 }).lean(),
      carbTypeList()
    ]);
    res.json({ start, end, carbTypes, runs: runs.map(shapeRun) });
  } catch (error) {
    serverError(res, 'listing meal usage', error);
  }
};

const recalculateUsage = async (req, res) => {
  try {
    const admin = await requireAdmin(req, res);
    if (!admin) return;
    const body = req.body || {};
    const date = checkDate(body.date);
    if (date.error) return res.status(400).json({ message: date.error });
    const slots = body.slot === 'both' ? ['lunch', 'dinner'] : ['lunch', 'dinner'].includes(body.slot) ? [body.slot] : null;
    if (!slots) return res.status(400).json({ message: 'Choose lunch, dinner or both.' });
    const runs = [];
    for (const slot of slots) {
      runs.push(shapeRun((await inv.recordStockUsage(date.value, slot, { runBy: adminName(admin) })).toObject()));
    }
    res.json({ runs });
  } catch (error) {
    serverError(res, 'recalculating meal usage', error);
  }
};

module.exports = {
  listCategories,
  createCategory,
  updateCategory,
  deleteCategory,
  listItems,
  createItem,
  updateItem,
  deleteItem,
  saveOpeningBalances,
  createPurchase,
  updatePurchase,
  createWastage,
  updateWastage,
  deleteMovement,
  listMovements,
  saveStockCount,
  itemHistory,
  stockSummary,
  listRecipes,
  getRecipe,
  saveRecipe,
  listUsageRuns,
  recalculateUsage
};
