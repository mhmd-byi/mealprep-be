const { DateTime } = require('luxon');

const CODE_PATTERN = /^[A-Z0-9]{3,20}$/;
const DATE_KEY = /^\d{4}-\d{2}-\d{2}$/;
const MAX_FLAT = 100000;
const MAX_LIMIT = 1000000;
const MAX_CUSTOMERS = 500;

const DISCOUNT_TYPES = ['percent', 'flat'];
const PLAN_SCOPES = ['all', 'some', 'none'];
const AUDIENCES = ['all', 'new', 'renewal', 'selected'];

const AUDIENCE_LABELS = {
  all: 'All customers',
  new: 'New customers only',
  renewal: 'Renewing customers only',
  selected: 'Selected customers'
};

const AUDIENCE_NOTES = {
  all: '',
  new: 'New customers',
  renewal: 'Renewing customers',
  selected: 'Just for you'
};

const STATUS_LABELS = {
  active: 'Active',
  scheduled: 'Scheduled',
  paused: 'Paused',
  expired: 'Expired',
  used_up: 'Fully used'
};

const normalizeCode = (value) => String(value || '').trim().toUpperCase().replace(/\s+/g, '');

const roundMoney = (value) => Math.round(value * 100) / 100;

const formatRupees = (amount) => `₹${Number(amount || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;

const formatDay = (date) => DateTime.fromJSDate(new Date(date), { zone: 'utc' }).toFormat('d LLL yyyy');

const dateKey = (date) => (date ? DateTime.fromJSDate(new Date(date), { zone: 'utc' }).toFormat('yyyy-MM-dd') : null);

const parseDateKey = (value) => {
  if (typeof value !== 'string' || !DATE_KEY.test(value)) return null;
  const parsed = DateTime.fromISO(value, { zone: 'utc' });
  return parsed.isValid && parsed.toFormat('yyyy-MM-dd') === value ? parsed.toJSDate() : null;
};

const sameName = (a, b) => String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();

const listNames = (names) => {
  if (names.length <= 1) return names[0] || '';
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
};

const discountLabel = (coupon) => {
  if (coupon.discountType === 'flat') return `${formatRupees(coupon.value)} off`;
  const base = `${coupon.value}% off`;
  return coupon.maxDiscount ? `${base}, up to ${formatRupees(coupon.maxDiscount)}` : base;
};

const scopeLabel = (coupon) => {
  const parts = [];
  if (coupon.planScope === 'all') parts.push('All plans');
  if (coupon.planScope === 'some') parts.push(listNames(coupon.planNames || []));
  if (coupon.alacarte) parts.push('À la carte');
  return parts.join(' and ');
};

const limitsLabel = (coupon) => {
  const total = coupon.totalLimit ? `${coupon.totalLimit} total` : 'No total limit';
  const perCustomer = coupon.perCustomerLimit ? `${coupon.perCustomerLimit} per customer` : 'no limit per customer';
  return `${total} · ${perCustomer}`;
};

const validityLabel = (coupon) =>
  coupon.endDate ? `${formatDay(coupon.startDate)} – ${formatDay(coupon.endDate)}` : `From ${formatDay(coupon.startDate)}, no end date`;

const couponStatus = (coupon, today, usedCount = 0) => {
  if (!coupon.isActive) return 'paused';
  if (coupon.endDate && new Date(coupon.endDate).getTime() < today.getTime()) return 'expired';
  if (coupon.totalLimit && usedCount >= coupon.totalLimit) return 'used_up';
  if (new Date(coupon.startDate).getTime() > today.getTime()) return 'scheduled';
  return 'active';
};

const computeDiscount = (coupon, amount) => {
  if (!Number.isFinite(amount) || amount <= 0) return 0;
  const raw = coupon.discountType === 'percent' ? (amount * coupon.value) / 100 : coupon.value;
  const capped = coupon.discountType === 'percent' && coupon.maxDiscount ? Math.min(raw, coupon.maxDiscount) : raw;
  const ceiling = Math.max(0, Math.floor(amount - 1));
  return Math.max(0, Math.min(Math.round(capped), ceiling));
};

const kindMismatch = (coupon, kind, planName) => {
  if (kind === 'plan') {
    if (coupon.planScope === 'none') return 'This code works on À la carte orders only.';
    if (coupon.planScope === 'some' && !(coupon.planNames || []).some((name) => sameName(name, planName))) {
      return `Works on the ${listNames(coupon.planNames || [])} only.`;
    }
    return '';
  }
  if (coupon.alacarte) return '';
  if (coupon.planScope === 'some') return `Works on the ${listNames(coupon.planNames || [])} only.`;
  return 'This code works on meal plans only.';
};

const checkCoupon = ({ coupon, kind, planName, amount, today, userId, history, usage }) => {
  const fail = (reason) => ({ ok: false, reason, discount: 0 });

  if (!coupon.isActive) return fail("This code isn't active right now.");
  if (coupon.endDate && new Date(coupon.endDate).getTime() < today.getTime()) return fail(`${coupon.code} expired on ${formatDay(coupon.endDate)}.`);
  if (new Date(coupon.startDate).getTime() > today.getTime()) return fail(`This code can be used from ${formatDay(coupon.startDate)}.`);
  if (coupon.totalLimit && usage.total >= coupon.totalLimit) return fail('This code has been fully used.');
  if (coupon.audience === 'selected' && !(coupon.customerIds || []).some((id) => String(id) === String(userId))) {
    return fail("This code isn't available on your account.");
  }

  const mismatch = kindMismatch(coupon, kind, planName);
  if (mismatch) return fail(mismatch);

  if (coupon.audience === 'new' && !history.isNew) return fail('This code is for new customers only.');
  if (coupon.audience === 'renewal' && !history.hasBoughtPlan) return fail('This code is for customers renewing a plan.');

  if (coupon.perCustomerLimit && usage.mine >= coupon.perCustomerLimit) {
    return fail(coupon.perCustomerLimit === 1 ? "You've already used this code." : "You've used this code the most times allowed.");
  }

  if (coupon.minOrder && amount < coupon.minOrder) {
    return fail(
      kind === 'alacarte'
        ? `Add ${formatRupees(roundMoney(coupon.minOrder - amount))} more to use this code.`
        : `Works on orders of ${formatRupees(coupon.minOrder)} or more.`
    );
  }

  const discount = computeDiscount(coupon, amount);
  if (discount <= 0) return fail("This code can't be used on this order.");
  return { ok: true, reason: '', discount };
};

const shapeOffer = (coupon, result) => ({
  code: coupon.code,
  headline: discountLabel(coupon),
  description: coupon.title || '',
  usable: result.ok,
  reason: result.ok ? '' : result.reason,
  saving: result.ok ? result.discount : 0,
  footnote: [AUDIENCE_NOTES[coupon.audience], coupon.endDate ? `Valid till ${formatDay(coupon.endDate)}` : ''].filter(Boolean).join(' · ')
});

const text = (value, max) => (typeof value === 'string' ? value.trim().slice(0, max) : '');

const optionalNumber = (value) => {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : NaN;
};

const optionalWhole = (value, label) => {
  const number = optionalNumber(value);
  if (number === null) return { value: null };
  if (!Number.isInteger(number) || number < 1 || number > MAX_LIMIT) return { error: `${label} must be a whole number of at least 1, or left empty.` };
  return { value: number };
};

const validateCouponInput = (input = {}) => {
  const code = normalizeCode(input.code);
  if (!CODE_PATTERN.test(code)) return { error: 'Use 3 to 20 letters or numbers for the code, with no spaces.' };

  const discountType = input.discountType;
  if (!DISCOUNT_TYPES.includes(discountType)) return { error: 'Choose a percentage or a fixed amount.' };

  const value = Number(input.value);
  if (discountType === 'percent' && (!Number.isFinite(value) || value <= 0 || value > 100)) {
    return { error: 'Enter a percentage between 1 and 100.' };
  }
  if (discountType === 'flat' && (!Number.isFinite(value) || value < 1 || value > MAX_FLAT)) {
    return { error: 'Enter a discount amount of at least ₹1.' };
  }

  let maxDiscount = null;
  if (discountType === 'percent') {
    maxDiscount = optionalNumber(input.maxDiscount);
    if (Number.isNaN(maxDiscount) || (maxDiscount !== null && (maxDiscount < 1 || maxDiscount > MAX_FLAT))) {
      return { error: 'The maximum discount must be at least ₹1, or left empty.' };
    }
  }

  const minOrder = optionalNumber(input.minOrder);
  if (Number.isNaN(minOrder) || (minOrder !== null && (minOrder < 0 || minOrder > MAX_FLAT * 10))) {
    return { error: 'The minimum order must be ₹0 or more, or left empty.' };
  }

  const planScope = PLAN_SCOPES.includes(input.planScope) ? input.planScope : 'all';
  const planNames = planScope === 'some' ? [...new Set((Array.isArray(input.planNames) ? input.planNames : []).map((name) => text(name, 60)).filter(Boolean))] : [];
  if (planScope === 'some' && planNames.length === 0) return { error: 'Choose at least one plan, or pick "All plans".' };
  const alacarte = Boolean(input.alacarte);
  if (planScope === 'none' && !alacarte) return { error: 'Choose where the code works: plans, À la carte or both.' };

  const audience = AUDIENCES.includes(input.audience) ? input.audience : 'all';
  const customerIds =
    audience === 'selected' ? [...new Set((Array.isArray(input.customerIds) ? input.customerIds : []).map(String).filter((id) => /^[a-f0-9]{24}$/i.test(id)))] : [];
  if (audience === 'selected' && customerIds.length === 0) return { error: 'Add at least one customer who can use this code.' };
  if (customerIds.length > MAX_CUSTOMERS) return { error: `You can pick up to ${MAX_CUSTOMERS} customers.` };

  const totalLimit = optionalWhole(input.totalLimit, 'Total uses');
  if (totalLimit.error) return { error: totalLimit.error };
  const perCustomerLimit = optionalWhole(input.perCustomerLimit, 'Uses per customer');
  if (perCustomerLimit.error) return { error: perCustomerLimit.error };

  const startDate = parseDateKey(input.startDate);
  if (!startDate) return { error: 'Choose a start date.' };
  let endDate = null;
  if (input.endDate) {
    endDate = parseDateKey(input.endDate);
    if (!endDate) return { error: 'The end date is not valid.' };
    if (endDate.getTime() < startDate.getTime()) return { error: 'The end date must be on or after the start date.' };
  }

  return {
    value: {
      code,
      title: text(input.title, 80),
      discountType,
      value: roundMoney(value),
      maxDiscount: maxDiscount === null ? null : roundMoney(maxDiscount),
      minOrder: minOrder === null ? 0 : roundMoney(minOrder),
      planScope,
      planNames,
      alacarte,
      audience,
      customerIds,
      totalLimit: totalLimit.value,
      perCustomerLimit: perCustomerLimit.value,
      startDate,
      endDate,
      showInOffers: input.showInOffers === undefined ? true : Boolean(input.showInOffers),
      isActive: input.isActive === undefined ? true : Boolean(input.isActive)
    }
  };
};

module.exports = {
  CODE_PATTERN,
  AUDIENCE_LABELS,
  STATUS_LABELS,
  normalizeCode,
  formatRupees,
  formatDay,
  dateKey,
  parseDateKey,
  listNames,
  discountLabel,
  scopeLabel,
  limitsLabel,
  validityLabel,
  couponStatus,
  computeDiscount,
  checkCoupon,
  shapeOffer,
  validateCouponInput
};
