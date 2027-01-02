const mongoose = require('mongoose');
const User = require('../models/userModel');
const Referral = require('../models/referralModel');
const TrainerProfile = require('../models/trainerProfileModel');
const SubscriptionAuditLog = require('../models/subscriptionAuditLogModel');
const { requireAdmin } = require('../utils/requireAdmin');
const { getReferralSettings, ensureReferralCode, normalizeCode, trainerRateFor, addMonths, hasPaidPlan } = require('../utils/referrals');
const { EMPTY_TOTALS, trainerTotals, memberCounts, trainerMembers, statementEntries, fullName } = require('../utils/trainers');

const serverError = (res, label, error) => {
  console.error(`Error ${label}:`, error);
  res.status(500).json({ message: 'Something went wrong. Please try again.' });
};

const isObjectId = (value) => mongoose.Types.ObjectId.isValid(String(value || '')) && /^[a-f0-9]{24}$/i.test(String(value));

const CUSTOMER_FIELDS = 'firstName lastName mobile email role referralCode';

const writeLog = ({ admin, customer, action, reason, before, after }) =>
  SubscriptionAuditLog.create({
    actor: 'admin',
    adminId: admin._id,
    adminName: fullName(admin) || admin.email || 'Admin',
    adminEmail: admin.email || 'unknown',
    userId: customer._id,
    customerName: fullName(customer),
    customerEmail: customer.email || '',
    customerMobile: customer.mobile || '',
    action,
    reason,
    before,
    after
  });

const shapeTrainer = (profile, user, totals, counts, settings) => ({
  userId: profile.userId,
  name: fullName(user) || 'Customer',
  mobile: user ? user.mobile || '' : '',
  email: user ? user.email || '' : '',
  code: user ? user.referralCode || '' : '',
  active: profile.active,
  rate: profile.rate,
  effectiveRate: trainerRateFor(profile, settings),
  gymName: profile.gymName || '',
  activatedAt: profile.activatedAt,
  members: counts ? counts.members : 0,
  activeMembers: counts ? counts.activeMembers : 0,
  ...(totals || EMPTY_TOTALS)
});

const listTrainers = async (req, res) => {
  try {
    const admin = await requireAdmin(req, res);
    if (!admin) return;
    const [settings, profiles] = await Promise.all([getReferralSettings(), TrainerProfile.find({}).lean()]);
    const ids = profiles.map((profile) => profile.userId);
    const [users, totals, counts] = await Promise.all([
      ids.length ? User.find({ _id: { $in: ids } }, CUSTOMER_FIELDS).lean() : [],
      trainerTotals(ids),
      memberCounts(ids)
    ]);
    const byId = new Map(users.map((user) => [String(user._id), user]));
    const trainers = profiles
      .filter((profile) => byId.has(String(profile.userId)))
      .map((profile) => {
        const key = String(profile.userId);
        return shapeTrainer(profile, byId.get(key), totals.get(key), counts.get(key), settings);
      })
      .sort((a, b) => Number(b.active) - Number(a.active) || a.name.localeCompare(b.name));
    res.json({ trainers, defaultRate: settings.trainerRate, months: settings.trainerMonths });
  } catch (error) {
    serverError(res, 'listing trainers', error);
  }
};

const cleanTrainerInput = (body, current) => {
  const value = {};
  if (body.active !== undefined) value.active = Boolean(body.active);
  if (body.rate !== undefined) {
    if (body.rate === null || body.rate === '') value.rate = null;
    else {
      const rate = Number(body.rate);
      if (!Number.isFinite(rate) || rate < 0 || rate > 50) return { error: 'The commission rate must be between 0% and 50%, or empty to use the default.' };
      value.rate = Math.round(rate * 10) / 10;
    }
  }
  if (body.gymName !== undefined) {
    const gymName = typeof body.gymName === 'string' ? body.gymName.trim() : '';
    if (gymName.length > 80) return { error: 'The gym name can be up to 80 characters.' };
    value.gymName = gymName;
  }
  if (body.code !== undefined && body.code !== null && body.code !== '') {
    const code = normalizeCode(body.code);
    if (!/^[A-Z0-9]{4,15}$/.test(code)) return { error: 'A referral code needs 4 to 15 letters or numbers, with no spaces.' };
    if (code !== (current || '')) value.code = code;
  }
  return { value };
};

const saveTrainer = async (req, res) => {
  try {
    const admin = await requireAdmin(req, res);
    if (!admin) return;
    if (!isObjectId(req.params.userId)) return res.status(404).json({ message: 'Customer not found.' });
    const customer = await User.findById(req.params.userId, CUSTOMER_FIELDS).lean();
    if (!customer || customer.role !== 'user') return res.status(404).json({ message: 'Only customer accounts can be trainers.' });
    const body = req.body || {};
    const cleaned = cleanTrainerInput(body, customer.referralCode);
    if (cleaned.error) return res.status(400).json({ message: cleaned.error });
    const existing = await TrainerProfile.findOne({ userId: customer._id }).lean();
    const changes = cleaned.value;

    if (changes.code) {
      if (await User.exists({ referralCode: changes.code, _id: { $ne: customer._id } })) {
        return res.status(409).json({ message: `The code ${changes.code} is already used by another customer. Choose a different one.` });
      }
      try {
        await User.updateOne({ _id: customer._id }, { $set: { referralCode: changes.code } });
      } catch (error) {
        if (error.code === 11000) return res.status(409).json({ message: `The code ${changes.code} is already used by another customer. Choose a different one.` });
        throw error;
      }
    } else if (!customer.referralCode) {
      await ensureReferralCode(customer);
    }

    const before = existing
      ? { active: existing.active, rate: existing.rate, gymName: existing.gymName || '', code: customer.referralCode || '' }
      : null;
    const becomingActive = (changes.active !== undefined ? changes.active : existing ? existing.active : true) && !(existing && existing.active);
    const profile = await TrainerProfile.findOneAndUpdate(
      { userId: customer._id },
      {
        $set: {
          ...(changes.active !== undefined ? { active: changes.active } : existing ? {} : { active: true }),
          ...(changes.rate !== undefined ? { rate: changes.rate } : {}),
          ...(changes.gymName !== undefined ? { gymName: changes.gymName } : {}),
          ...(becomingActive ? { activatedAt: new Date() } : {}),
          updatedById: admin._id,
          updatedByName: fullName(admin) || 'Admin'
        }
      },
      { upsert: true, new: true, setDefaultsOnInsert: true }
    ).lean();
    const fresh = await User.findById(customer._id, 'referralCode').lean();
    const after = { active: profile.active, rate: profile.rate, gymName: profile.gymName || '', code: fresh ? fresh.referralCode || '' : '' };
    const reason =
      typeof body.reason === 'string' && body.reason.trim()
        ? body.reason.trim().slice(0, 200)
        : !existing
        ? 'Made a trainer'
        : before.active && !after.active
        ? 'Trainer switched off'
        : !before.active && after.active
        ? 'Trainer switched back on'
        : 'Trainer settings changed';
    await writeLog({ admin, customer, action: 'trainer_update', reason, before, after });

    const [settings, totals, counts] = await Promise.all([getReferralSettings(), trainerTotals([customer._id]), memberCounts([customer._id])]);
    res.json({
      trainer: shapeTrainer(profile, { ...customer, referralCode: after.code }, totals.get(String(customer._id)), counts.get(String(customer._id)), settings)
    });
  } catch (error) {
    serverError(res, 'saving the trainer', error);
  }
};

const linkMember = async (req, res) => {
  try {
    const admin = await requireAdmin(req, res);
    if (!admin) return;
    if (!isObjectId(req.params.userId)) return res.status(404).json({ message: 'Trainer not found.' });
    const body = req.body || {};
    if (!isObjectId(body.memberId)) return res.status(400).json({ message: 'Choose the customer to link.' });
    const [trainerUser, profile, member] = await Promise.all([
      User.findById(req.params.userId, CUSTOMER_FIELDS).lean(),
      TrainerProfile.findOne({ userId: req.params.userId, active: true }).lean(),
      User.findById(body.memberId, CUSTOMER_FIELDS).lean()
    ]);
    if (!trainerUser || !profile) return res.status(404).json({ message: 'This customer is not an active trainer.' });
    if (!member || member.role !== 'user') return res.status(404).json({ message: 'Customer not found.' });
    if (String(member._id) === String(trainerUser._id)) return res.status(400).json({ message: "A trainer can't be linked to themselves." });
    const existing = await Referral.findOne({ refereeId: member._id }).populate('referrerId', 'firstName lastName').lean();
    if (existing) {
      return res.status(409).json({ message: `${fullName(member) || 'This customer'} already joined with ${fullName(existing.referrerId) || 'another'}'s code.` });
    }
    const code = trainerUser.referralCode || (await ensureReferralCode(trainerUser));
    const settings = await getReferralSettings();
    const alreadyBought = Boolean(await hasPaidPlan(member._id));
    const now = new Date();
    let referral;
    try {
      referral = await Referral.create({
        referrerId: trainerUser._id,
        refereeId: member._id,
        code,
        note: 'Linked by admin',
        linkedById: admin._id,
        ...(alreadyBought ? { status: 'rewarded', rewardedAt: now, viaTrainer: true, commissionUntil: addMonths(now, settings.trainerMonths) } : {})
      });
    } catch (error) {
      if (error.code === 11000) return res.status(409).json({ message: 'This customer is already linked to someone.' });
      throw error;
    }
    const reason =
      typeof body.reason === 'string' && body.reason.trim() ? body.reason.trim().slice(0, 200) : `Linked to trainer ${fullName(trainerUser)}`.slice(0, 200);
    try {
      await writeLog({
        admin,
        customer: member,
        action: 'trainer_link',
        reason,
        before: null,
        after: {
          trainerId: trainerUser._id,
          trainerName: fullName(trainerUser),
          code,
          startsWith: alreadyBought ? 'next plan' : 'first plan',
          commissionUntil: referral.commissionUntil || null
        }
      });
    } catch (error) {
      await Referral.deleteOne({ _id: referral._id });
      throw error;
    }
    res.status(201).json({
      message: alreadyBought
        ? `${fullName(member)} is now linked to ${fullName(trainerUser)}. Commission starts with their next plan.`
        : `${fullName(member)} is now linked to ${fullName(trainerUser)}. Commission starts with their first plan.`
    });
  } catch (error) {
    serverError(res, 'linking the member', error);
  }
};

const trainerDetail = async (req, res) => {
  try {
    const admin = await requireAdmin(req, res);
    if (!admin) return;
    if (!isObjectId(req.params.userId)) return res.status(404).json({ message: 'Trainer not found.' });
    if (!(await TrainerProfile.exists({ userId: req.params.userId }))) return res.status(404).json({ message: 'Trainer not found.' });
    res.json({ members: await trainerMembers(req.params.userId, { fullNames: true }) });
  } catch (error) {
    serverError(res, 'loading the trainer', error);
  }
};

const trainerStatement = async (req, res) => {
  try {
    const admin = await requireAdmin(req, res);
    if (!admin) return;
    if (!isObjectId(req.params.userId)) return res.status(404).json({ message: 'Trainer not found.' });
    const [profile, user] = await Promise.all([
      TrainerProfile.findOne({ userId: req.params.userId }).lean(),
      User.findById(req.params.userId, CUSTOMER_FIELDS).lean()
    ]);
    if (!profile || !user) return res.status(404).json({ message: 'Trainer not found.' });
    const statement = await statementEntries(user._id, String(req.query.month || ''), { fullNames: true });
    if (!statement) return res.status(400).json({ message: 'Choose a month.' });
    res.json({ ...statement, trainer: { name: fullName(user), code: user.referralCode || '', gymName: profile.gymName || '' } });
  } catch (error) {
    serverError(res, 'loading the trainer statement', error);
  }
};

module.exports = {
  listTrainers,
  saveTrainer,
  linkMember,
  trainerDetail,
  trainerStatement
};
