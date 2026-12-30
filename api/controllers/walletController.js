const mongoose = require('mongoose');
const User = require('../models/userModel');
const Referral = require('../models/referralModel');
const ReferralSettings = require('../models/referralSettingsModel');
const Subscription = require('../models/subscriptionModel');
const WalletTransaction = require('../models/walletTransactionModel');
const { requireAuth } = require('../utils/requireAuth');
const { requireAdmin } = require('../utils/requireAdmin');
const { nowIST } = require('../utils/dateUtils');
const { walletBalance, walletHistory, postTransaction, cleanAdjustment, round2 } = require('../utils/wallet');
const {
  getReferralSettings,
  cleanSettings,
  ensureReferralCode,
  findReferrerByCode,
  attachReferral
} = require('../utils/referrals');

const serverError = (res, label, error) => {
  console.error(`Error ${label}:`, error);
  res.status(500).json({ message: 'Something went wrong. Please try again.' });
};

const isObjectId = (value) => mongoose.Types.ObjectId.isValid(String(value || '')) && /^[a-f0-9]{24}$/i.test(String(value));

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

const getMyWallet = async (req, res) => {
  try {
    const user = await requireAuth(req, res);
    if (!user) return;
    const settings = await getReferralSettings();
    const [balance, history, referrals, ownReferral, hasPaidPlan] = await Promise.all([
      walletBalance(user._id),
      walletHistory(user._id, 50),
      Referral.find({ referrerId: user._id }).sort({ createdAt: -1 }).limit(50).populate('refereeId', 'firstName lastName').lean(),
      Referral.findOne({ refereeId: user._id }).lean(),
      Subscription.exists({ userId: user._id, $or: [{ orderId: { $nin: [null, ''] } }, { paymentId: { $nin: [null, ''] } }] })
    ]);
    const code = user.role === 'user' ? await ensureReferralCode(user) : '';
    const earned = history.filter((tx) => tx.kind === 'referral_reward').reduce((sum, tx) => sum + tx.amount, 0);
    res.json({
      balance,
      transactions: history.map(shapeTransaction),
      referral: {
        enabled: settings.enabled,
        code,
        referrerReward: settings.referrerReward,
        refereeReward: settings.refereeReward,
        minMeals: settings.minMeals,
        earned: round2(earned),
        canApplyCode: settings.enabled && !ownReferral && !hasPaidPlan && user.role === 'user',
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

const checkReferralCode = async (req, res) => {
  try {
    const settings = await getReferralSettings();
    if (!settings.enabled) return res.json({ valid: false, enabled: false });
    const referrer = await findReferrerByCode(req.query.code);
    res.json({ valid: Boolean(referrer), enabled: true, refereeReward: settings.refereeReward });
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
    const [outstanding, issued, used, counts] = await Promise.all([
      WalletTransaction.aggregate([{ $match: { status: 'posted' } }, { $group: { _id: null, total: { $sum: '$amount' } } }]),
      WalletTransaction.aggregate([
        { $match: { status: 'posted', amount: { $gt: 0 }, kind: { $in: ['referral_reward', 'referral_bonus', 'admin_adjust'] }, createdAt: { $gte: monthStart } } },
        { $group: { _id: null, total: { $sum: '$amount' } } }
      ]),
      WalletTransaction.aggregate([
        { $match: { status: 'posted', kind: 'purchase', createdAt: { $gte: monthStart } } },
        { $group: { _id: null, total: { $sum: '$amount' } } }
      ]),
      Referral.aggregate([{ $group: { _id: '$status', count: { $sum: 1 } } }])
    ]);
    const byStatus = Object.fromEntries(counts.map((row) => [row._id, row.count]));
    res.json({
      outstanding: round2(outstanding[0] ? outstanding[0].total : 0),
      issuedThisMonth: round2(issued[0] ? issued[0].total : 0),
      usedThisMonth: round2(Math.abs(used[0] ? used[0].total : 0)),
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
    const [balance, history, referredBy, referredCount] = await Promise.all([
      walletBalance(customer._id),
      walletHistory(customer._id, 100),
      Referral.findOne({ refereeId: customer._id }).populate('referrerId', 'firstName lastName').lean(),
      Referral.countDocuments({ referrerId: customer._id })
    ]);
    res.json({
      balance,
      transactions: history.map(shapeTransaction),
      referralCode: customer.referralCode || '',
      referredBy: referredBy && referredBy.referrerId ? `${referredBy.referrerId.firstName || ''} ${referredBy.referrerId.lastName || ''}`.trim() : '',
      referredCount
    });
  } catch (error) {
    serverError(res, "loading the customer's wallet", error);
  }
};

const adjustCustomerWallet = async (req, res) => {
  try {
    const admin = await requireAdmin(req, res);
    if (!admin) return;
    if (!isObjectId(req.params.userId)) return res.status(404).json({ message: 'Customer not found.' });
    const customer = await User.findById(req.params.userId, 'role').lean();
    if (!customer || customer.role !== 'user') return res.status(404).json({ message: 'Customer not found.' });
    const cleaned = cleanAdjustment(req.body || {});
    if (cleaned.error) return res.status(400).json({ message: cleaned.error });
    if (cleaned.value.amount < 0) {
      const balance = await walletBalance(customer._id);
      if (balance + cleaned.value.amount < 0) {
        return res.status(400).json({ message: `The customer only has ₹${balance} available, so you can remove up to that.` });
      }
    }
    await postTransaction({ userId: customer._id, amount: cleaned.value.amount, kind: 'admin_adjust', note: cleaned.value.note, adminId: admin._id });
    res.status(201).json({ balance: await walletBalance(customer._id) });
  } catch (error) {
    serverError(res, "adjusting the customer's wallet", error);
  }
};

module.exports = {
  getMyWallet,
  applyReferralCode,
  checkReferralCode,
  getSettings,
  updateSettings,
  listReferrals,
  walletSummary,
  getCustomerWallet,
  adjustCustomerWallet
};
