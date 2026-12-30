const crypto = require('crypto');
const User = require('../models/userModel');
const Referral = require('../models/referralModel');
const ReferralSettings = require('../models/referralSettingsModel');
const Subscription = require('../models/subscriptionModel');
const WalletTransaction = require('../models/walletTransactionModel');
const { nowIST } = require('./dateUtils');
const { postTransaction, round2 } = require('./wallet');

const DEFAULT_SETTINGS = { enabled: false, referrerReward: 300, refereeReward: 200, minMeals: 6, monthlyCap: 10 };
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const MAX_REWARD = 10000;

const shapeSettings = (doc) => ({
  enabled: Boolean(doc && doc.enabled),
  referrerReward: round2(doc && doc.referrerReward !== undefined ? doc.referrerReward : DEFAULT_SETTINGS.referrerReward),
  refereeReward: round2(doc && doc.refereeReward !== undefined ? doc.refereeReward : DEFAULT_SETTINGS.refereeReward),
  minMeals: Math.max(1, Math.round(Number(doc && doc.minMeals) || DEFAULT_SETTINGS.minMeals)),
  monthlyCap: Math.max(0, Math.round(Number(doc && doc.monthlyCap !== undefined ? doc.monthlyCap : DEFAULT_SETTINGS.monthlyCap)))
});

const getReferralSettings = async () => shapeSettings(await ReferralSettings.findOne().lean());

const cleanSettings = (input = {}) => {
  const money = (value, label) => {
    const number = Number(value);
    if (!Number.isFinite(number) || number < 0 || number > MAX_REWARD) return { error: `${label} must be between ₹0 and ₹${MAX_REWARD}.` };
    return { value: round2(number) };
  };
  const whole = (value, label, min, max) => {
    const number = Number(value);
    if (!Number.isInteger(number) || number < min || number > max) return { error: `${label} must be a whole number from ${min} to ${max}.` };
    return { value: number };
  };
  const referrer = money(input.referrerReward, 'The reward for the person who invites');
  if (referrer.error) return referrer;
  const referee = money(input.refereeReward, 'The reward for the friend');
  if (referee.error) return referee;
  const minMeals = whole(input.minMeals, 'Minimum meals', 1, 200);
  if (minMeals.error) return minMeals;
  const monthlyCap = whole(input.monthlyCap, 'Monthly limit', 0, 1000);
  if (monthlyCap.error) return monthlyCap;
  return {
    value: {
      enabled: Boolean(input.enabled),
      referrerReward: referrer.value,
      refereeReward: referee.value,
      minMeals: minMeals.value,
      monthlyCap: monthlyCap.value
    }
  };
};

const normalizeCode = (code) => (typeof code === 'string' ? code.trim().toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 20) : '');

const randomPart = (length) => {
  const bytes = crypto.randomBytes(length);
  return Array.from(bytes, (byte) => CODE_ALPHABET[byte % CODE_ALPHABET.length]).join('');
};

const ensureReferralCode = async (user) => {
  if (user.referralCode) return user.referralCode;
  const base = String(user.firstName || '')
    .toUpperCase()
    .replace(/[^A-Z]/g, '')
    .slice(0, 5) || 'MEAL';
  for (let attempt = 0; attempt < 6; attempt++) {
    const code = `${base}${randomPart(attempt < 3 ? 3 : 5)}`;
    try {
      const updated = await User.findOneAndUpdate(
        { _id: user._id, $or: [{ referralCode: { $exists: false } }, { referralCode: '' }, { referralCode: null }] },
        { $set: { referralCode: code } },
        { new: true }
      ).lean();
      if (updated) return updated.referralCode;
      const fresh = await User.findById(user._id, 'referralCode').lean();
      if (fresh && fresh.referralCode) return fresh.referralCode;
    } catch (error) {
      if (error.code !== 11000) throw error;
    }
  }
  throw new Error('Could not create a referral code.');
};

const findReferrerByCode = (code) => {
  const normalized = normalizeCode(code);
  if (!normalized) return null;
  return User.findOne({ referralCode: normalized, role: 'user' }, 'firstName lastName referralCode').lean();
};

const hasPaidPlan = (userId) => Subscription.exists({ userId, $or: [{ orderId: { $nin: [null, ''] } }, { paymentId: { $nin: [null, ''] } }] });

const attachReferral = async ({ referee, code }) => {
  const settings = await getReferralSettings();
  if (!settings.enabled) return { error: 'Referral codes are not available right now.' };
  const referrer = await findReferrerByCode(code);
  if (!referrer) return { error: "That referral code isn't valid. Check it and try again." };
  if (String(referrer._id) === String(referee._id)) return { error: "You can't use your own referral code." };
  if (await Referral.exists({ refereeId: referee._id })) return { error: 'You have already used a referral code.' };
  if (await hasPaidPlan(referee._id)) return { error: 'Referral codes are only for customers who have not bought a plan yet.' };
  try {
    const referral = await Referral.create({ referrerId: referrer._id, refereeId: referee._id, code: referrer.referralCode });
    return { referral, referrer };
  } catch (error) {
    if (error.code === 11000) return { error: 'You have already used a referral code.' };
    throw error;
  }
};

const firstName = (user) => (user && user.firstName ? String(user.firstName).trim() : 'Your friend');

const rewardReferral = async (subscription) => {
  try {
    if (!subscription || !subscription.userId) return null;
    const settings = await getReferralSettings();
    if (!settings.enabled) return null;
    if ((Number(subscription.totalMeals) || 0) < settings.minMeals) return null;
    if (!subscription.orderId && !subscription.paymentId) return null;

    const pending = await Referral.findOne({ refereeId: subscription.userId, status: 'joined' }).lean();
    if (!pending) return null;

    let referrerReward = settings.referrerReward;
    let note = '';
    if (settings.monthlyCap > 0) {
      const monthStart = nowIST().startOf('month').toJSDate();
      const rewardsThisMonth = await WalletTransaction.countDocuments({
        userId: pending.referrerId,
        kind: 'referral_reward',
        status: 'posted',
        createdAt: { $gte: monthStart }
      });
      if (rewardsThisMonth >= settings.monthlyCap) {
        referrerReward = 0;
        note = 'Monthly referral limit reached';
      }
    }

    const referral = await Referral.findOneAndUpdate(
      { _id: pending._id, status: 'joined' },
      {
        $set: {
          status: 'rewarded',
          subscriptionId: subscription._id,
          referrerReward,
          refereeReward: settings.refereeReward,
          note,
          rewardedAt: new Date()
        }
      },
      { new: true }
    );
    if (!referral) return null;

    const [referrer, referee] = await Promise.all([
      User.findById(referral.referrerId, 'firstName').lean(),
      User.findById(referral.refereeId, 'firstName').lean()
    ]);
    if (settings.refereeReward > 0) {
      await postTransaction({
        userId: referral.refereeId,
        amount: settings.refereeReward,
        kind: 'referral_bonus',
        note: `Welcome credit for joining with ${firstName(referrer)}'s code`,
        referralId: referral._id,
        subscriptionId: subscription._id
      });
    }
    if (referrerReward > 0) {
      await postTransaction({
        userId: referral.referrerId,
        amount: referrerReward,
        kind: 'referral_reward',
        note: `${firstName(referee)} bought their first plan with your code`,
        referralId: referral._id,
        subscriptionId: subscription._id
      });
    }
    return referral;
  } catch (error) {
    console.error('Could not reward the referral:', error.message);
    return null;
  }
};

const reverseReferral = async (subscription) => {
  try {
    const referral = await Referral.findOneAndUpdate(
      { subscriptionId: subscription._id, status: 'rewarded' },
      { $set: { status: 'reversed', note: 'The first plan was refunded' } },
      { new: true }
    );
    if (!referral) return null;
    const reversals = [
      [referral.refereeId, referral.refereeReward, 'Welcome credit removed: your first plan was refunded'],
      [referral.referrerId, referral.referrerReward, "Referral credit removed: your friend's plan was refunded"]
    ];
    for (const [userId, amount, note] of reversals) {
      if (amount > 0) {
        await postTransaction({ userId, amount: -amount, kind: 'reversal', note, referralId: referral._id, subscriptionId: subscription._id });
      }
    }
    return referral;
  } catch (error) {
    console.error('Could not reverse the referral reward:', error.message);
    return null;
  }
};

module.exports = {
  DEFAULT_SETTINGS,
  shapeSettings,
  getReferralSettings,
  cleanSettings,
  normalizeCode,
  ensureReferralCode,
  findReferrerByCode,
  attachReferral,
  rewardReferral,
  reverseReferral
};
