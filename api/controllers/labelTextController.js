const mongoose = require('mongoose');
const User = require('../models/userModel');
const CustomerLabel = require('../models/customerLabelModel');
const LabelEdit = require('../models/labelEditModel');
const { requireAdmin } = require('../utils/requireAdmin');
const { parseCalendarDate, calendarDateKey } = require('../utils/dateUtils');

const EDIT_FIELDS = {
  name: [60, 'Name'],
  address: [200, 'Address'],
  date: [20, 'Date'],
  mobile: [20, 'Mobile'],
  macros: [60, 'Macros line'],
  diet: [12, 'Veg / Non Veg wording'],
  carbCode: [12, 'Carb type code'],
  tag: [16, 'Tag']
};

const SLOTS = ['lunch', 'dinner'];

const serverError = (res, label, error) => {
  console.error(`Error ${label}:`, error);
  res.status(500).json({ message: 'Something went wrong. Please try again.' });
};

const isObjectId = (value) => mongoose.Types.ObjectId.isValid(String(value || '')) && /^[a-f0-9]{24}$/i.test(String(value));

const adminName = (admin) => `${admin.firstName || ''} ${admin.lastName || ''}`.trim() || admin.email || 'Admin';

const parseDay = (value) => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const date = parseCalendarDate(value);
  return Number.isNaN(date.getTime()) ? null : date;
};

const findCustomer = async (userId) => (isObjectId(userId) ? User.findOne({ _id: userId, role: 'user' }, '_id').lean() : null);

const text = (value, max) => (typeof value === 'string' ? value.trim().slice(0, max) : '');

const cleanFields = (input) => {
  if (!input || typeof input !== 'object') return {};
  const fields = {};
  for (const [key, [max, label]] of Object.entries(EDIT_FIELDS)) {
    if (typeof input[key] !== 'string') continue;
    if (input[key].trim().length > max) return { error: `${label} can be up to ${max} characters.` };
    fields[key] = text(input[key], max);
  }
  return { fields };
};

const shapeSaved = (doc) => ({
  userId: doc.userId,
  name: doc.name || '',
  address: doc.address || '',
  updatedByName: doc.updatedByName,
  updatedAt: doc.updatedAt
});

const shapeEdit = (doc) => ({
  userId: doc.userId,
  date: calendarDateKey(doc.date),
  slot: doc.slot,
  fields: doc.fields || {},
  updatedByName: doc.updatedByName,
  updatedAt: doc.updatedAt
});

const listLabelTexts = async (req, res) => {
  try {
    const admin = await requireAdmin(req, res);
    if (!admin) return;
    const day = req.query.date ? parseDay(req.query.date) : null;
    if (req.query.date && !day) return res.status(400).json({ message: 'Choose a valid date.' });
    const slot = SLOTS.includes(req.query.slot) ? req.query.slot : null;
    const editFilter = day ? { date: day, ...(slot ? { slot } : {}) } : null;
    const [saved, edits] = await Promise.all([CustomerLabel.find({}).lean(), editFilter ? LabelEdit.find(editFilter).lean() : []]);
    res.json({ saved: saved.map(shapeSaved), edits: edits.map(shapeEdit) });
  } catch (error) {
    serverError(res, 'loading label texts', error);
  }
};

const saveCustomerLabel = async (req, res) => {
  try {
    const admin = await requireAdmin(req, res);
    if (!admin) return;
    const customer = await findCustomer(req.params.userId);
    if (!customer) return res.status(404).json({ message: 'Customer not found.' });
    const body = req.body || {};
    if (typeof body.name === 'string' && body.name.trim().length > 60) return res.status(400).json({ message: 'The label name can be up to 60 characters.' });
    if (typeof body.address === 'string' && body.address.trim().length > 200) return res.status(400).json({ message: 'The label address can be up to 200 characters.' });
    const name = text(body.name, 60);
    const address = text(body.address, 200);
    if (!name && !address) {
      await CustomerLabel.deleteOne({ userId: customer._id });
      return res.json({ saved: null });
    }
    const doc = await CustomerLabel.findOneAndUpdate(
      { userId: customer._id },
      { $set: { name, address, updatedById: admin._id, updatedByName: adminName(admin) } },
      { upsert: true, new: true, setDefaultsOnInsert: true }
    ).lean();
    res.json({ saved: shapeSaved(doc) });
  } catch (error) {
    serverError(res, 'saving the label text', error);
  }
};

const removeCustomerLabel = async (req, res) => {
  try {
    const admin = await requireAdmin(req, res);
    if (!admin) return;
    if (!isObjectId(req.params.userId)) return res.status(404).json({ message: 'Customer not found.' });
    await CustomerLabel.deleteOne({ userId: req.params.userId });
    res.json({ saved: null });
  } catch (error) {
    serverError(res, 'removing the label text', error);
  }
};

const saveLabelEdit = async (req, res) => {
  try {
    const admin = await requireAdmin(req, res);
    if (!admin) return;
    const body = req.body || {};
    const day = parseDay(body.date);
    if (!day) return res.status(400).json({ message: 'Choose a valid date.' });
    if (!SLOTS.includes(body.slot)) return res.status(400).json({ message: 'Choose lunch or dinner.' });
    const customer = await findCustomer(body.userId);
    if (!customer) return res.status(404).json({ message: 'Customer not found.' });
    const cleaned = cleanFields(body.fields);
    if (cleaned.error) return res.status(400).json({ message: cleaned.error });
    const filter = { date: day, slot: body.slot, userId: customer._id };
    if (Object.keys(cleaned.fields).length === 0) {
      await LabelEdit.deleteOne(filter);
      return res.json({ edit: null });
    }
    const doc = await LabelEdit.findOneAndUpdate(
      filter,
      { $set: { fields: cleaned.fields, updatedById: admin._id, updatedByName: adminName(admin) } },
      { upsert: true, new: true, setDefaultsOnInsert: true }
    ).lean();
    res.json({ edit: shapeEdit(doc) });
  } catch (error) {
    serverError(res, 'saving the label edit', error);
  }
};

const removeLabelEdit = async (req, res) => {
  try {
    const admin = await requireAdmin(req, res);
    if (!admin) return;
    const day = parseDay(req.params.date);
    if (!day || !SLOTS.includes(req.params.slot) || !isObjectId(req.params.userId)) return res.status(404).json({ message: 'Label edit not found.' });
    await LabelEdit.deleteOne({ date: day, slot: req.params.slot, userId: req.params.userId });
    res.json({ edit: null });
  } catch (error) {
    serverError(res, 'removing the label edit', error);
  }
};

module.exports = {
  EDIT_FIELDS,
  listLabelTexts,
  saveCustomerLabel,
  removeCustomerLabel,
  saveLabelEdit,
  removeLabelEdit
};
