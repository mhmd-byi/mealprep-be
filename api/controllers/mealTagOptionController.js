const MealTagOption = require('../models/mealTagOptionModel');
const MealLibraryItem = require('../models/mealLibraryItemModel');
const Meal = require('../models/mealModel');
const { requireAdmin } = require('../utils/requireAdmin');
const { TAG_GROUPS, MAX_TAG_LENGTH } = require('../utils/mealTags');

const GROUPS = Object.keys(TAG_GROUPS);

const validateLabel = (label) => {
  const trimmed = typeof label === 'string' ? label.trim().replace(/\s+/g, ' ') : '';
  if (!trimmed) return { error: 'Name is required.' };
  if (trimmed.length > MAX_TAG_LENGTH) return { error: `Name must be ${MAX_TAG_LENGTH} characters or fewer.` };
  if (trimmed.includes(',')) return { error: 'Name cannot contain a comma.' };
  return { value: trimmed };
};

const findDuplicate = (group, label, excludeId) =>
  MealTagOption.findOne({ group, label, ...(excludeId ? { _id: { $ne: excludeId } } : {}) }).collation({
    locale: 'en',
    strength: 2
  });

const isObjectId = (value) => /^[a-f0-9]{24}$/i.test(String(value || ''));

const getMealTagOptions = async (req, res) => {
  try {
    const admin = await requireAdmin(req, res);
    if (!admin) return;

    const options = await MealTagOption.find().sort({ sortOrder: 1, _id: 1 }).lean();
    const result = {};
    GROUPS.forEach((group) => {
      result[group] = options.filter((option) => option.group === group).map(({ _id, label }) => ({ _id, label }));
    });
    res.json(result);
  } catch (error) {
    console.error('Error fetching meal tag options:', error);
    res.status(500).json({ message: 'Could not load menu tags. Please try again.' });
  }
};

const createMealTagOption = async (req, res) => {
  try {
    const admin = await requireAdmin(req, res);
    if (!admin) return;

    const { group } = req.body;
    if (!GROUPS.includes(group)) {
      return res.status(400).json({ message: `group must be one of: ${GROUPS.join(', ')}` });
    }
    const checked = validateLabel(req.body.label);
    if (checked.error) {
      return res.status(400).json({ message: checked.error });
    }
    if (await findDuplicate(group, checked.value)) {
      return res.status(400).json({ message: 'This tag already exists.' });
    }

    const last = await MealTagOption.findOne({ group }).sort({ sortOrder: -1 });
    const option = await MealTagOption.create({ group, label: checked.value, sortOrder: (last?.sortOrder || 0) + 1 });
    res.status(201).json({ _id: option._id, label: option.label, group: option.group });
  } catch (error) {
    console.error('Error creating meal tag option:', error);
    res.status(500).json({ message: 'Could not add the tag. Please try again.' });
  }
};

const updateMealTagOption = async (req, res) => {
  try {
    const admin = await requireAdmin(req, res);
    if (!admin) return;

    if (!isObjectId(req.params.optionId)) {
      return res.status(404).json({ message: 'Tag not found.' });
    }
    const option = await MealTagOption.findById(req.params.optionId);
    if (!option) {
      return res.status(404).json({ message: 'Tag not found.' });
    }
    const checked = validateLabel(req.body.label);
    if (checked.error) {
      return res.status(400).json({ message: checked.error });
    }
    if (await findDuplicate(option.group, checked.value, option._id)) {
      return res.status(400).json({ message: 'This tag already exists.' });
    }

    const oldLabel = option.label;
    option.label = checked.value;
    await option.save();

    if (oldLabel !== option.label) {
      const field = TAG_GROUPS[option.group];
      await MealLibraryItem.updateMany(
        { [field]: oldLabel },
        { $set: { [`${field}.$[tag]`]: option.label } },
        { arrayFilters: [{ tag: oldLabel }] }
      );
      await Meal.updateMany(
        { [`items.${field}`]: oldLabel },
        { $set: { [`items.$[item].${field}.$[tag]`]: option.label } },
        { arrayFilters: [{ [`item.${field}`]: oldLabel }, { tag: oldLabel }] }
      );
    }

    res.json({ _id: option._id, label: option.label, group: option.group });
  } catch (error) {
    console.error('Error updating meal tag option:', error);
    res.status(500).json({ message: 'Could not rename the tag. Please try again.' });
  }
};

const deleteMealTagOption = async (req, res) => {
  try {
    const admin = await requireAdmin(req, res);
    if (!admin) return;

    if (!isObjectId(req.params.optionId)) {
      return res.status(404).json({ message: 'Tag not found.' });
    }
    const deleted = await MealTagOption.findByIdAndDelete(req.params.optionId);
    if (!deleted) {
      return res.status(404).json({ message: 'Tag not found.' });
    }
    res.json({ message: 'Tag deleted.' });
  } catch (error) {
    console.error('Error deleting meal tag option:', error);
    res.status(500).json({ message: 'Could not delete the tag. Please try again.' });
  }
};

module.exports = {
  getMealTagOptions,
  createMealTagOption,
  updateMealTagOption,
  deleteMealTagOption
};
