const mongoose = require('mongoose');
const { DateTime } = require('luxon');
const Coupon = require('../models/couponModel');
const CouponRedemption = require('../models/couponRedemptionModel');
const Product = require('../models/productModel');
const User = require('../models/userModel');
const { requireAuth } = require('../utils/requireAuth');
const { requireAdmin } = require('../utils/requireAdmin');
const { IST_ZONE, todayCalendarDateUTC } = require('../utils/dateUtils');
const { LUNCH_DINNER_VALUES, loadAllPlans, findPlanByName, quotePlan } = require('../utils/planCatalog');
const { priceLines, roundMoney } = require('../utils/alacarteRules');
const { evaluateCoupon, listOffers } = require('../utils/couponService');
const { logCreated, logDeleted, logUpdated, logActiveChange } = require('../utils/catalogLog');
const rules = require('../utils/couponRules');

const STATUS_TABS = ['active', 'scheduled', 'paused', 'ended'];
const REDEMPTION_LIMIT = 500;
const SEARCH_LIMIT = 20;

const serverError = (res, label, error) => {
  console.error(`Error ${label}:`, error);
  res.status(500).json({ message: 'Internal Server Error', error: error.message });
};

const escapeRegex = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const tabOf = (status) => (status === 'expired' || status === 'used_up' ? 'ended' : status);

const pricingContext = async (body = {}) => {
  if (body.kind === 'alacarte') {
    const requested = Array.isArray(body.items) ? body.items : [];
    const ids = requested.map((entry) => entry && entry.productId).filter((id) => mongoose.Types.ObjectId.isValid(id));
    const products = await Product.find({ _id: { $in: ids } });
    const priced = priceLines(products, requested);
    if (priced.problems.length > 0) return { error: priced.problems[0] };
    return { kind: 'alacarte', planName: '', amount: priced.subtotal };
  }
  const plan = await findPlanByName(body.plan, { activeOnly: true });
  if (!plan) return { error: 'That plan is not available.' };
  if (!LUNCH_DINNER_VALUES.includes(body.lunchDinner)) return { error: 'Choose lunch, dinner or both.' };
  return { kind: 'plan', planName: plan.name, amount: quotePlan(plan, body.lunchDinner).price };
};

const checkCode = async (req, res) => {
  try {
    const user = await requireAuth(req, res);
    if (!user) return;
    const context = await pricingContext(req.body);
    if (context.error) return res.status(400).json({ message: context.error });

    const result = await evaluateCoupon({ user, code: req.body.code, ...context });
    if (result.error) return res.status(400).json({ message: result.error });

    res.json({
      code: result.coupon.code,
      headline: rules.discountLabel(result.coupon),
      description: result.coupon.title || '',
      discount: result.discount,
      amount: context.amount,
      payable: roundMoney(context.amount - result.discount)
    });
  } catch (error) {
    serverError(res, 'checking a coupon', error);
  }
};

const getOffers = async (req, res) => {
  try {
    const user = await requireAuth(req, res);
    if (!user) return;
    const context = await pricingContext(req.body);
    if (context.error) return res.json({ offers: [] });
    res.json({ offers: await listOffers({ user, ...context }) });
  } catch (error) {
    serverError(res, 'loading offers', error);
  }
};

const usageStats = async (couponIds) => {
  const rows = await CouponRedemption.aggregate([
    { $match: { couponId: { $in: couponIds }, status: 'used' } },
    {
      $group: {
        _id: '$couponId',
        uses: { $sum: 1 },
        discountGiven: { $sum: '$discount' },
        sales: { $sum: '$paid' },
        newCustomers: { $sum: { $cond: ['$newCustomer', 1, 0] } }
      }
    }
  ]);
  return new Map(rows.map((row) => [String(row._id), row]));
};

const emptyStats = { uses: 0, discountGiven: 0, sales: 0, newCustomers: 0 };

const shapeCoupon = (coupon, stats, today) => {
  const usage = stats || emptyStats;
  const status = rules.couponStatus(coupon, today, usage.uses);
  return {
    _id: coupon._id,
    code: coupon.code,
    title: coupon.title || '',
    discountType: coupon.discountType,
    value: coupon.value,
    maxDiscount: coupon.maxDiscount,
    minOrder: coupon.minOrder || 0,
    planScope: coupon.planScope,
    planNames: coupon.planNames || [],
    alacarte: Boolean(coupon.alacarte),
    audience: coupon.audience,
    customerIds: (coupon.customerIds || []).map(String),
    totalLimit: coupon.totalLimit,
    perCustomerLimit: coupon.perCustomerLimit,
    startDate: rules.dateKey(coupon.startDate),
    endDate: rules.dateKey(coupon.endDate),
    showInOffers: Boolean(coupon.showInOffers),
    isActive: Boolean(coupon.isActive),
    status,
    statusLabel: rules.STATUS_LABELS[status],
    discountLabel: rules.discountLabel(coupon),
    scopeLabel: rules.scopeLabel(coupon),
    audienceLabel: rules.AUDIENCE_LABELS[coupon.audience],
    limitsLabel: rules.limitsLabel(coupon),
    validityLabel: rules.validityLabel(coupon),
    uses: usage.uses,
    usesLeft: coupon.totalLimit ? Math.max(0, coupon.totalLimit - usage.uses) : null,
    discountGiven: roundMoney(usage.discountGiven),
    sales: roundMoney(usage.sales),
    newCustomers: usage.newCustomers,
    createdAt: coupon.createdAt
  };
};

const monthSummary = async () => {
  const monthStart = DateTime.now().setZone(IST_ZONE).startOf('month').toJSDate();
  const [row] = await CouponRedemption.aggregate([
    { $match: { status: 'used', usedAt: { $gte: monthStart } } },
    { $group: { _id: null, uses: { $sum: 1 }, discount: { $sum: '$discount' }, sales: { $sum: '$paid' } } }
  ]);
  return { uses: row ? row.uses : 0, discount: row ? roundMoney(row.discount) : 0, sales: row ? roundMoney(row.sales) : 0 };
};

const listCoupons = async (req, res) => {
  try {
    const admin = await requireAdmin(req, res);
    if (!admin) return;

    const today = todayCalendarDateUTC();
    const coupons = await Coupon.find().sort({ createdAt: -1 }).lean();
    const stats = await usageStats(coupons.map((coupon) => coupon._id));
    const shaped = coupons.map((coupon) => shapeCoupon(coupon, stats.get(String(coupon._id)), today));

    const counts = { all: shaped.length, active: 0, scheduled: 0, paused: 0, ended: 0 };
    shaped.forEach((coupon) => {
      counts[tabOf(coupon.status)] += 1;
    });

    const tab = STATUS_TABS.includes(req.query.status) ? req.query.status : 'all';
    const search = typeof req.query.search === 'string' ? req.query.search.trim().slice(0, 40) : '';
    const pattern = search ? new RegExp(escapeRegex(search), 'i') : null;
    const filtered = shaped.filter(
      (coupon) => (tab === 'all' || tabOf(coupon.status) === tab) && (!pattern || pattern.test(coupon.code) || pattern.test(coupon.title))
    );

    res.json({ coupons: filtered, counts, summary: { activeCount: counts.active, ...(await monthSummary()) } });
  } catch (error) {
    serverError(res, 'listing coupons', error);
  }
};

const customerSummaries = async (ids) => {
  if (!ids || ids.length === 0) return [];
  const users = await User.find({ _id: { $in: ids } }, 'firstName lastName mobile email').lean();
  return users.map((user) => ({
    _id: String(user._id),
    name: `${user.firstName || ''} ${user.lastName || ''}`.trim() || 'Customer',
    mobile: user.mobile || '',
    email: user.email || ''
  }));
};

const findCouponOr404 = async (req, res) => {
  if (!mongoose.Types.ObjectId.isValid(req.params.couponId)) {
    res.status(404).json({ message: 'Coupon not found.' });
    return null;
  }
  const coupon = await Coupon.findById(req.params.couponId);
  if (!coupon) res.status(404).json({ message: 'Coupon not found.' });
  return coupon;
};

const getCoupon = async (req, res) => {
  try {
    const admin = await requireAdmin(req, res);
    if (!admin) return;
    const coupon = await findCouponOr404(req, res);
    if (!coupon) return;

    const [stats, customers, redemptions] = await Promise.all([
      usageStats([coupon._id]),
      customerSummaries(coupon.customerIds),
      CouponRedemption.find({ couponId: coupon._id, status: 'used' }).sort({ usedAt: -1 }).limit(REDEMPTION_LIMIT).lean()
    ]);

    res.json({
      coupon: shapeCoupon(coupon.toObject(), stats.get(String(coupon._id)), todayCalendarDateUTC()),
      customers,
      redemptions: redemptions.map((entry) => ({
        _id: entry._id,
        usedAt: entry.usedAt,
        customerName: entry.customerName,
        mobile: entry.mobile,
        userId: entry.userId,
        kind: entry.kind,
        itemLabel: entry.itemLabel,
        listPrice: entry.listPrice,
        discount: entry.discount,
        paid: entry.paid,
        newCustomer: Boolean(entry.newCustomer)
      }))
    });
  } catch (error) {
    serverError(res, 'loading a coupon', error);
  }
};

const inputOf = (coupon) => ({
  ...coupon,
  startDate: rules.dateKey(coupon.startDate),
  endDate: rules.dateKey(coupon.endDate),
  customerIds: (coupon.customerIds || []).map(String)
});

const resolveReferences = async (value) => {
  if (value.planScope === 'some') {
    const plans = await loadAllPlans();
    const names = [];
    for (const wanted of value.planNames) {
      const match = plans.find((plan) => plan.name.toLowerCase() === wanted.toLowerCase());
      if (!match) return { error: `There is no plan called "${wanted}".` };
      if (!names.includes(match.name)) names.push(match.name);
    }
    value.planNames = names;
  }
  if (value.audience === 'selected') {
    const found = await User.countDocuments({ _id: { $in: value.customerIds } });
    if (found !== value.customerIds.length) return { error: 'One of the selected customers no longer exists. Remove them and try again.' };
  }
  return { value };
};

const createCoupon = async (req, res) => {
  try {
    const admin = await requireAdmin(req, res);
    if (!admin) return;

    const checked = rules.validateCouponInput(req.body);
    if (checked.error) return res.status(400).json({ message: checked.error });
    const resolved = await resolveReferences(checked.value);
    if (resolved.error) return res.status(400).json({ message: resolved.error });
    if (await Coupon.exists({ code: resolved.value.code })) {
      return res.status(400).json({ message: 'A coupon with this code already exists.' });
    }

    const coupon = await Coupon.create({ ...resolved.value, createdBy: admin._id });
    await logCreated(admin, 'coupon', coupon);
    res.status(201).json(shapeCoupon(coupon.toObject(), null, todayCalendarDateUTC()));
  } catch (error) {
    if (error.code === 11000) return res.status(400).json({ message: 'A coupon with this code already exists.' });
    serverError(res, 'creating a coupon', error);
  }
};

const updateCoupon = async (req, res) => {
  try {
    const admin = await requireAdmin(req, res);
    if (!admin) return;
    const coupon = await findCouponOr404(req, res);
    if (!coupon) return;

    const before = coupon.toObject();
    const checked = rules.validateCouponInput({ ...inputOf(before), ...req.body });
    if (checked.error) return res.status(400).json({ message: checked.error });
    const resolved = await resolveReferences(checked.value);
    if (resolved.error) return res.status(400).json({ message: resolved.error });

    const next = resolved.value;
    if (next.code !== coupon.code) {
      if (await CouponRedemption.exists({ couponId: coupon._id, status: 'used' })) {
        return res.status(400).json({ message: "Customers have used this code, so it can't be renamed. Duplicate it with a new code instead." });
      }
      if (await Coupon.exists({ code: next.code, _id: { $ne: coupon._id } })) {
        return res.status(400).json({ message: 'A coupon with this code already exists.' });
      }
    }

    Object.assign(coupon, next);
    await coupon.save();
    await logUpdated(admin, 'coupon', before, coupon);

    const stats = await usageStats([coupon._id]);
    res.json(shapeCoupon(coupon.toObject(), stats.get(String(coupon._id)), todayCalendarDateUTC()));
  } catch (error) {
    if (error.code === 11000) return res.status(400).json({ message: 'A coupon with this code already exists.' });
    serverError(res, 'updating a coupon', error);
  }
};

const setCouponActive = async (req, res) => {
  try {
    const admin = await requireAdmin(req, res);
    if (!admin) return;
    if (typeof req.body.isActive !== 'boolean') return res.status(400).json({ message: 'isActive must be true or false.' });
    const coupon = await findCouponOr404(req, res);
    if (!coupon) return;

    const before = coupon.toObject();
    coupon.isActive = req.body.isActive;
    await coupon.save();
    await logActiveChange(admin, 'coupon', before, coupon);

    const stats = await usageStats([coupon._id]);
    res.json(shapeCoupon(coupon.toObject(), stats.get(String(coupon._id)), todayCalendarDateUTC()));
  } catch (error) {
    serverError(res, 'changing a coupon', error);
  }
};

const deleteCoupon = async (req, res) => {
  try {
    const admin = await requireAdmin(req, res);
    if (!admin) return;
    const coupon = await findCouponOr404(req, res);
    if (!coupon) return;

    if (await CouponRedemption.exists({ couponId: coupon._id, status: 'used' })) {
      return res.status(409).json({ message: "Customers have used this code, so it can't be deleted. Pause it instead." });
    }
    await CouponRedemption.deleteMany({ couponId: coupon._id });
    await coupon.deleteOne();
    await logDeleted(admin, 'coupon', coupon);
    res.json({ message: 'Coupon deleted.' });
  } catch (error) {
    serverError(res, 'deleting a coupon', error);
  }
};

const searchCustomers = async (req, res) => {
  try {
    const admin = await requireAdmin(req, res);
    if (!admin) return;

    const query = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 40) : '';
    if (query.length < 2) return res.json([]);
    const pattern = new RegExp(escapeRegex(query), 'i');
    const users = await User.find(
      { role: 'user', $or: [{ firstName: pattern }, { lastName: pattern }, { mobile: pattern }, { email: pattern }] },
      'firstName lastName mobile email'
    )
      .sort({ firstName: 1 })
      .limit(SEARCH_LIMIT)
      .lean();
    res.json(
      users.map((user) => ({
        _id: String(user._id),
        name: `${user.firstName || ''} ${user.lastName || ''}`.trim() || 'Customer',
        mobile: user.mobile || '',
        email: user.email || ''
      }))
    );
  } catch (error) {
    serverError(res, 'searching customers', error);
  }
};

module.exports = {
  checkCode,
  getOffers,
  listCoupons,
  getCoupon,
  createCoupon,
  updateCoupon,
  setCouponActive,
  deleteCoupon,
  searchCustomers
};
