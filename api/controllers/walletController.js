const mongoose = require('mongoose');
const User = require('../models/userModel');
const Referral = require('../models/referralModel');
const ReferralSettings = require('../models/referralSettingsModel');
const Subscription = require('../models/subscriptionModel');
const WalletTransaction = require('../models/walletTransactionModel');
const Expense = require('../models/expenseModel');
const ExpenseCategory = require('../models/expenseCategoryModel');
const SubscriptionAuditLog = require('../models/subscriptionAuditLogModel');
const TrainerProfile = require('../models/trainerProfileModel');
const { requireAuth } = require('../utils/requireAuth');
const { requireAdmin } = require('../utils/requireAdmin');
const { nowIST, parseCalendarDate, todayCalendarDateUTC, calendarDateKey } = require('../utils/dateUtils');
const {
  walletBalance,
  walletHistory,
  postTransaction,
  cleanAdjustment,
  cleanPayout,
  payableBalance,
  round2
} = require('../utils/wallet');
const {
  getReferralSettings,
  cleanSettings,
  ensureReferralCode,
  findReferrerByCode,
  attachReferral,
  canUseCode,
  trainerRateFor
} = require('../utils/referrals');
const { EMPTY_TOTALS, trainerTotals, trainerMembers, statementEntries, payoutNote } = require('../utils/trainers');
const { notifyTrainer } = require('../utils/trainerNotify');

const serverError = (res, label, error) => {
  console.error(`Error ${label}:`, error);
  res.status(500).json({ message: 'Something went wrong. Please try again.' });
};

const isObjectId = (value) => mongoose.Types.ObjectId.isValid(String(value || '')) && /^[a-f0-9]{24}$/i.test(String(value));

const PAYOUT_CATEGORY = 'Referral Payouts';

const fullName = (user) => (user ? `${user.firstName || ''} ${user.lastName || ''}`.trim() : '');

const shortName = (user) => {
  if (!user) return 'Customer';
  const last = String(user.lastName || '').trim();
  return `${String(user.firstName || '').trim()}${last ? ` ${last.charAt(0)}.` : ''}`.trim() || 'Customer';
};

const shapeTransaction = (tx) => ({
  _id: tx._id,
  amount: tx.amount,
  kind: tx.kind,
  note: tx.note,
  createdAt: tx.createdAt
});

const shapeTrainerTransaction = (tx) => ({
  ...shapeTransaction(tx),
  note: tx.kind === 'payout' ? payoutNote(tx) : tx.note,
  ...(tx.kind === 'commission' ? { planName: tx.planName, rate: tx.rate } : {})
});

const getMyWallet = async (req, res) => {
  try {
    const user = await requireAuth(req, res);
    if (!user) return;
    const settings = await getReferralSettings();
    const profile = user.role === 'user' ? await TrainerProfile.findOne({ userId: user._id }).lean() : null;
    const isTrainer = Boolean(profile && profile.active);
    const [balance, history, referrals, ownReferral, hasPaidPlan, anyTrainer] = await Promise.all([
      walletBalance(user._id),
      walletHistory(user._id, profile ? 100 : 50, { forCustomer: !profile }),
      Referral.find({ referrerId: user._id }).sort({ createdAt: -1 }).limit(50).populate('refereeId', 'firstName lastName').lean(),
      Referral.findOne({ refereeId: user._id }).lean(),
      Subscription.exists({ userId: user._id, $or: [{ orderId: { $nin: [null, ''] } }, { paymentId: { $nin: [null, ''] } }] }),
      settings.enabled ? Promise.resolve(true) : TrainerProfile.exists({ active: true })
    ]);
    const code = user.role === 'user' ? await ensureReferralCode(user) : '';
    const earned = history.filter((tx) => tx.kind === 'referral_reward').reduce((sum, tx) => sum + tx.amount, 0);
    let trainer = null;
    if (profile) {
      const [totals, members] = await Promise.all([trainerTotals([user._id]), trainerMembers(user._id)]);
      trainer = {
        active: profile.active,
        rate: trainerRateFor(profile, settings),
        months: settings.trainerMonths,
        gymName: profile.gymName || '',
        totals: totals.get(String(user._id)) || EMPTY_TOTALS,
        members
      };
    }
    res.json({
      balance,
      transactions: history.map(profile ? shapeTrainerTransaction : shapeTransaction),
      trainer,
      referral: {
        enabled: settings.enabled || isTrainer,
        code,
        referrerReward: settings.referrerReward,
        refereeReward: settings.refereeReward,
        minMeals: settings.minMeals,
        earned: round2(earned),
        canApplyCode: Boolean(anyTrainer) && !ownReferral && !hasPaidPlan && user.role === 'user',
        usedCode: ownReferral ? ownReferral.code : ''
      },
      referrals: referrals.map((item) => ({
        _id: item._id,
        name: shortName(item.refereeId),
        status: item.status,
        reward: item.referrerReward,
        note: item.note,
        joinedAt: item.createdAt,
        rewardedAt: item.rewardedAt
      }))
    });
  } catch (error) {
    serverError(res, 'loading the wallet', error);
  }
};

const applyReferralCode = async (req, res) => {
  try {
    const user = await requireAuth(req, res);
    if (!user) return;
    if (user.role !== 'user') return res.status(403).json({ message: 'Only customers can use referral codes.' });
    const result = await attachReferral({ referee: user, code: req.body && req.body.code });
    if (result.error) return res.status(400).json({ message: result.error });
    res.status(201).json({ message: `Code applied. You'll get your welcome credit after your first plan.`, code: result.referral.code });
  } catch (error) {
    serverError(res, 'applying a referral code', error);
  }
};

const getMyStatement = async (req, res) => {
  try {
    const user = await requireAuth(req, res);
    if (!user) return;
    if (!(await TrainerProfile.exists({ userId: user._id }))) return res.status(403).json({ message: 'Statements are only for trainers.' });
    const statement = await statementEntries(user._id, String(req.query.month || ''));
    if (!statement) return res.status(400).json({ message: 'Choose a month.' });
    res.json(statement);
  } catch (error) {
    serverError(res, 'loading the earnings statement', error);
  }
};

const checkReferralCode = async (req, res) => {
  try {
    const settings = await getReferralSettings();
    const referrer = await findReferrerByCode(req.query.code);
    const usable = await canUseCode(referrer, settings);
    if (!settings.enabled && !usable) return res.json({ valid: false, enabled: false });
    res.json({ valid: usable, enabled: true, refereeReward: settings.refereeReward });
  } catch (error) {
    serverError(res, 'checking a referral code', error);
  }
};

const getSettings = async (req, res) => {
  try {
    const admin = await requireAdmin(req, res);
    if (!admin) return;
    res.json(await getReferralSettings());
  } catch (error) {
    serverError(res, 'loading referral settings', error);
  }
};

const updateSettings = async (req, res) => {
  try {
    const admin = await requireAdmin(req, res);
    if (!admin) return;
    const cleaned = cleanSettings(req.body);
    if (cleaned.error) return res.status(400).json({ message: cleaned.error });
    await ReferralSettings.findOneAndUpdate({}, { $set: cleaned.value }, { upsert: true, new: true, setDefaultsOnInsert: true });
    res.json(await getReferralSettings());
  } catch (error) {
    serverError(res, 'saving referral settings', error);
  }
};

const listReferrals = async (req, res) => {
  try {
    const admin = await requireAdmin(req, res);
    if (!admin) return;
    const status = ['joined', 'rewarded', 'reversed'].includes(req.query.status) ? req.query.status : null;
    const referrals = await Referral.find(status ? { status } : {})
      .sort({ createdAt: -1 })
      .limit(500)
      .populate('referrerId', 'firstName lastName mobile')
      .populate('refereeId', 'firstName lastName mobile')
      .lean();
    res.json({
      referrals: referrals.map((item) => ({
        _id: item._id,
        code: item.code,
        status: item.status,
        referrer: item.referrerId
          ? { _id: item.referrerId._id, name: `${item.referrerId.firstName || ''} ${item.referrerId.lastName || ''}`.trim(), mobile: item.referrerId.mobile || '' }
          : null,
        referee: item.refereeId
          ? { _id: item.refereeId._id, name: `${item.refereeId.firstName || ''} ${item.refereeId.lastName || ''}`.trim(), mobile: item.refereeId.mobile || '' }
          : null,
        referrerReward: item.referrerReward,
        refereeReward: item.refereeReward,
        note: item.note,
        joinedAt: item.createdAt,
        rewardedAt: item.rewardedAt
      }))
    });
  } catch (error) {
    serverError(res, 'listing referrals', error);
  }
};

const walletSummary = async (req, res) => {
  try {
    const admin = await requireAdmin(req, res);
    if (!admin) return;
    const monthStart = nowIST().startOf('month').toJSDate();
    const [outstanding, issued, used, counts, paidOut] = await Promise.all([
      WalletTransaction.aggregate([{ $match: { status: 'posted' } }, { $group: { _id: null, total: { $sum: '$amount' } } }]),
      WalletTransaction.aggregate([
        { $match: { status: 'posted', amount: { $gt: 0 }, kind: { $in: ['referral_reward', 'referral_bonus', 'admin_adjust', 'commission'] }, createdAt: { $gte: monthStart } } },
        { $group: { _id: null, total: { $sum: '$amount' } } }
      ]),
      WalletTransaction.aggregate([
        { $match: { status: 'posted', kind: 'purchase', createdAt: { $gte: monthStart } } },
        { $group: { _id: null, total: { $sum: '$amount' } } }
      ]),
      Referral.aggregate([{ $group: { _id: '$status', count: { $sum: 1 } } }]),
      WalletTransaction.aggregate([
        { $match: { status: 'posted', kind: 'payout', createdAt: { $gte: monthStart } } },
        { $group: { _id: null, total: { $sum: '$amount' } } }
      ])
    ]);
    const byStatus = Object.fromEntries(counts.map((row) => [row._id, row.count]));
    res.json({
      outstanding: round2(outstanding[0] ? outstanding[0].total : 0),
      issuedThisMonth: round2(issued[0] ? issued[0].total : 0),
      usedThisMonth: round2(Math.abs(used[0] ? used[0].total : 0)),
      paidOutThisMonth: round2(Math.abs(paidOut[0] ? paidOut[0].total : 0)),
      referrals: { joined: byStatus.joined || 0, rewarded: byStatus.rewarded || 0, reversed: byStatus.reversed || 0 }
    });
  } catch (error) {
    serverError(res, 'loading the wallet summary', error);
  }
};

const getCustomerWallet = async (req, res) => {
  try {
    const admin = await requireAdmin(req, res);
    if (!admin) return;
    if (!isObjectId(req.params.userId)) return res.status(404).json({ message: 'Customer not found.' });
    const customer = await User.findById(req.params.userId, 'firstName lastName role referralCode').lean();
    if (!customer) return res.status(404).json({ message: 'Customer not found.' });
    const [balance, available, history, referredBy, referredCount] = await Promise.all([
      walletBalance(customer._id),
      payableBalance(customer._id),
      walletHistory(customer._id, 100),
      Referral.findOne({ refereeId: customer._id }).populate('referrerId', 'firstName lastName').lean(),
      Referral.countDocuments({ referrerId: customer._id })
    ]);
    res.json({
      balance,
      available,
      name: fullName(customer),
      transactions: history.map(shapeTransaction),
      referralCode: customer.referralCode || '',
      referredBy: referredBy && referredBy.referrerId ? `${referredBy.referrerId.firstName || ''} ${referredBy.referrerId.lastName || ''}`.trim() : '',
      referredCount
    });
  } catch (error) {
    serverError(res, "loading the customer's wallet", error);
  }
};

const adminIdentity = (admin) => ({
  actor: 'admin',
  adminId: admin._id,
  adminName: fullName(admin) || admin.email || 'Admin',
  adminEmail: admin.email || 'unknown'
});

const writeWalletLog = ({ admin, customer, action, reason, before, after }) =>
  SubscriptionAuditLog.create({
    ...adminIdentity(admin),
    userId: customer._id,
    customerName: fullName(customer),
    customerEmail: customer.email || '',
    customerMobile: customer.mobile || '',
    action,
    reason,
    before,
    after
  });

const CUSTOMER_FIELDS = 'firstName lastName mobile email role';

const adjustCustomerWallet = async (req, res) => {
  try {
    const admin = await requireAdmin(req, res);
    if (!admin) return;
    if (!isObjectId(req.params.userId)) return res.status(404).json({ message: 'Customer not found.' });
    const customer = await User.findById(req.params.userId, CUSTOMER_FIELDS).lean();
    if (!customer || customer.role !== 'user') return res.status(404).json({ message: 'Customer not found.' });
    const cleaned = cleanAdjustment(req.body || {});
    if (cleaned.error) return res.status(400).json({ message: cleaned.error });
    const { amount, note } = cleaned.value;
    const balance = await walletBalance(customer._id);
    if (amount < 0 && balance + amount < 0) {
      return res.status(400).json({ message: `The customer only has ₹${balance} available, so you can remove up to that.` });
    }
    const tx = await postTransaction({ userId: customer._id, amount, kind: 'admin_adjust', note, adminId: admin._id, adminName: fullName(admin) });
    try {
      await writeWalletLog({
        admin,
        customer,
        action: 'wallet_adjust',
        reason: note,
        before: { balance },
        after: { balance: round2(balance + amount), amount, transactionId: tx._id }
      });
    } catch (error) {
      await WalletTransaction.deleteOne({ _id: tx._id });
      throw error;
    }
    res.status(201).json({ balance: await walletBalance(customer._id) });
  } catch (error) {
    serverError(res, "adjusting the customer's wallet", error);
  }
};

const ensurePayoutCategory = async () => {
  try {
    await ExpenseCategory.updateOne({ name: PAYOUT_CATEGORY }, { $setOnInsert: { color: '#7C3AED', subcategories: [] } }, { upsert: true });
  } catch (error) {
    if (error.code !== 11000) throw error;
  }
};

const payoutCustomerWallet = async (req, res) => {
  try {
    const admin = await requireAdmin(req, res);
    if (!admin) return;
    if (!isObjectId(req.params.userId)) return res.status(404).json({ message: 'Customer not found.' });
    const customer = await User.findById(req.params.userId, CUSTOMER_FIELDS).lean();
    if (!customer || customer.role !== 'user') return res.status(404).json({ message: 'Customer not found.' });
    const body = req.body || {};
    const cleaned = cleanPayout(body);
    if (cleaned.error) return res.status(400).json({ message: cleaned.error });
    const today = todayCalendarDateUTC();
    const paidOn = body.date ? parseCalendarDate(body.date) : today;
    if (Number.isNaN(paidOn.getTime())) return res.status(400).json({ message: 'Choose a valid payment date.' });
    if (paidOn > today) return res.status(400).json({ message: "The payment date can't be in the future." });
    const [available, balance] = await Promise.all([payableBalance(customer._id), walletBalance(customer._id)]);
    const { amount, paymentMethod, reference, reason } = cleaned.value;
    if (amount > available) {
      return res.status(400).json({
        message: available > 0 ? `The customer only has ₹${available} available, so you can pay out up to that.` : 'The customer has no wallet credit to pay out.'
      });
    }
    let expense = null;
    if (body.addToExpenses !== false) {
      await ensurePayoutCategory();
      expense = await Expense.create({
        date: paidOn,
        category: PAYOUT_CATEGORY,
        subcategory: '',
        amount,
        description: `Wallet payout to ${fullName(customer) || 'customer'}${customer.mobile ? ` (${customer.mobile})` : ''}${reference ? ` · Ref ${reference}` : ''}`,
        paymentMethod
      });
    }
    let tx = null;
    try {
      tx = await postTransaction({
        userId: customer._id,
        amount: -amount,
        kind: 'payout',
        note: reason,
        adminId: admin._id,
        adminName: fullName(admin),
        paymentMethod,
        reference,
        paidOn,
        expenseId: expense ? expense._id : null
      });
      await writeWalletLog({
        admin,
        customer,
        action: 'wallet_payout',
        reason,
        before: { balance },
        after: {
          balance: round2(balance - amount),
          amount,
          paymentMethod,
          reference,
          paidOn: calendarDateKey(paidOn),
          inExpenses: Boolean(expense),
          transactionId: tx._id
        }
      });
    } catch (error) {
      if (tx) await WalletTransaction.deleteOne({ _id: tx._id });
      if (expense) await Expense.deleteOne({ _id: expense._id });
      throw error;
    }
    if (await TrainerProfile.exists({ userId: customer._id })) {
      await notifyTrainer(customer._id, {
        title: `₹${amount.toLocaleString('en-IN')} paid to you`,
        body: `Sent by ${paymentMethod}${reference ? ` (ref ${reference})` : ''}. See My Earnings for details.`,
        dedupeKey: `payout:${tx._id}`
      });
    }
    res.status(201).json({ balance: await walletBalance(customer._id), inExpenses: Boolean(expense) });
  } catch (error) {
    serverError(res, "paying out the customer's wallet", error);
  }
};

const listPayouts = async (req, res) => {
  try {
    const admin = await requireAdmin(req, res);
    if (!admin) return;
    const payouts = await WalletTransaction.find({ kind: 'payout', status: { $in: ['posted', 'undone'] } })
      .sort({ createdAt: -1 })
      .limit(200)
      .populate('userId', 'firstName lastName mobile')
      .populate({ path: 'adminId', model: 'Users', select: 'firstName lastName' })
      .lean();
    res.json({
      payouts: payouts.map((tx) => ({
        _id: tx._id,
        customer: tx.userId ? { _id: tx.userId._id, name: fullName(tx.userId) || 'Customer', mobile: tx.userId.mobile || '' } : null,
        amount: round2(Math.abs(tx.amount)),
        paymentMethod: tx.paymentMethod,
        reference: tx.reference,
        reason: tx.note,
        paidOn: tx.paidOn ? calendarDateKey(tx.paidOn) : null,
        createdAt: tx.createdAt,
        paidBy: tx.adminName || fullName(tx.adminId) || 'Admin',
        inExpenses: Boolean(tx.expenseId),
        status: tx.status,
        undoneAt: tx.undoneAt,
        undoneBy: tx.undoneByName,
        undoReason: tx.undoReason
      }))
    });
  } catch (error) {
    serverError(res, 'listing wallet payouts', error);
  }
};

const undoPayout = async (req, res) => {
  try {
    const admin = await requireAdmin(req, res);
    if (!admin) return;
    if (!isObjectId(req.params.id)) return res.status(404).json({ message: 'Payout not found.' });
    const reason = req.body && typeof req.body.reason === 'string' ? req.body.reason.trim().slice(0, 200) : '';
    if (!reason) return res.status(400).json({ message: 'Add a reason for undoing this payout. It goes in the Audit Log.' });
    const payout = await WalletTransaction.findOneAndUpdate(
      { _id: req.params.id, kind: 'payout', status: 'posted' },
      { $set: { status: 'undone', undoneAt: new Date(), undoneById: admin._id, undoneByName: fullName(admin) || 'Admin', undoReason: reason } },
      { new: true }
    ).lean();
    if (!payout) {
      const existing = await WalletTransaction.findOne({ _id: req.params.id, kind: 'payout' }).lean();
      return existing
        ? res.status(409).json({ message: 'This payout has already been undone.' })
        : res.status(404).json({ message: 'Payout not found.' });
    }
    const balance = await walletBalance(payout.userId);
    try {
      const customer = (await User.findById(payout.userId, CUSTOMER_FIELDS).lean()) || { _id: payout.userId };
      await writeWalletLog({
        admin,
        customer,
        action: 'wallet_payout_undo',
        reason,
        before: { balance: round2(balance + payout.amount) },
        after: {
          balance,
          amount: round2(Math.abs(payout.amount)),
          paymentMethod: payout.paymentMethod,
          reference: payout.reference,
          paidOn: payout.paidOn ? calendarDateKey(payout.paidOn) : null,
          expenseRemoved: Boolean(payout.expenseId),
          transactionId: payout._id
        }
      });
    } catch (error) {
      await WalletTransaction.updateOne(
        { _id: payout._id },
        { $set: { status: 'posted', undoneAt: null, undoneById: null, undoneByName: '', undoReason: '' } }
      );
      throw error;
    }
    if (payout.expenseId) await Expense.deleteOne({ _id: payout.expenseId });
    res.json({ balance });
  } catch (error) {
    serverError(res, 'undoing a wallet payout', error);
  }
};

const listWalletBalances = async (req, res) => {
  try {
    const admin = await requireAdmin(req, res);
    if (!admin) return;
    const rows = await WalletTransaction.aggregate([
      { $match: { status: 'posted' } },
      {
        $group: {
          _id: '$userId',
          balance: { $sum: '$amount' },
          earned: { $sum: { $cond: [{ $eq: ['$kind', 'referral_reward'] }, '$amount', 0] } },
          used: { $sum: { $cond: [{ $eq: ['$kind', 'purchase'] }, '$amount', 0] } },
          paidOut: { $sum: { $cond: [{ $eq: ['$kind', 'payout'] }, '$amount', 0] } },
          lastUsedAt: { $max: { $cond: [{ $eq: ['$kind', 'purchase'] }, '$createdAt', null] } },
          lastCreditAt: { $max: { $cond: [{ $gt: ['$amount', 0] }, '$createdAt', null] } }
        }
      },
      { $match: { balance: { $gte: 0.01 } } },
      { $sort: { balance: -1, _id: 1 } },
      { $limit: 500 },
      { $lookup: { from: User.collection.name, localField: '_id', foreignField: '_id', as: 'user' } },
      { $unwind: '$user' },
      { $match: { 'user.role': 'user' } }
    ]);
    const ids = rows.map((row) => row._id);
    const [activeIds, rewardCounts] = ids.length
      ? await Promise.all([
          Subscription.distinct('userId', { userId: { $in: ids }, status: { $in: ['active', 'queued'] } }),
          Referral.aggregate([{ $match: { referrerId: { $in: ids }, status: 'rewarded' } }, { $group: { _id: '$referrerId', count: { $sum: 1 } } }])
        ])
      : [[], []];
    const active = new Set(activeIds.map(String));
    const rewarded = Object.fromEntries(rewardCounts.map((row) => [String(row._id), row.count]));
    res.json({
      customers: rows.map((row) => ({
        _id: row._id,
        name: fullName(row.user) || 'Customer',
        mobile: row.user.mobile || '',
        balance: round2(row.balance),
        earned: round2(row.earned),
        used: round2(Math.abs(row.used)),
        paidOut: round2(Math.abs(row.paidOut)),
        friendsRewarded: rewarded[String(row._id)] || 0,
        hasActivePlan: active.has(String(row._id)),
        lastUsedAt: row.lastUsedAt || null,
        lastCreditAt: row.lastCreditAt || null
      }))
    });
  } catch (error) {
    serverError(res, 'listing wallet balances', error);
  }
};

module.exports = {
  getMyWallet,
  getMyStatement,
  applyReferralCode,
  checkReferralCode,
  getSettings,
  updateSettings,
  listReferrals,
  walletSummary,
  getCustomerWallet,
  adjustCustomerWallet,
  payoutCustomerWallet,
  listPayouts,
  undoPayout,
  listWalletBalances
};
