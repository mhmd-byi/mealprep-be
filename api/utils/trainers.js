const mongoose = require('mongoose');
const { DateTime } = require('luxon');
const User = require('../models/userModel');
const Referral = require('../models/referralModel');
const Subscription = require('../models/subscriptionModel');
const WalletTransaction = require('../models/walletTransactionModel');
const { nowIST } = require('./dateUtils');
const { round2 } = require('./wallet');
const { shortName } = require('./referrals');

const toId = (value) => (value instanceof mongoose.Types.ObjectId ? value : mongoose.Types.ObjectId(String(value)));

const fullName = (user) => (user ? `${user.firstName || ''} ${user.lastName || ''}`.trim() : '');

const trainerTotals = async (userIds) => {
  if (userIds.length === 0) return new Map();
  const monthStart = nowIST().startOf('month').toJSDate();
  const rows = await WalletTransaction.aggregate([
    { $match: { userId: { $in: userIds.map(toId) }, status: 'posted' } },
    {
      $group: {
        _id: '$userId',
        balance: { $sum: '$amount' },
        earned: { $sum: { $cond: [{ $eq: ['$kind', 'commission'] }, '$amount', 0] } },
        paidOut: { $sum: { $cond: [{ $eq: ['$kind', 'payout'] }, '$amount', 0] } },
        thisMonth: {
          $sum: { $cond: [{ $and: [{ $eq: ['$kind', 'commission'] }, { $gte: ['$createdAt', monthStart] }] }, '$amount', 0] }
        },
        sales: {
          $sum: {
            $cond: [
              { $eq: ['$kind', 'commission'] },
              { $cond: [{ $gt: ['$amount', 0] }, { $ifNull: ['$baseAmount', 0] }, { $multiply: [{ $ifNull: ['$baseAmount', 0] }, -1] }] },
              0
            ]
          }
        },
        lastCommissionAt: { $max: { $cond: [{ $and: [{ $eq: ['$kind', 'commission'] }, { $gt: ['$amount', 0] }] }, '$createdAt', null] } }
      }
    }
  ]);
  return new Map(
    rows.map((row) => [
      String(row._id),
      {
        owed: round2(row.balance),
        earned: round2(row.earned),
        paidOut: round2(Math.abs(row.paidOut)),
        thisMonth: round2(row.thisMonth),
        sales: round2(row.sales),
        lastCommissionAt: row.lastCommissionAt || null
      }
    ])
  );
};

const EMPTY_TOTALS = { owed: 0, earned: 0, paidOut: 0, thisMonth: 0, sales: 0, lastCommissionAt: null };

const memberCounts = async (trainerIds) => {
  if (trainerIds.length === 0) return new Map();
  const referrals = await Referral.find({ referrerId: { $in: trainerIds.map(toId) } }, 'referrerId refereeId status').lean();
  const refereeIds = referrals.map((item) => item.refereeId);
  const activeIds = new Set(
    refereeIds.length ? (await Subscription.distinct('userId', { userId: { $in: refereeIds }, status: { $in: ['active', 'queued'] } })).map(String) : []
  );
  const counts = new Map();
  referrals.forEach((item) => {
    const key = String(item.referrerId);
    if (!counts.has(key)) counts.set(key, { members: 0, activeMembers: 0 });
    const entry = counts.get(key);
    entry.members += 1;
    if (activeIds.has(String(item.refereeId))) entry.activeMembers += 1;
  });
  return counts;
};

const trainerMembers = async (trainerId, { fullNames = false } = {}) => {
  const referrals = await Referral.find({ referrerId: toId(trainerId) })
    .sort({ createdAt: -1 })
    .limit(1000)
    .populate('refereeId', 'firstName lastName mobile')
    .lean();
  const refereeIds = referrals.map((item) => (item.refereeId ? item.refereeId._id : null)).filter(Boolean);
  const [activeIds, earnedRows] = await Promise.all([
    refereeIds.length ? Subscription.distinct('userId', { userId: { $in: refereeIds }, status: { $in: ['active', 'queued'] } }) : [],
    WalletTransaction.aggregate([
      { $match: { userId: toId(trainerId), kind: 'commission', status: 'posted' } },
      { $group: { _id: '$memberId', earned: { $sum: '$amount' } } }
    ])
  ]);
  const active = new Set(activeIds.map(String));
  const earned = new Map(earnedRows.map((row) => [String(row._id), round2(row.earned)]));
  return referrals.map((item) => {
    const member = item.refereeId;
    const memberId = member ? String(member._id) : '';
    let status = 'waiting';
    if (item.status === 'reversed') status = 'refunded';
    else if (item.status === 'rewarded') status = active.has(memberId) ? 'active' : 'inactive';
    return {
      _id: item._id,
      name: member ? (fullNames ? fullName(member) || 'Member' : shortName(member)) : 'Deleted account',
      ...(fullNames && member ? { memberId, mobile: member.mobile || '' } : {}),
      joinedAt: item.createdAt,
      status,
      earned: earned.get(memberId) || 0,
      commissionUntil: item.commissionUntil || null,
      viaTrainer: Boolean(item.viaTrainer),
      linked: Boolean(item.linkedById)
    };
  });
};

const monthBounds = (monthKey) => {
  const start = DateTime.fromISO(`${monthKey}-01`, { zone: 'Asia/Kolkata' });
  if (!/^\d{4}-\d{2}$/.test(String(monthKey)) || !start.isValid) return null;
  return { start: start.toJSDate(), end: start.plus({ months: 1 }).toJSDate(), label: start.toFormat('MMMM yyyy') };
};

const statementEntries = async (trainerId, monthKey, { fullNames = false } = {}) => {
  const bounds = monthBounds(monthKey);
  if (!bounds) return null;
  const rows = await WalletTransaction.find({
    userId: toId(trainerId),
    status: 'posted',
    kind: { $in: ['commission', 'payout'] },
    createdAt: { $gte: bounds.start, $lt: bounds.end }
  })
    .sort({ createdAt: 1, _id: 1 })
    .lean();
  const memberIds = [...new Set(rows.map((row) => row.memberId).filter(Boolean).map(String))];
  const members = memberIds.length ? await User.find({ _id: { $in: memberIds } }, 'firstName lastName').lean() : [];
  const names = new Map(members.map((member) => [String(member._id), fullNames ? fullName(member) : shortName(member)]));
  const entries = rows.map((row) => ({
    date: row.createdAt,
    type: row.kind === 'payout' ? 'Paid to you' : row.amount < 0 ? 'Commission reversed' : 'Commission',
    member: row.memberId ? names.get(String(row.memberId)) || 'Deleted account' : '',
    plan: row.planName || '',
    paid: !fullNames || row.baseAmount === null || row.baseAmount === undefined ? null : round2(row.baseAmount),
    rate: row.rate === null || row.rate === undefined ? null : row.rate,
    amount: round2(row.amount),
    method: row.kind === 'payout' ? row.paymentMethod || '' : '',
    reference: row.kind === 'payout' ? row.reference || '' : ''
  }));
  const earned = round2(entries.filter((entry) => entry.type !== 'Paid to you').reduce((sum, entry) => sum + entry.amount, 0));
  const paid = round2(Math.abs(entries.filter((entry) => entry.type === 'Paid to you').reduce((sum, entry) => sum + entry.amount, 0)));
  return { month: monthKey, label: bounds.label, showPaid: fullNames, entries, totals: { earned, paid } };
};

const payoutNote = (tx) => `Paid to you by ${tx.paymentMethod || 'bank transfer'}${tx.reference ? ` · Ref ${tx.reference}` : ''}`;

module.exports = {
  EMPTY_TOTALS,
  trainerTotals,
  memberCounts,
  trainerMembers,
  statementEntries,
  payoutNote,
  fullName
};
