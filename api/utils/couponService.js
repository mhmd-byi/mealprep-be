const Coupon = require('../models/couponModel');
const CouponRedemption = require('../models/couponRedemptionModel');
const Subscription = require('../models/subscriptionModel');
const AlacarteOrder = require('../models/alacarteOrderModel');
const { todayCalendarDateUTC } = require('./dateUtils');
const { PAID_STATUSES } = require('./alacarteSales');
const rules = require('./couponRules');

const HOLD_MINUTES = 30;
const MAX_OFFERS = 50;

const holdCutoff = () => new Date(Date.now() - HOLD_MINUTES * 60 * 1000);

const customerHistory = async (userId) => {
  const [hasPlan, hasOrder] = await Promise.all([
    Subscription.exists({ userId }),
    AlacarteOrder.exists({ userId, status: { $in: PAID_STATUSES } })
  ]);
  return { hasBoughtPlan: Boolean(hasPlan), isNew: !hasPlan && !hasOrder };
};

const usageByCoupon = async (couponIds, userId) => {
  const rows = await CouponRedemption.aggregate([
    {
      $match: {
        couponId: { $in: couponIds },
        $or: [{ status: 'used' }, { status: 'pending', createdAt: { $gte: holdCutoff() } }]
      }
    },
    {
      $group: {
        _id: '$couponId',
        total: { $sum: { $cond: [{ $and: [{ $eq: ['$status', 'pending'] }, { $eq: ['$userId', userId] }] }, 0, 1] } },
        mine: { $sum: { $cond: [{ $and: [{ $eq: ['$status', 'used'] }, { $eq: ['$userId', userId] }] }, 1, 0] } }
      }
    }
  ]);
  return new Map(rows.map((row) => [String(row._id), { total: row.total, mine: row.mine }]));
};

const evaluateCoupon = async ({ user, code, kind, planName, amount }) => {
  const normalized = rules.normalizeCode(code);
  if (!normalized) return { error: 'Enter a coupon code.' };
  const coupon = await Coupon.findOne({ code: normalized }).lean();
  if (!coupon) return { error: "This code doesn't exist. Check it and try again." };

  const [history, usage] = await Promise.all([customerHistory(user._id), usageByCoupon([coupon._id], user._id)]);
  const result = rules.checkCoupon({
    coupon,
    kind,
    planName,
    amount,
    today: todayCalendarDateUTC(),
    userId: user._id,
    history,
    usage: usage.get(String(coupon._id)) || { total: 0, mine: 0 }
  });
  if (!result.ok) return { error: result.reason };
  return { coupon, discount: result.discount, newCustomer: history.isNew };
};

const listOffers = async ({ user, kind, planName, amount }) => {
  const today = todayCalendarDateUTC();
  const coupons = await Coupon.find({
    isActive: true,
    showInOffers: true,
    startDate: { $lte: today },
    $or: [{ endDate: null }, { endDate: { $gte: today } }]
  })
    .sort({ createdAt: -1 })
    .limit(MAX_OFFERS)
    .lean();

  const visible = coupons.filter((coupon) => coupon.audience !== 'selected' || (coupon.customerIds || []).some((id) => String(id) === String(user._id)));
  if (visible.length === 0) return [];

  const [history, usage] = await Promise.all([customerHistory(user._id), usageByCoupon(visible.map((coupon) => coupon._id), user._id)]);
  const offers = [];
  visible.forEach((coupon) => {
    const counts = usage.get(String(coupon._id)) || { total: 0, mine: 0 };
    if (coupon.totalLimit && counts.total >= coupon.totalLimit) return;
    const result = rules.checkCoupon({ coupon, kind, planName, amount, today, userId: user._id, history, usage: counts });
    offers.push(rules.shapeOffer(coupon, result));
  });
  return offers.sort((a, b) => Number(b.usable) - Number(a.usable) || b.saving - a.saving);
};

const takenCount = (couponId) =>
  CouponRedemption.countDocuments({
    couponId,
    $or: [{ status: 'used' }, { status: 'pending', createdAt: { $gte: holdCutoff() } }]
  });

const reserveCoupon = async ({ coupon, user, kind, itemLabel, listPrice, discount, paid, razorpayOrderId, newCustomer }) => {
  await CouponRedemption.updateMany({ couponId: coupon._id, userId: user._id, status: 'pending' }, { $set: { status: 'released' } });
  const record = await CouponRedemption.create({
    couponId: coupon._id,
    code: coupon.code,
    userId: user._id,
    customerName: `${user.firstName || ''} ${user.lastName || ''}`.trim(),
    mobile: user.mobile || '',
    kind,
    itemLabel,
    listPrice,
    discount,
    paid,
    newCustomer: Boolean(newCustomer),
    razorpayOrderId,
    status: 'pending'
  });
  if (coupon.totalLimit && (await takenCount(coupon._id)) > coupon.totalLimit) {
    await CouponRedemption.updateOne({ _id: record._id }, { $set: { status: 'released' } });
    return { error: 'This code has just been fully used.' };
  }
  return { record };
};

const markCouponUsed = async (razorpayOrderId, { refId, paymentId }) => {
  if (!razorpayOrderId) return null;
  try {
    return await CouponRedemption.findOneAndUpdate(
      { razorpayOrderId, status: { $ne: 'used' } },
      { $set: { status: 'used', refId: refId || null, paymentId: paymentId || '', usedAt: new Date() } },
      { new: true }
    );
  } catch (error) {
    console.error(`Could not record the coupon use for order ${razorpayOrderId}:`, error.message);
    return null;
  }
};

const releaseCoupon = (razorpayOrderId) =>
  CouponRedemption.updateOne({ razorpayOrderId, status: 'pending' }, { $set: { status: 'released' } }).catch((error) =>
    console.error(`Could not release the coupon hold for order ${razorpayOrderId}:`, error.message)
  );

module.exports = {
  HOLD_MINUTES,
  customerHistory,
  evaluateCoupon,
  listOffers,
  reserveCoupon,
  markCouponUsed,
  releaseCoupon
};
