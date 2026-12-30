const LABEL_DEFAULTS = Object.freeze({
  widthMm: 60,
  heightMm: 30,
  paddingMm: 1.5,
  offsetXMm: 0,
  offsetYMm: 0,
  uppercase: true,
  barOrder: 'diet-first',
  vegText: 'VEG',
  nonVegText: 'NON VEG',
  websiteText: 'WWW.MEALPREP.CO.IN',
  show: Object.freeze({
    address: true,
    name: true,
    date: true,
    mobile: true,
    macros: true,
    bar: true,
    tag: true,
    website: true,
    decorations: true
  }),
  sizes: Object.freeze({
    name: 17,
    address: 8,
    details: 8.5,
    macros: 7.5,
    bar: 8.5,
    website: 7.5
  })
});

const NUMBER_LIMITS = {
  widthMm: [25, 120, 'Label width'],
  heightMm: [15, 100, 'Label height'],
  paddingMm: [0, 6, 'Inner margin'],
  offsetXMm: [-5, 5, 'Nudge right'],
  offsetYMm: [-5, 5, 'Nudge down']
};

const SIZE_LIMITS = [4, 30];

const SIZE_LABELS = {
  name: 'Name',
  address: 'Address',
  details: 'Date and mobile',
  macros: 'Macros',
  bar: 'Black bar',
  website: 'Website'
};

const TEXT_LIMITS = {
  vegText: [12, 'Veg wording'],
  nonVegText: [12, 'Non-veg wording'],
  websiteText: [40, 'Website text']
};

const BAR_ORDERS = ['diet-first', 'carb-first'];

const round1 = (value) => Math.round(value * 10) / 10;

const mergeLabelDesign = (stored = {}) => {
  const source = stored && typeof stored === 'object' ? stored : {};
  return {
    ...LABEL_DEFAULTS,
    ...source,
    show: { ...LABEL_DEFAULTS.show, ...(source.show || {}) },
    sizes: { ...LABEL_DEFAULTS.sizes, ...(source.sizes || {}) }
  };
};

const cleanLabelDesign = (input) => {
  if (!input || typeof input !== 'object') return { error: 'Send the label design to save.' };
  const merged = mergeLabelDesign(input);
  const value = { show: {}, sizes: {} };

  for (const [key, [min, max, label]] of Object.entries(NUMBER_LIMITS)) {
    const number = Number(merged[key]);
    if (!Number.isFinite(number) || number < min || number > max) return { error: `${label} must be between ${min} and ${max} mm.` };
    value[key] = round1(number);
  }

  for (const [key, label] of Object.entries(SIZE_LABELS)) {
    const number = Number(merged.sizes[key]);
    if (!Number.isFinite(number) || number < SIZE_LIMITS[0] || number > SIZE_LIMITS[1]) {
      return { error: `${label} text size must be between ${SIZE_LIMITS[0]} and ${SIZE_LIMITS[1]} pt.` };
    }
    value.sizes[key] = round1(number);
  }

  for (const key of Object.keys(LABEL_DEFAULTS.show)) value.show[key] = Boolean(merged.show[key]);
  if (!Object.values(value.show).some(Boolean)) return { error: 'Show at least one line on the label.' };

  for (const [key, [max, label]] of Object.entries(TEXT_LIMITS)) {
    const text = typeof merged[key] === 'string' ? merged[key].trim() : '';
    if (text.length > max) return { error: `${label} can be up to ${max} characters.` };
    value[key] = text;
  }
  if (value.show.bar && (!value.vegText || !value.nonVegText)) return { error: 'Fill in the Veg and Non-veg wording for the black bar.' };

  if (!BAR_ORDERS.includes(merged.barOrder)) return { error: 'Choose the order of the black bar.' };
  value.barOrder = merged.barOrder;
  value.uppercase = Boolean(merged.uppercase);

  return { value };
};

module.exports = {
  LABEL_DEFAULTS,
  mergeLabelDesign,
  cleanLabelDesign
};
