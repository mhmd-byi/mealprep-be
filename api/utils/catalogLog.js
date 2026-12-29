const CatalogChangeLog = require('../models/catalogChangeLogModel');
const couponRules = require('./couponRules');
const { GOAL_LABELS, goalsOf } = require('./carbTypeCatalog');
const { planPrices } = require('./planCatalog');

const MACROS = [
  ['protein', 'Protein'],
  ['carbs', 'Carbs'],
  ['fat', 'Fat'],
  ['fiber', 'Fiber'],
  ['kcal', 'Calories']
];

const macroSpec = ([key, label]) => ({
  field: `nutrition.${key}`,
  label: `${label} range`,
  kind: 'range',
  read: (doc) => {
    const macro = doc && doc.nutrition && doc.nutrition[key];
    return macro && macro.min !== null && macro.min !== undefined ? { min: macro.min, max: macro.max === undefined ? null : macro.max } : null;
  }
});

const SPECS = {
  plan: [
    { field: 'name', label: 'Name' },
    { field: 'prices.lunch', label: 'Lunch price', kind: 'money', price: true, read: (doc) => (doc ? planPrices(doc).lunch : null) },
    { field: 'prices.dinner', label: 'Dinner price', kind: 'money', price: true, read: (doc) => (doc ? planPrices(doc).dinner : null) },
    {
      field: 'prices.lunchAndDinner',
      label: 'Lunch + Dinner price',
      kind: 'money',
      price: true,
      read: (doc) => (doc ? planPrices(doc).lunchAndDinner : null)
    },
    { field: 'meals', label: 'Meals', kind: 'number' },
    { field: 'period', label: 'Period' },
    { field: 'description', label: 'Description' },
    { field: 'features', label: 'Features', kind: 'list' },
    { field: 'color', label: 'Colour' },
    { field: 'isActive', label: 'Available to customers', kind: 'flag' },
    { field: 'sortOrder', label: 'Display order', kind: 'number' },
    { field: 'websiteTitle', label: 'Website title' },
    { field: 'validityText', label: 'Validity text' },
    { field: 'imageUrl', label: 'Image' }
  ],
  product: [
    { field: 'name', label: 'Name' },
    { field: 'price', label: 'Price', kind: 'money', price: true },
    { field: 'compareAtPrice', label: 'Compare-at price', kind: 'money', price: true },
    { field: 'description', label: 'Description' },
    { field: 'dietType', label: 'Diet' },
    { field: 'category', label: 'Category' },
    { field: 'isActive', label: 'Visible to customers', kind: 'flag' },
    { field: 'trackStock', label: 'Track stock', kind: 'flag' },
    { field: 'stock', label: 'Stock', kind: 'number' },
    { field: 'availableDays', label: 'Available days', kind: 'list' },
    { field: 'cutoffDaysBefore', label: 'Ordering closes (days before)', kind: 'number' },
    { field: 'cutoffTime', label: 'Cut-off time' },
    { field: 'sortOrder', label: 'Display order', kind: 'number' },
    { field: 'images', label: 'Images', kind: 'images', read: (doc) => ((doc && doc.images) || []).map((image) => image.url) }
  ],
  category: [
    { field: 'name', label: 'Name' },
    { field: 'sortOrder', label: 'Display order', kind: 'number' }
  ],
  'carb-type': [
    { field: 'name', label: 'Name' },
    { field: 'shortCode', label: 'Short code' },
    { field: 'color', label: 'Colour' },
    ...MACROS.map(macroSpec),
    { field: 'goals', label: 'Macro Calculator goals', kind: 'list', read: (doc) => (doc ? goalsOf(doc).map((key) => GOAL_LABELS[key]) : null) },
    { field: 'isActive', label: 'Available to customers', kind: 'flag' },
    { field: 'sortOrder', label: 'Display order', kind: 'number' },
    { field: 'websiteName', label: 'Website name' },
    { field: 'websiteBlurb', label: 'Description' },
    { field: 'showOnWebsite', label: 'Show on website', kind: 'flag' }
  ],
  coupon: [
    { field: 'code', label: 'Code' },
    { field: 'title', label: 'Description' },
    { field: 'discount', label: 'Discount', price: true, read: (doc) => (doc ? couponRules.discountLabel(doc) : null) },
    { field: 'minOrder', label: 'Minimum order', kind: 'money', price: true },
    { field: 'scope', label: 'Works on', read: (doc) => (doc ? couponRules.scopeLabel(doc) : null) },
    { field: 'audience', label: 'Who can use it', read: (doc) => (doc ? couponRules.AUDIENCE_LABELS[doc.audience] : null) },
    {
      field: 'customers',
      label: 'Selected customers',
      kind: 'number',
      read: (doc) => (doc && doc.audience === 'selected' ? (doc.customerIds || []).length : null)
    },
    { field: 'totalLimit', label: 'Total uses', kind: 'number' },
    { field: 'perCustomerLimit', label: 'Uses per customer', kind: 'number' },
    { field: 'validity', label: 'Valid', read: (doc) => (doc ? couponRules.validityLabel(doc) : null) },
    { field: 'showInOffers', label: 'Shown in available offers', kind: 'flag' },
    { field: 'isActive', label: 'Active', kind: 'flag' }
  ]
};

const SNAPSHOT_FIELDS = {
  plan: ['name', 'prices.lunch', 'prices.dinner', 'prices.lunchAndDinner', 'meals', 'period', 'description', 'isActive'],
  product: ['name', 'price', 'compareAtPrice', 'dietType', 'category', 'isActive', 'stock'],
  category: ['name', 'sortOrder'],
  'carb-type': ['name', 'shortCode', 'isActive'],
  coupon: ['code', 'discount', 'scope', 'audience', 'validity']
};

const nameOf = (item) => (item && (item.name || item.code)) || '';

const readField = (spec, doc) => {
  const value = spec.read ? spec.read(doc) : doc ? doc[spec.field] : null;
  return value === undefined ? null : value;
};

const sameValue = (a, b) => JSON.stringify(a) === JSON.stringify(b);

const diffFields = (module, before, after) => {
  const changes = [];
  SPECS[module].forEach((spec) => {
    const from = readField(spec, before);
    const to = readField(spec, after);
    if (sameValue(from, to)) return;
    const entry = { field: spec.field, label: spec.label, kind: spec.kind || 'text', before: from, after: to };
    if (spec.kind === 'money' && typeof from === 'number' && from > 0 && typeof to === 'number') {
      entry.percent = Math.round(((to - from) / from) * 1000) / 10;
    }
    changes.push(entry);
  });
  return changes;
};

const hasPriceChange = (module, changes) => {
  const priceFields = new Set(SPECS[module].filter((spec) => spec.price).map((spec) => spec.field));
  return changes.some((change) => priceFields.has(change.field));
};

const snapshotOf = (module, doc) =>
  SPECS[module]
    .filter((spec) => SNAPSHOT_FIELDS[module].includes(spec.field))
    .map((spec) => ({ label: spec.label, kind: spec.kind || 'text', value: readField(spec, doc) }));

const adminFields = (admin) => ({
  adminId: admin._id,
  adminName: `${admin.firstName || ''} ${admin.lastName || ''}`.trim() || 'Admin',
  adminEmail: admin.email || ''
});

const write = async (entry) => {
  try {
    await CatalogChangeLog.create(entry);
  } catch (error) {
    console.error('Could not write the catalogue log entry:', error);
  }
};

const plain = (doc) => (doc && typeof doc.toObject === 'function' ? doc.toObject() : doc);

const logCreated = (admin, module, doc) => {
  const item = plain(doc);
  return write({
    ...adminFields(admin),
    module,
    action: 'created',
    itemId: item._id,
    itemName: nameOf(item),
    priceChanged: SPECS[module].some((spec) => spec.price),
    snapshot: snapshotOf(module, item)
  });
};

const logDeleted = (admin, module, doc) => {
  const item = plain(doc);
  return write({
    ...adminFields(admin),
    module,
    action: 'deleted',
    itemId: item._id,
    itemName: nameOf(item),
    priceChanged: false,
    snapshot: snapshotOf(module, item)
  });
};

const logUpdated = (admin, module, before, after) => {
  const previous = plain(before);
  const next = plain(after);
  const changes = diffFields(module, previous, next);
  if (changes.length === 0) return Promise.resolve();
  return write({
    ...adminFields(admin),
    module,
    action: 'updated',
    itemId: next._id,
    itemName: nameOf(next),
    priceChanged: hasPriceChange(module, changes),
    changes
  });
};

const logActiveChange = (admin, module, before, after) => {
  const previous = plain(before);
  const next = plain(after);
  if (Boolean(previous.isActive) === Boolean(next.isActive)) return Promise.resolve();
  return write({
    ...adminFields(admin),
    module,
    action: next.isActive ? 'activated' : 'deactivated',
    itemId: next._id,
    itemName: nameOf(next),
    changes: [{ field: 'isActive', label: module === 'product' ? 'Visible to customers' : 'Available to customers', kind: 'flag', before: Boolean(previous.isActive), after: Boolean(next.isActive) }]
  });
};

const logSetup = (admin, module, docs, label) =>
  write({
    ...adminFields(admin),
    module,
    action: 'setup',
    itemName: label,
    priceChanged: false,
    snapshot: docs.map((doc) => {
      const item = plain(doc);
      return module === 'plan'
        ? { label: item.name, kind: 'money', value: item.price }
        : { label: item.name, kind: 'text', value: item.shortCode || '' };
    })
  });

const slotRange = (slot) => `${slot.startTime}–${slot.endTime}`;

const slotChanges = (beforeSlots, afterSlots) => {
  const before = new Map(beforeSlots.map((slot) => [slot.key, slot]));
  const after = new Map(afterSlots.map((slot) => [slot.key, slot]));
  const changes = [];

  afterSlots.forEach((slot) => {
    const previous = before.get(slot.key);
    if (!previous) {
      changes.push({ field: `slot.${slot.key}`, label: 'Slot added', kind: 'text', before: null, after: `${slotRange(slot)}, fee ₹${slot.fee}` });
      return;
    }
    if (slotRange(previous) !== slotRange(slot)) {
      changes.push({ field: `slot.${slot.key}.time`, label: 'Slot time', kind: 'text', before: slotRange(previous), after: slotRange(slot) });
    }
    if (previous.fee !== slot.fee) {
      const entry = { field: `slot.${slot.key}.fee`, label: `Delivery fee (${slotRange(slot)})`, kind: 'money', before: previous.fee, after: slot.fee };
      if (previous.fee > 0) entry.percent = Math.round(((slot.fee - previous.fee) / previous.fee) * 1000) / 10;
      changes.push(entry);
    }
  });

  beforeSlots.forEach((slot) => {
    if (!after.has(slot.key)) {
      changes.push({ field: `slot.${slot.key}`, label: 'Slot removed', kind: 'text', before: `${slotRange(slot)}, fee ₹${slot.fee}`, after: null });
    }
  });

  return changes;
};

const logSlotsChange = (admin, beforeSlots, afterSlots) => {
  const changes = slotChanges(beforeSlots, afterSlots);
  if (changes.length === 0) return Promise.resolve();
  return write({
    ...adminFields(admin),
    module: 'slots',
    action: 'updated',
    itemName: 'Delivery slots',
    priceChanged: changes.some((change) => change.kind === 'money' || change.label !== 'Slot time'),
    changes
  });
};

const formatValue = (kind, value) => {
  if (value === null || value === undefined || value === '') return '';
  if (kind === 'flag') return value ? 'Yes' : 'No';
  if (kind === 'list') return Array.isArray(value) ? value.join('; ') : String(value);
  if (kind === 'images') return `${Array.isArray(value) ? value.length : 0} image(s)`;
  if (kind === 'range') return value.max === null || value.max === undefined ? `${value.min}` : `${value.min}–${value.max}`;
  return String(value);
};

module.exports = {
  logCreated,
  logDeleted,
  logUpdated,
  logActiveChange,
  logSetup,
  logSlotsChange,
  diffFields,
  slotChanges,
  formatValue
};
