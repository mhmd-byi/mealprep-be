const crypto = require('crypto');
const User = require('../models/userModel');
const Referral = require('../models/referralModel');
const ReferralSettings = require('../models/referralSettingsModel');
const Subscription = require('../models/subscriptionModel');
const TrainerProfile = require('../models/trainerProfileModel');
const WalletTransaction = require('../models/walletTransactionModel');
const { nowIST } = require('./dateUtils');
const { postTransaction, round2 } = require('./wallet');
const { notifyTrainer } = require('./trainerNotify');

const DEFAULT_SETTINGS = { enabled: false, referrerReward: 300, refereeReward: 200, minMeals: 6, monthlyCap: 10, trainerRate: 8, trainerMonths: 12 };
const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const MAX_REWARD = 10000;
const MAX_TRAINER_RATE = 50;

const numberOr = (value, fallback) => (value !== undefined && value !== null && Number.isFinite(Number(value)) ? Number(value) : fallback);

const shapeSettings = (doc) => ({
  enabled: Boolean(doc && doc.enabled),
  referrerReward: round2(numberOr(doc && doc.referrerReward, DEFAULT_SETTINGS.referrerReward)),
  refereeReward: round2(numberOr(doc && doc.refereeReward, DEFAULT_SETTINGS.refereeReward)),
  minMeals: Math.max(1, Math.round(Number(doc && doc.minMeals) || DEFAULT_SETTINGS.minMeals)),
  monthlyCap: Math.max(0, Math.round(numberOr(doc && doc.monthlyCap, DEFAULT_SETTINGS.monthlyCap))),
  trainerRate: Math.round(numberOr(doc && doc.trainerRate, DEFAULT_SETTINGS.trainerRate) * 10) / 10,
  trainerMonths: Math.max(1, Math.round(numberOr(doc && doc.trainerMonths, DEFAULT_SETTINGS.trainerMonths)))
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
  const rate = Number(input.trainerRate === undefined ? DEFAULT_SETTINGS.trainerRate : input.trainerRate);
  if (!Number.isFinite(rate) || rate < 0 || rate > MAX_TRAINER_RATE) return { error: `The trainer commission must be between 0% and ${MAX_TRAINER_RATE}%.` };
  const months = whole(input.trainerMonths === undefined ? DEFAULT_SETTINGS.trainerMonths : input.trainerMonths, 'Commission months', 1, 60);
  if (months.error) return months;
  return {
    value: {
      enabled: Boolean(input.enabled),
      referrerReward: referrer.value,
      refereeReward: referee.value,
      minMeals: minMeals.value,
      monthlyCap: monthlyCap.value,
      trainerRate: Math.round(rate * 10) / 10,
      trainerMonths: months.value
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

const activeTrainer = (userId) => (userId ? TrainerProfile.findOne({ userId, active: true }).lean() : null);

const trainerRateFor = (profile, settings) => (profile && profile.rate !== null && profile.rate !== undefined ? profile.rate : settings.trainerRate);

const paidFor = (subscription) => round2((Number(subscription.pricePerMeal) || 0) * (Number(subscription.totalMeals) || 0));

const commissionFor = (subscription, rate) => {
  const base = paidFor(subscription);
  return { base, rate, amount: Math.max(0, Math.round((base * rate) / 100)) };
};

const addMonths = (date, months) => {
  const next = new Date(date);
  next.setMonth(next.getMonth() + months);
  return next;
};

const shortName = (user) => {
  if (!user) return 'A member';
  const last = String(user.lastName || '').trim();
  return `${String(user.firstName || '').trim()}${last ? ` ${last.charAt(0)}.` : ''}`.trim() || 'A member';
};

const firstName = (user) => (user && user.firstName ? String(user.firstName).trim() : 'Your friend');

const canUseCode = async (referrer, settings) => Boolean(referrer) && (settings.enabled || Boolean(await activeTrainer(referrer._id)));

const hasPaidPlan = (userId) => Subscription.exists({ userId, $or: [{ orderId: { $nin: [null, ''] } }, { paymentId: { $nin: [null, ''] } }] });

const attachReferral = async ({ referee, code }) => {
  const settings = await getReferralSettings();
  const referrer = await findReferrerByCode(code);
  if (!referrer) return { error: settings.enabled ? "That referral code isn't valid. Check it and try again." : 'Referral codes are not available right now.' };
  if (!(await canUseCode(referrer, settings))) return { error: 'Referral codes are not available right now.' };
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

const postCommission = async ({ trainerId, referral, subscription, commission, member }) => {
  try {
    return await WalletTransaction.create({
      userId: trainerId,
      amount: commission.amount,
      kind: 'commission',
      status: 'posted',
      note: `${shortName(member)} bought ${subscription.plan}`.slice(0, 200),
      referralId: referral._id,
      subscriptionId: subscription._id,
      memberId: referral.refereeId,
      planName: subscription.plan || '',
      baseAmount: commission.base,
      rate: commission.rate,
      dedupeKey: `commission:${subscription._id}`
    });
  } catch (error) {
    if (error.code === 11000) return null;
    throw error;
  }
};

const announceCommission = (trainerId, tx, member, subscription) =>
  notifyTrainer(trainerId, {
    title: `You earned ₹${tx.amount.toLocaleString('en-IN')}`,
    body: `${shortName(member)} bought a ${subscription.plan} plan. Your commission has been added to My Earnings.`,
    dedupeKey: `commission:${subscription._id}`
  });

const rewardFirstPlan = async (pending, subscription, settings) => {
  const trainer = await activeTrainer(pending.referrerId);
  if (!settings.enabled && !trainer) return null;

  let referrerReward = settings.referrerReward;
  let note = '';
  let commission = null;
  if (trainer) {
    commission = commissionFor(subscription, trainerRateFor(trainer, settings));
    referrerReward = commission.amount;
  } else if (settings.monthlyCap > 0) {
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

  const rewardedAt = new Date();
  const referral = await Referral.findOneAndUpdate(
    { _id: pending._id, status: 'joined' },
    {
      $set: {
        status: 'rewarded',
        subscriptionId: subscription._id,
        referrerReward,
        refereeReward: settings.refereeReward,
        note,
        rewardedAt,
        ...(trainer ? { viaTrainer: true, commissionUntil: addMonths(rewardedAt, settings.trainerMonths) } : {})
      }
    },
    { new: true }
  );
  if (!referral) return null;

  const [referrer, referee] = await Promise.all([
    User.findById(referral.referrerId, 'firstName lastName').lean(),
    User.findById(referral.refereeId, 'firstName lastName').lean()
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
  if (trainer) {
    if (commission.amount > 0) {
      const tx = await postCommission({ trainerId: referral.referrerId, referral, subscription, commission, member: referee });
      if (tx) await announceCommission(referral.referrerId, tx, referee, subscription);
    }
  } else if (referrerReward > 0) {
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
};

const payRepeatCommission = async (subscription, settings) => {
  const referral = await Referral.findOne({
    refereeId: subscription.userId,
    status: 'rewarded',
    viaTrainer: true,
    commissionUntil: { $gt: new Date() }
  }).lean();
  if (!referral || String(referral.subscriptionId) === String(subscription._id)) return null;
  const trainer = await activeTrainer(referral.referrerId);
  if (!trainer) return null;
  const commission = commissionFor(subscription, trainerRateFor(trainer, settings));
  if (commission.amount <= 0) return null;
  const member = await User.findById(referral.refereeId, 'firstName lastName').lean();
  const tx = await postCommission({ trainerId: referral.referrerId, referral, subscription, commission, member });
  if (tx) await announceCommission(referral.referrerId, tx, member, subscription);
  return tx;
};

const rewardReferral = async (subscription) => {
  try {
    if (!subscription || !subscription.userId) return null;
    if (!subscription.orderId && !subscription.paymentId) return null;
    const settings = await getReferralSettings();
    if ((Number(subscription.totalMeals) || 0) < settings.minMeals) return null;
    const pending = await Referral.findOne({ refereeId: subscription.userId, status: 'joined' }).lean();
    if (pending) return await rewardFirstPlan(pending, subscription, settings);
    return await payRepeatCommission(subscription, settings);
  } catch (error) {
    console.error('Could not reward the referral:', error.message);
    return null;
  }
};

const reverseCommission = async (subscription) => {
  const original = await WalletTransaction.findOne({
    subscriptionId: subscription._id,
    kind: 'commission',
    status: 'posted',
    amount: { $gt: 0 }
  }).lean();
  if (!original) return null;
  const member = original.memberId ? await User.findById(original.memberId, 'firstName lastName').lean() : null;
  try {
    const tx = await WalletTransaction.create({
      userId: original.userId,
      amount: -original.amount,
      kind: 'commission',
      status: 'posted',
      note: `Commission reversed: ${shortName(member)}'s ${original.planName || 'plan'} was refunded`.slice(0, 200),
      referralId: original.referralId,
      subscriptionId: original.subscriptionId,
      memberId: original.memberId,
      planName: original.planName,
      baseAmount: original.baseAmount,
      rate: original.rate,
      dedupeKey: `commission-reversal:${subscription._id}`
    });
    await notifyTrainer(original.userId, {
      title: `A commission of ₹${original.amount.toLocaleString('en-IN')} was reversed`,
      body: `${shortName(member)}'s ${original.planName || 'plan'} was refunded, so its commission was taken back. See My Earnings for details.`,
      dedupeKey: `commission-reversal:${subscription._id}`
    });
    return tx;
  } catch (error) {
    if (error.code === 11000) return null;
    throw error;
  }
};

const reverseReferral = async (subscription) => {
  try {
    const referral = await Referral.findOneAndUpdate(
      { subscriptionId: subscription._id, status: 'rewarded' },
      { $set: { status: 'reversed', note: 'The first plan was refunded' } },
      { new: true }
    );
    if (referral) {
      const reversals = [[referral.refereeId, referral.refereeReward, 'Welcome credit removed: your first plan was refunded']];
      if (!referral.viaTrainer) reversals.push([referral.referrerId, referral.referrerReward, "Referral credit removed: your friend's plan was refunded"]);
      for (const [userId, amount, note] of reversals) {
        if (amount > 0) {
          await postTransaction({ userId, amount: -amount, kind: 'reversal', note, referralId: referral._id, subscriptionId: subscription._id });
        }
      }
    }
    await reverseCommission(subscription);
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
  canUseCode,
  activeTrainer,
  trainerRateFor,
  commissionFor,
  addMonths,
  shortName,
  hasPaidPlan,
  attachReferral,
  rewardReferral,
  reverseReferral
};
