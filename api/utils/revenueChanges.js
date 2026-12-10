const { DateTime } = require('luxon');
const { IST_ZONE } = require('./dateUtils');
const { pricePerMealFor, hasRealPayment, computeGrossAmount, computeNetRevenue } = require('./planPricing');

const monthOf = (timestamp) => DateTime.fromJSDate(new Date(timestamp)).setZone(IST_ZONE).toFormat('yyyy-LL');

const monthLabel = (month) => DateTime.fromFormat(month, 'yyyy-LL').toFormat('LLLL yyyy');

const revenueAt = (sub, state) => {
  if (!hasRealPayment({ orderId: sub.orderId, paymentMethod: state.paymentMethod })) return 0;
  const priced = state.plan === sub.plan ? sub : { plan: state.plan };
  return Math.round(pricePerMealFor(priced) * (state.totalMeals || 0));
};

const editChange = (log, sub) => ({
  id: String(log._id),
  changedAt: log.createdAt,
  changedBy: log.adminName,
  reason: log.reason,
  refunded: false,
  planBefore: log.before.plan,
  planAfter: log.after.plan,
  mealsBefore: log.before.totalMeals,
  mealsAfter: log.after.totalMeals,
  revenueBefore: revenueAt(sub, log.before),
  revenueAfter: revenueAt(sub, log.after)
});

const refundChange = (sub) => ({
  id: `refund-${sub._id}`,
  changedAt: sub.endedAt || sub.updatedAt,
  changedBy: '',
  reason: 'Queued plan cancelled and refunded',
  refunded: true,
  planBefore: sub.plan,
  planAfter: sub.plan,
  mealsBefore: sub.totalMeals,
  mealsAfter: sub.totalMeals,
  revenueBefore: hasRealPayment(sub) ? computeGrossAmount(sub) : 0,
  revenueAfter: 0
});

const buildRevenueChanges = ({ subscriptions, logs, customers }) => {
  const subById = new Map(subscriptions.map((sub) => [String(sub._id), sub]));
  const nameById = new Map(customers.map((user) => [String(user._id), `${user.firstName || ''} ${user.lastName || ''}`.trim()]));

  const found = [];
  logs.forEach((log) => {
    const sub = subById.get(String(log.subscriptionId));
    if (sub && log.before && log.after) found.push({ sub, change: editChange(log, sub) });
  });
  subscriptions.filter((sub) => sub.refundId).forEach((sub) => found.push({ sub, change: refundChange(sub) }));

  const changesByMonth = {};
  found
    .filter(({ change }) => change.revenueBefore !== change.revenueAfter)
    .forEach(({ sub, change }) => {
      const month = monthOf(sub.createdAt);
      changesByMonth[month] = changesByMonth[month] || [];
      changesByMonth[month].push({
        ...change,
        customerName: nameById.get(String(sub.userId)) || '—',
        boughtAt: sub.createdAt,
        difference: change.revenueAfter - change.revenueBefore
      });
    });

  const revenueByMonth = {};
  subscriptions.forEach((sub) => {
    const month = monthOf(sub.createdAt);
    revenueByMonth[month] = (revenueByMonth[month] || 0) + computeNetRevenue(sub);
  });

  return Object.keys(changesByMonth).sort().reverse().map((month) => {
    const changes = changesByMonth[month].sort((a, b) => new Date(b.changedAt) - new Date(a.changedAt));
    const difference = changes.reduce((sum, change) => sum + change.difference, 0);
    const revenueNow = revenueByMonth[month] || 0;
    return { month, label: monthLabel(month), revenueBefore: revenueNow - difference, revenueNow, difference, changes };
  });
};

module.exports = { buildRevenueChanges };
