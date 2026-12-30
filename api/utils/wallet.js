const mongoose = require('mongoose');
const WalletTransaction = require('../models/walletTransactionModel');

const HOLD_MINUTES = 30;
const MAX_ADJUSTMENT = 100000;

const round2 = (value) => Math.round((Number(value) || 0) * 100) / 100;

const toObjectId = (value) => (value instanceof mongoose.Types.ObjectId ? value : mongoose.Types.ObjectId(String(value)));

const countedFilter = (userId) => ({ userId: toObjectId(userId), status: 'posted' });

const walletBalance = async (userId) => {
  const [row] = await WalletTransaction.aggregate([
    { $match: countedFilter(userId) },
    { $group: { _id: null, total: { $sum: '$amount' } } }
  ]);
  return round2(row ? row.total : 0);
};

const walletHistory = (userId, limit = 50, { forCustomer = false } = {}) =>
  WalletTransaction.find({
    userId: toObjectId(userId),
    status: 'posted',
    ...(forCustomer ? { kind: { $nin: WalletTransaction.HIDDEN_FROM_CUSTOMER } } : {})
  })
    .sort({ createdAt: -1, _id: -1 })
    .limit(limit)
    .lean();

const postTransaction = ({ userId, amount, kind, note = '', ...refs }) =>
  WalletTransaction.create({ userId, amount: round2(amount), kind, status: 'posted', note: String(note).slice(0, 200), ...refs });

const releaseUserHolds = (userId) =>
  WalletTransaction.updateMany({ userId: toObjectId(userId), status: 'held' }, { $set: { status: 'released' } });

const walletUseFor = (available, payable) => {
  const room = round2(payable - 1);
  if (available <= 0 || room <= 0) return 0;
  return round2(Math.min(available, room));
};

const reserveWallet = ({ userId, amount, orderId, note }) =>
  WalletTransaction.create({
    userId,
    amount: -round2(amount),
    kind: 'purchase',
    status: 'held',
    note: String(note || '').slice(0, 200),
    orderId,
    expiresAt: new Date(Date.now() + HOLD_MINUTES * 60 * 1000)
  });

const captureWallet = async (orderId, { subscriptionId } = {}) => {
  if (!orderId) return null;
  try {
    return await WalletTransaction.findOneAndUpdate(
      { orderId, status: { $in: ['held', 'released'] }, kind: 'purchase' },
      { $set: { status: 'posted', subscriptionId: subscriptionId || null, expiresAt: null } },
      { new: true }
    );
  } catch (error) {
    console.error(`Could not record the wallet use for order ${orderId}:`, error.message);
    return null;
  }
};

const refundWalletUse = async (subscription) => {
  const used = round2(subscription && subscription.walletUsed);
  if (used <= 0) return null;
  const already = await WalletTransaction.exists({ subscriptionId: subscription._id, kind: 'refund' });
  if (already) return null;
  return postTransaction({
    userId: subscription.userId,
    amount: used,
    kind: 'refund',
    note: `Returned from your refunded ${subscription.plan}`,
    subscriptionId: subscription._id
  });
};

const PAYOUT_METHODS = ['UPI', 'Bank Transfer', 'Cash'];

const payableBalance = async (userId) => {
  const [row] = await WalletTransaction.aggregate([
    { $match: { userId: toObjectId(userId), $or: [{ status: 'posted' }, { status: 'held', expiresAt: { $gt: new Date() } }] } },
    { $group: { _id: null, total: { $sum: '$amount' } } }
  ]);
  return round2(row ? row.total : 0);
};

const cleanPayout = ({ amount, paymentMethod, reference, reason }) => {
  const value = round2(amount);
  if (!Number.isFinite(value) || value <= 0 || value > MAX_ADJUSTMENT) {
    return { error: `Enter an amount above ₹0, up to ₹${MAX_ADJUSTMENT}.` };
  }
  if (!PAYOUT_METHODS.includes(paymentMethod)) return { error: `Choose how you paid: ${PAYOUT_METHODS.join(', ')}.` };
  const note = typeof reason === 'string' ? reason.trim().slice(0, 200) : '';
  if (!note) return { error: 'Add a reason for the payout. It goes in the Audit Log.' };
  return {
    value: {
      amount: value,
      paymentMethod,
      reference: typeof reference === 'string' ? reference.trim().slice(0, 60) : '',
      reason: note
    }
  };
};

const cleanAdjustment = ({ amount, reason }) => {
  const value = round2(amount);
  if (!Number.isFinite(value) || value === 0 || Math.abs(value) > MAX_ADJUSTMENT) {
    return { error: `Enter an amount between -₹${MAX_ADJUSTMENT} and ₹${MAX_ADJUSTMENT}, other than 0.` };
  }
  const note = typeof reason === 'string' ? reason.trim().slice(0, 200) : '';
  if (!note) return { error: 'Add a reason the customer will see.' };
  return { value: { amount: value, note } };
};

module.exports = {
  HOLD_MINUTES,
  round2,
  walletBalance,
  walletHistory,
  postTransaction,
  releaseUserHolds,
  walletUseFor,
  reserveWallet,
  captureWallet,
  refundWalletUse,
  cleanAdjustment,
  PAYOUT_METHODS,
  payableBalance,
  cleanPayout
};
