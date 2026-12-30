const jwt = require('jsonwebtoken');
const User = require('../models/userModel');
const Meal = require('../models/mealModel');
const MealLibraryItem = require('../models/mealLibraryItemModel');
const MealCategory = require('../models/mealCategoryModel');
const { TAG_FIELDS, cleanTagList } = require('../utils/mealTags');
const { requireAdmin } = require('../utils/requireAdmin');
const CustomiseMeal = require('../models/customiseMealModel');
const Activity = require('../models/activityModel');
const { sendWhatsAppMessage } = require('../utils/sendWhatsApp');
const { isExcludedUser } = require('../utils/excludedAccounts');
const {
  currentISTMinutesSinceMidnight,
  todayCalendarDateUTC,
  parseCalendarDate,
  calendarDateRangeUTC,
  calendarDateKey,
  diffInCalendarDays
} = require('../utils/dateUtils');
require('dotenv').config();

const NUTRITION_KEYS = ['kcal', 'protein', 'carbs', 'fat'];

const cleanNutrition = (nutrition) => {
  if (!nutrition || typeof nutrition !== 'object') return null;
  const cleaned = {};
  NUTRITION_KEYS.forEach((key) => {
    const value = Number(nutrition[key]);
    if (Number.isFinite(value) && value > 0 && value < 10000) cleaned[key] = Math.round(value * 10) / 10;
  });
  return Object.keys(cleaned).length > 0 ? cleaned : null;
};

const MAX_TAGS = 10;
const MAX_TAG_LENGTH = 30;

const cleanTags = (tags) => {
  if (!Array.isArray(tags)) return [];
  const seen = new Set();
  return tags
    .map((tag) => (typeof tag === 'string' ? tag.trim().replace(/\s+/g, ' ').slice(0, MAX_TAG_LENGTH) : ''))
    .filter((tag) => {
      const key = tag.toLowerCase();
      if (!tag || seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .slice(0, MAX_TAGS);
};

const MAX_CATEGORY_LENGTH = 40;

const cleanCategory = (value) =>
  typeof value === 'string' ? value.trim().replace(/\s+/g, ' ').slice(0, MAX_CATEGORY_LENGTH) : '';

const withCleanDetails = (items) =>
  items.map((item) => {
    const plain = item && typeof item.toObject === 'function' ? item.toObject() : { ...item };
    const nutrition = cleanNutrition(plain.nutrition);
    if (nutrition) plain.nutrition = nutrition;
    else delete plain.nutrition;
    plain.tags = cleanTags(plain.tags);
    TAG_FIELDS.forEach((field) => {
      plain[field] = cleanTagList(plain[field]);
    });
    const category = cleanCategory(plain.category);
    if (category) plain.category = category;
    else delete plain.category;
    return plain;
  });

const LUNCH_CUTOFF_MINUTES = 10.5 * 60; // 10:30 AM
const DINNER_CUTOFF_MINUTES = 16 * 60; // 4:00 PM

// Add meal Api
const createMeal = async (req, res) => {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return res.status(401).json({ message: 'No token provided or token is malformed' });
    }

    const token = authHeader.split(' ')[1];
    let decoded;
    try {
      decoded = jwt.verify(token, 'asdfghjkL007');
    } catch (error) {
      return res.status(401).json({ message: 'Invalid Token' });
    }

    const { userId, date, mealType, items } = req.body;
    const user = await User.findById(decoded.sub);
    if (!user || user.role !== 'admin') {
      return res.status(403).json({ message: 'Only admin can create meals' });
    }

    if (!userId || !date || !mealType || !items || items.length === 0) {
      return res.status(400).json({ message: 'Missing required fields' });
    }

    const { start: dayStart, end: dayEnd } = calendarDateRangeUTC(date);
    let existingMeal = await Meal.findOne({
      userId,
      date: { $gte: dayStart, $lte: dayEnd },
      mealType: mealType,
    });

    const cleanItems = withCleanDetails(items);

    if (existingMeal) {
      existingMeal.mealType = mealType;
      existingMeal.items = cleanItems;
      const updatedMeal = await existingMeal.save();
      res.status(200).json(updatedMeal);
    } else {
      const newMeal = new Meal({
        userId,
        date,
        mealType,
        items: cleanItems
      });
      const savedMeal = await newMeal.save();
      res.status(201).json(savedMeal);
    }
  } catch (error) {
    console.error('Error creating/updating meal:', error);
    res.status(500).json({ message: 'Internal Server Error', error: error.message });
  }
};
const fillFromLibrary = async (meals) => {
  const missing = new Set();
  meals.forEach((meal) =>
    (meal.items || []).forEach((item) => {
      const incomplete =
        !item.imageUrl ||
        !cleanNutrition(item.nutrition) ||
        cleanTags(item.tags).length === 0 ||
        !cleanCategory(item.category) ||
        TAG_FIELDS.some((field) => cleanTagList(item[field]).length === 0);
      if (item.name && incomplete) {
        missing.add(item.name.trim());
      }
    })
  );
  if (missing.size === 0) return meals;

  const library = await MealLibraryItem.find({ name: { $in: [...missing] } }, { name: 1, imageUrl: 1, nutrition: 1, tags: 1, category: 1, cuisines: 1, cookingStyles: 1, dishTypes: 1 })
    .collation({ locale: 'en', strength: 2 })
    .lean();
  const libraryByName = new Map(library.map((entry) => [entry.name.trim().toLowerCase(), entry]));

  meals.forEach((meal) =>
    (meal.items || []).forEach((item) => {
      if (!item.name) return;
      const entry = libraryByName.get(item.name.trim().toLowerCase());
      if (!entry) return;
      if (!item.imageUrl && entry.imageUrl) item.imageUrl = entry.imageUrl;
      if (!cleanNutrition(item.nutrition)) {
        const nutrition = cleanNutrition(entry.nutrition);
        if (nutrition) item.nutrition = nutrition;
      }
      if (cleanTags(item.tags).length === 0) {
        const tags = cleanTags(entry.tags);
        if (tags.length > 0) item.tags = tags;
      }
      if (!cleanCategory(item.category)) {
        const category = cleanCategory(entry.category);
        if (category) item.category = category;
      }
      TAG_FIELDS.forEach((field) => {
        if (cleanTagList(item[field]).length > 0) return;
        const values = cleanTagList(entry[field]);
        if (values.length > 0) item[field] = values;
      });
    })
  );
  return meals;
};

const attachCategoryColors = async (meals) => {
  const names = new Set();
  meals.forEach((meal) => (meal.items || []).forEach((item) => item.category && names.add(item.category)));
  if (names.size === 0) return meals;

  const categories = await MealCategory.find({ name: { $in: [...names] } }, { name: 1, color: 1 })
    .collation({ locale: 'en', strength: 2 })
    .lean();
  const colorByName = new Map(categories.map((category) => [category.name.trim().toLowerCase(), category.color]));

  meals.forEach((meal) =>
    (meal.items || []).forEach((item) => {
      const color = item.category ? colorByName.get(item.category.trim().toLowerCase()) : null;
      if (color && /^#[0-9a-f]{6}$/i.test(color)) item.categoryColor = color;
    })
  );
  return meals;
};

const attachMenuDetails = async (meals) => attachCategoryColors(await fillFromLibrary(meals));

const getMeal = async (req, res) => {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return res.status(401).json({ message: 'No token provided or token is malformed' });
    }

    const token = authHeader.split(' ')[1];
    let decoded;
    try {
      decoded = jwt.verify(token, process.env.JWT_SECRET);
    } catch (error) {
      return res.status(401).json({ message: 'Invalid Token' });
    }

    if (decoded) {
      const { date, mealType } = req.query;

      if (!date) {
        return res.status(400).json({ message: 'Date parameter is required' });
      }

      const { start: dayStart, end: dayEnd } = calendarDateRangeUTC(date);
      const meals = await Meal.find({
        date: { $gte: dayStart, $lte: dayEnd },
        mealType: mealType,
      }).lean();

      res.json(await attachMenuDetails(meals));
    }
  } catch (error) {
    console.error('Error fetching meals:', error);
    res.status(500).json({ message: 'Internal Server Error', error: error.message });
  }
};

// Customise request meal api
const customizeMealRequest = async (req, res) => {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return res.status(401).json({ message: 'No token provided or token is malformed' });
    }

    const token = authHeader.split(' ')[1];
    let decoded;
    try {
      decoded = jwt.verify(token, process.env.JWT_SECRET);
    } catch (error) {
      return res.status(401).json({ message: 'Invalid Token' });
    }

    if (decoded) {
      const { userId, date, mealType, items } = req.body;

      if (!mealType || !['lunch', 'dinner'].includes(mealType)) {
        return res.status(400).json({ message: 'mealType is required and must be either "lunch" or "dinner"' });
      }

      const requestedDate0Hour = parseCalendarDate(date);
      if (!date || Number.isNaN(requestedDate0Hour.getTime())) {
        return res.status(400).json({ message: 'A valid date is required' });
      }

      const requestedItems = (Array.isArray(items) ? items : Object.values(items || {})).filter((item) => item && item.name);
      if (requestedItems.length === 0) {
        return res.status(400).json({ message: 'Select at least one meal item to customise' });
      }

      const todayIST = todayCalendarDateUTC();
      const currentTimeInMinutes = currentISTMinutesSinceMidnight();

      if (requestedDate0Hour < todayIST) {
        return res.status(400).json({ message: 'Cannot submit a customisation request for a past date' });
      }

      if (requestedDate0Hour.getTime() === todayIST.getTime()) {
        if (mealType === 'lunch' && currentTimeInMinutes > LUNCH_CUTOFF_MINUTES) {
          return res.status(400).json({ message: 'Lunch customisation for today must be requested before 10:30 AM' });
        }
        if (mealType === 'dinner' && currentTimeInMinutes > DINNER_CUTOFF_MINUTES) {
          return res.status(400).json({ message: 'Dinner customisation for today must be requested before 4:00 PM' });
        }
      }

      const itemsArray = requestedItems.map((item) => ({
        name: item.name,
        weight: typeof item.weight === 'string' ? item.weight.trim() : '',
        exclude: Boolean(item.exclude)
      }));
      const customisationRequest = new CustomiseMeal({
        userId,
        date,
        mealType,
        items: itemsArray
      });
      const activityData = new Activity({
        userId,
        date: new Date(),
        description: 'Requested for meal cstomisation for date ' + date,
        category: 'customisation'
      });
      const savedCustomisationMealRequest = await customisationRequest.save();
      await activityData.save();

      (async () => {
        try {
          const user = await User.findById(userId);
          if (isExcludedUser(user)) return;
          sendWhatsAppMessage({
            campaignEnvVar: 'AISENSY_CUSTOMISATION_CAMPAIGN',
            mobileNumber: user.mobile,
            customerName: user.firstName,
            templateParams: [user.firstName, mealType, date]
          });
        } catch (notifyError) {
          console.error('Customisation WhatsApp send failed:', notifyError.message);
        }
      })();

      res.status(201).json(savedCustomisationMealRequest);
    }
  } catch (e) {
    console.error('Error creating meal customisation request:', e);
    res.status(500).json({ message: 'Error creating meal customisation request', error: e.message });
  }
};

const getCustomisedMealRequests = async (req, res) => {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return res.status(401).json({ message: 'No token provided or token is malformed' });
    }
    const token = authHeader.split(' ')[1];
    let decoded;
    try {
      decoded = jwt.verify(token, process.env.JWT_SECRET);
    } catch (error) {
      return res.status(401).json({ message: 'Invalid Token' });
    }

    if (decoded) {
      const { date } = req.query;
      if (!date) {
        return res.status(400).json({ message: 'Date parameter is required' });
      }
      const { start: dayStart, end: dayEnd } = calendarDateRangeUTC(date);

      // Fetch meals within the given date range
      const meals = await CustomiseMeal.find({
        date: { $gte: dayStart, $lte: dayEnd }
      });

      // Extract user IDs from the meals
      const userIds = meals.map(meal => meal.userId);

      // Fetch user details based on the extracted user IDs
      const users = await User.find({ _id: { $in: userIds }});
      const userById = new Map(users.map(u => [u._id.toString(), u]));

      // Admin accounts and the known test customer account shouldn't show up
      // in a report meant to reflect real customer requests.
      const mealsWithUserDetails = meals
        .filter(meal => {
          const user = userById.get(meal.userId.toString());
          return !user || !isExcludedUser(user);
        })
        .map(meal => ({
          ...meal.toObject(),
          user: userById.get(meal.userId.toString())
        }));

      res.json(mealsWithUserDetails);
    }
  } catch (e) {
    console.error('Error fetching meals:', e);
    res.status(500).json({ message: 'Internal Server Error', error: e.message });
  }
};

//  Remove Meal Api
const isObjectId = (value) => /^[a-f0-9]{24}$/i.test(String(value || ''));
const isDateKey = (value) => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(parseCalendarDate(value).getTime());
const MENU_SLOTS = ['lunch', 'dinner'];
const MAX_MENU_RANGE_DAYS = 62;

const removeMealItem = async (req, res) => {
  try {
    const admin = await requireAdmin(req, res);
    if (!admin) return;
    const { mealId, itemId } = req.params;
    if (!isObjectId(mealId) || !isObjectId(itemId)) {
      return res.status(404).json({ message: 'Meal not found' });
    }
    const meal = await Meal.findById(mealId);

    if (!meal) {
      return res.status(404).json({ message: 'Meal not found' });
    }

    meal.items = meal.items.filter(item => item._id.toString() !== itemId);

    if (meal.items.length === 0) {
      await Meal.findByIdAndDelete(mealId);
    } else {
      await meal.save();
    }

    res.json({ message: 'Item removed successfully' });
  } catch (error) {
    console.error('Error removing meal item:', error);
    res.status(500).json({ message: 'Internal Server Error', error: error.message });
  }
};

// upload Image api
const updateOrCreateMealWithImages = async (req, res) => {
  const admin = await requireAdmin(req, res);
  if (!admin) return;
  const { date, imageUrls, userId } = req.body;

  if (!date || !imageUrls || !userId || imageUrls.length === 0) {
    return res.status(400).json({ message: 'Missing required fields: date, imageUrls, and userId are required.' });
  }
  try {
    const { start: dayStart, end: dayEnd } = calendarDateRangeUTC(date);

    const update = {
      $setOnInsert: { userId, date, mealType: 'Default', items: [] },
      $addToSet: { imageUrls: { $each: imageUrls } } // Adds unique URLs
    };
    const options = { upsert: true, new: true };
    const meal = await Meal.findOneAndUpdate({ userId, date: { $gte: dayStart, $lte: dayEnd } }, update, options);

    res.json({ message: 'Meal images updated successfully', meal });
  } catch (error) {
    console.error('Error updating or creating meal image URLs:', error);
    res.status(500).json({ message: 'Internal Server Error', error: error.message });
  }
};

// get menu image api
const fetchMenuImages = async (req, res) => {
  try {
    const { date } = req.query;
    if (!date) {
      return res.status(400).json({ message: 'Date parameter is required' });
    }

    const { start: dayStart, end: dayEnd } = calendarDateRangeUTC(date);

    const meals = await Meal.find({
      date: { $gte: dayStart, $lte: dayEnd }
    });

    const imageUrls = meals.reduce((acc, meal) => {
      const imagesWithSrc = meal.imageUrls.map(imageUrl => ({ src: imageUrl }));
      acc.push(...imagesWithSrc);
      return acc;
    }, []);

    res.json({ imageUrls });
  } catch (error) {
    console.error('Error fetching menu images:', error);
    res.status(500).json({ message: 'Internal Server Error', error: error.message });
  }
};

const deleteAnImage = async (req, res) => {
  try {
    const admin = await requireAdmin(req, res);
    if (!admin) return;
    const { url, date } = req.body;

    if (!isDateKey(date)) {
      return res.status(400).json({ message: 'Date parameter is required' });
    }
    if (typeof url !== 'string' || !url) {
      return res.status(400).json({ message: 'Choose a photo to remove.' });
    }

    const { start: dayStart, end: dayEnd } = calendarDateRangeUTC(date);
    const dayQuery = { date: { $gte: dayStart, $lte: dayEnd } };
    const result = await Meal.updateMany({ ...dayQuery, imageUrls: url }, { $pull: { imageUrls: url } });
    if (!result || !result.nModified) {
      return res.status(404).json({ message: 'Image URL not found in the meal data' });
    }

    const remaining = await Meal.find(dayQuery, { imageUrls: 1 }).lean();
    res.json({
      message: 'Image URL removed successfully',
      updatedImageUrls: [...new Set(remaining.flatMap((meal) => meal.imageUrls || []))]
    });
  } catch (e) {
    console.error('Error deleting image URL:', e);
    res.status(500).json({ message: 'Internal Server Error', error: e.message });
  }
};

const listPublishedMenus = async (req, res) => {
  try {
    const admin = await requireAdmin(req, res);
    if (!admin) return;
    const { from, to } = req.query;
    if (!isDateKey(from) || !isDateKey(to)) {
      return res.status(400).json({ message: 'from and to must be dates (YYYY-MM-DD).' });
    }
    const span = diffInCalendarDays(parseCalendarDate(to), parseCalendarDate(from));
    if (span < 0 || span > MAX_MENU_RANGE_DAYS) {
      return res.status(400).json({ message: `Choose a range of up to ${MAX_MENU_RANGE_DAYS} days.` });
    }

    const meals = await Meal.find({
      date: { $gte: calendarDateRangeUTC(from).start, $lte: calendarDateRangeUTC(to).end }
    }).lean();

    const byDate = new Map();
    meals.forEach((meal) => {
      const key = calendarDateKey(meal.date);
      if (!byDate.has(key)) byDate.set(key, { date: key, photos: [], lunch: null, dinner: null });
      const day = byDate.get(key);
      (meal.imageUrls || []).forEach((url) => {
        if (!day.photos.includes(url)) day.photos.push(url);
      });
      if (MENU_SLOTS.includes(meal.mealType) && (meal.items || []).length > 0) {
        const existing = day[meal.mealType];
        day[meal.mealType] = {
          mealIds: [...(existing ? existing.mealIds : []), String(meal._id)],
          items: [...(existing ? existing.items : []), ...meal.items]
        };
      }
    });

    const menus = [...byDate.values()]
      .filter((day) => day.lunch || day.dinner || day.photos.length > 0)
      .sort((a, b) => a.date.localeCompare(b.date));
    res.json({ menus });
  } catch (error) {
    console.error('Error listing published menus:', error);
    res.status(500).json({ message: 'Could not load published menus. Please try again.' });
  }
};

const MAX_DAY_MENU_ITEMS = 30;

const cleanMenuItems = (items) => {
  if (!Array.isArray(items)) return { error: 'Dishes must be a list.' };
  if (items.length > MAX_DAY_MENU_ITEMS) return { error: `A meal can have up to ${MAX_DAY_MENU_ITEMS} dishes.` };
  const text = (value, max) => (typeof value === 'string' ? value.trim().slice(0, max) : '');
  const prepared = items.map((item) => ({
    ...(item && typeof item === 'object' ? item : {}),
    name: text(item && item.name, 120),
    weight: text(item && item.weight, 60) || '1 serving',
    type: text(item && item.type, 20) || 'veg',
    description: text(item && item.description, 500),
    imageUrl: text(item && item.imageUrl, 500),
    libraryItemId: item && isObjectId(item.libraryItemId) ? String(item.libraryItemId) : undefined
  }));
  if (prepared.some((item) => !item.name)) return { error: 'Every dish needs a name.' };
  return { value: withCleanDetails(prepared).map(({ _id, ...item }) => item) };
};

const clearSlot = async (meals) => {
  for (const meal of meals) {
    if ((meal.items || []).length === 0) continue;
    if ((meal.imageUrls || []).length > 0) {
      meal.items = [];
      await meal.save();
    } else {
      await Meal.deleteOne({ _id: meal._id });
    }
  }
};

const publishDayMenu = async (req, res) => {
  try {
    const admin = await requireAdmin(req, res);
    if (!admin) return;
    const { date } = req.body || {};
    if (!isDateKey(date)) {
      return res.status(400).json({ message: 'Choose a date for the menu.' });
    }
    const slots = {};
    for (const slot of MENU_SLOTS) {
      const cleaned = cleanMenuItems(req.body[slot] || []);
      if (cleaned.error) return res.status(400).json({ message: cleaned.error });
      slots[slot] = cleaned.value;
    }
    if (slots.lunch.length === 0 && slots.dinner.length === 0) {
      return res.status(400).json({ message: 'Add at least one dish to lunch or dinner.' });
    }

    const { start: dayStart, end: dayEnd } = calendarDateRangeUTC(date);
    for (const slot of MENU_SLOTS) {
      const meals = await Meal.find({ date: { $gte: dayStart, $lte: dayEnd }, mealType: slot });
      if (slots[slot].length === 0) {
        await clearSlot(meals);
        continue;
      }
      const [target, ...extra] = meals;
      if (target) {
        target.items = slots[slot];
        await target.save();
        await clearSlot(extra);
      } else {
        await Meal.create({ userId: admin._id, date: parseCalendarDate(date), mealType: slot, items: slots[slot] });
      }
    }

    res.json({ message: 'Menu published.', date, lunch: slots.lunch.length, dinner: slots.dinner.length });
  } catch (error) {
    console.error('Error publishing day menu:', error);
    res.status(500).json({ message: 'Could not publish the menu. Please try again.' });
  }
};

const deletePublishedMenu = async (req, res) => {
  try {
    const admin = await requireAdmin(req, res);
    if (!admin) return;
    const { date, mealType } = req.body || {};
    if (!isDateKey(date) || !MENU_SLOTS.includes(mealType)) {
      return res.status(400).json({ message: 'Choose a date and lunch or dinner.' });
    }

    const { start: dayStart, end: dayEnd } = calendarDateRangeUTC(date);
    const meals = await Meal.find({ date: { $gte: dayStart, $lte: dayEnd }, mealType });
    const withItems = meals.filter((meal) => (meal.items || []).length > 0);
    if (withItems.length === 0) {
      return res.status(404).json({ message: 'There is no published menu for that meal.' });
    }

    await clearSlot(withItems);
    res.json({ message: 'Menu deleted.', date, mealType });
  } catch (error) {
    console.error('Error deleting published menu:', error);
    res.status(500).json({ message: 'Could not delete the menu. Please try again.' });
  }
};

module.exports = {
  publishDayMenu,
  listPublishedMenus,
  deletePublishedMenu,
  createMeal,
  getMeal,
  removeMealItem,
  updateOrCreateMealWithImages,
  customizeMealRequest,
  getCustomisedMealRequests,
  fetchMenuImages,
  deleteAnImage,
};
