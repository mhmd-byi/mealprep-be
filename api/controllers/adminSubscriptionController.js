const Subscription = require('../models/subscriptionModel');
const User = require('../models/userModel');
const SubscriptionAuditLog = require('../models/subscriptionAuditLogModel');
const Activity = require('../models/activityModel');
const MealCancellation = require('../models/mealcancellation');
const { requireAdmin } = require('../utils/requireAdmin');
const { parseCalendarDate, currentISTMinutesSinceMidnight, istDayBoundsUTC } = require('../utils/dateUtils');
const {
  adjustMealCountsForTime,
  purchaseOverlapsActiveSubs,
  LUNCH_CUTOFF_MINUTES,
  DINNER_CUTOFF_MINUTES
} = require('./subscriptionController');
const { cleanTastePreferences } = require('../utils/tastePreferences');
const { logSubscriptionActivity } = require('../utils/subscriptionActivity');
const { sendAdminPurchaseAlert } = require('../utils/purchaseAlert');
const { sendCustomerPlanEmail } = require('../utils/planEmails');
const { findPlanByName, pricePerMealOfPlan, lunchDinnerOfSub } = require('../utils/planCatalog');
const { findCarbType } = require('../utils/carbTypeCatalog');
const { activateNextQueuedPlan, promoteQueuedPlanFor } = require('../jobs/mealJobs');

const VALID_LUNCH_DINNER = ['lunch', 'dinner', 'lunchAndDinner'];
const VALID_MEAL_TYPES = ['veg', 'non-veg', 'both'];
const VALID_STATUSES = ['active', 'queued', 'completed', 'cancelled'];
const VALID_PAYMENT_METHODS = ['Cash', 'UPI', 'Card', 'Bank Transfer'];
const MEAL_COUNT_FIELDS = ['lunchMeals', 'dinnerMeals', 'nextDayLunchMeals', 'nextDayDinnerMeals'];

const snapshot = (sub) => ({
  plan: sub.plan,
  status: sub.status,
  mealType: sub.mealType,
  carbType: sub.carbType,
  dinnerCarbType: sub.dinnerCarbType || '',
  allergy: sub.allergy,
  spiceLevel: sub.spiceLevel,
  flavourPreferences: [...(sub.flavourPreferences || [])],
  lunchMeals: sub.lunchMeals,
  dinnerMeals: sub.dinnerMeals,
  nextDayLunchMeals: sub.nextDayLunchMeals,
  nextDayDinnerMeals: sub.nextDayDinnerMeals,
  totalMeals: sub.totalMeals,
  subscriptionStartDate: sub.subscriptionStartDate,
  mealStartDate: sub.mealStartDate,
  paymentMethod: sub.paymentMethod,
  paymentId: sub.paymentId
});

const logAction = ({ admin, userId, subscriptionId, action, reason, before, after, revenueAffected }) =>
  SubscriptionAuditLog.create({
    adminId: admin._id,
    adminName: `${admin.firstName} ${admin.lastName}`,
    adminEmail: admin.email,
    userId,
    subscriptionId,
    action,
    reason,
    before,
    after,
    revenueAffected
  });

// Admin-authorized subscription creation — bypasses payment. Active-vs-queued
// is decided by the same overlap rule customer checkout uses (see
// purchaseOverlapsActiveSubs in subscriptionController.js) so admin-created
// subscriptions can't produce a state the normal purchase flow wouldn't.
const createAdminSubscription = async (req, res) => {
  try {
    const admin = await requireAdmin(req, res);
    if (!admin) return;

    const {
      userId, plan, totalMeals, lunchDinner, mealType, carbType, dinnerCarbType,
      subscriptionStartDate, mealStartDate, allergy, spiceLevel, flavourPreferences, paymentMethod, paymentId, reason, clientType
    } = req.body;

    if (!reason || !reason.trim()) {
      return res.status(400).json({ message: 'A reason is required for this action.' });
    }
    if (!userId || !plan || !totalMeals || !lunchDinner || !mealType || !carbType || !subscriptionStartDate) {
      return res.status(400).json({
        message: 'userId, plan, totalMeals, lunchDinner, mealType, carbType and subscriptionStartDate are required.'
      });
    }
    const planDoc = await findPlanByName(plan);
    if (!planDoc) {
      return res.status(400).json({ message: 'Choose one of the existing plans.' });
    }
    const carbTypeDoc = await findCarbType(carbType);
    if (!carbTypeDoc) {
      return res.status(400).json({ message: 'Choose one of the existing carb types.' });
    }
    let dinnerCarbSlug = '';
    if (lunchDinner === 'lunchAndDinner' && dinnerCarbType && dinnerCarbType !== carbTypeDoc.slug) {
      const dinnerCarbDoc = await findCarbType(dinnerCarbType);
      if (!dinnerCarbDoc) {
        return res.status(400).json({ message: 'Choose one of the existing carb types for dinner.' });
      }
      if (dinnerCarbDoc.slug !== carbTypeDoc.slug) dinnerCarbSlug = dinnerCarbDoc.slug;
    }
    if (!VALID_LUNCH_DINNER.includes(lunchDinner)) {
      return res.status(400).json({ message: `lunchDinner must be one of: ${VALID_LUNCH_DINNER.join(', ')}` });
    }
    if (!VALID_MEAL_TYPES.includes(mealType)) {
      return res.status(400).json({ message: `mealType must be one of: ${VALID_MEAL_TYPES.join(', ')}` });
    }
    if (paymentMethod && !VALID_PAYMENT_METHODS.includes(paymentMethod)) {
      return res.status(400).json({ message: `paymentMethod must be one of: ${VALID_PAYMENT_METHODS.join(', ')}` });
    }
    const mealCount = Number(totalMeals);
    if (!Number.isFinite(mealCount) || mealCount <= 0) {
      return res.status(400).json({ message: 'totalMeals must be a positive number.' });
    }

    const user = await User.findById(userId);
    if (!user) {
      return res.status(404).json({ message: 'User not found' });
    }

    const activeSubs = await Subscription.find({ userId, status: 'active' });
    const overlapsActive = purchaseOverlapsActiveSubs(lunchDinner, activeSubs);
    const status = overlapsActive ? 'queued' : 'active';

    let lunchMeals = 0, dinnerMeals = 0, nextDayLunchMeals = 0, nextDayDinnerMeals = 0;

    if (status === 'active') {
      const mealAdjustment = adjustMealCountsForTime(mealCount, lunchDinner, parseCalendarDate(subscriptionStartDate));
      lunchMeals = mealAdjustment.lunchMeals;
      dinnerMeals = mealAdjustment.dinnerMeals;
      nextDayLunchMeals = mealAdjustment.nextDayLunchMeals;
      nextDayDinnerMeals = mealAdjustment.nextDayDinnerMeals;
    } else {
      // Queued: raw counts stored; activation cron redistributes them later
      if (lunchDinner === 'lunch') {
        lunchMeals = mealCount;
      } else if (lunchDinner === 'dinner') {
        dinnerMeals = mealCount;
      } else {
        lunchMeals = mealCount / 2;
        dinnerMeals = mealCount / 2;
      }
    }

    const subscription = new Subscription({
      userId,
      plan: planDoc.name,
      pricePerMeal: pricePerMealOfPlan(planDoc, lunchDinner),
      lunchMeals,
      dinnerMeals,
      nextDayLunchMeals,
      nextDayDinnerMeals,
      totalMeals: mealCount,
      mealType,
      carbType: carbTypeDoc.slug,
      dinnerCarbType: dinnerCarbSlug,
      subscriptionStartDate: parseCalendarDate(subscriptionStartDate),
      mealStartDate: mealStartDate || subscriptionStartDate,
      allergy: allergy || '',
      ...(await cleanTastePreferences({ spiceLevel, flavourPreferences })),
      paymentMethod: paymentMethod || undefined,
      paymentId: paymentId || '',
      status
    });

    await subscription.save();

    await logAction({
      admin,
      userId,
      subscriptionId: subscription._id,
      action: 'create',
      reason,
      before: null,
      after: snapshot(subscription)
    });
    await logSubscriptionActivity(subscription);
    sendCustomerPlanEmail(user, subscription.plan, status === 'queued');
    if (clientType === 'mobile') {
      sendAdminPurchaseAlert(subscription, lunchDinner, status === 'queued', { manualReason: reason.trim(), paymentMethod });
    }

    res.status(201).json(subscription);
  } catch (error) {
    console.error('Error creating admin subscription:', error);
    res.status(500).json({ message: 'Internal Server Error', error: error.message });
  }
};

// Edit an existing subscription's core fields and/or nudge its meal counts
// (delta-based add/subtract, clamped at 0). Every call is logged with a
// required reason and a before/after snapshot.
const updateAdminSubscription = async (req, res) => {
  try {
    const admin = await requireAdmin(req, res);
    if (!admin) return;

    const { subscriptionId } = req.params;
    const { reason, fieldUpdates = {}, mealDeltas = {}, affectsRevenue } = req.body;
    const revenueAffected = affectsRevenue === true;

    if (!reason || !reason.trim()) {
      return res.status(400).json({ message: 'A reason is required for this action.' });
    }

    const sub = await Subscription.findById(subscriptionId);
    if (!sub) {
      return res.status(404).json({ message: 'Subscription not found' });
    }

    const nextPlan = fieldUpdates.plan !== undefined ? await findPlanByName(fieldUpdates.plan) : null;
    if (fieldUpdates.plan !== undefined && !nextPlan) {
      return res.status(400).json({ message: 'Choose one of the existing plans.' });
    }
    if (
      fieldUpdates.dinnerCarbType !== undefined &&
      fieldUpdates.dinnerCarbType &&
      fieldUpdates.dinnerCarbType !== sub.dinnerCarbType &&
      !(await findCarbType(fieldUpdates.dinnerCarbType))
    ) {
      return res.status(400).json({ message: 'Choose one of the existing carb types for dinner.' });
    }
    if (fieldUpdates.carbType !== undefined && fieldUpdates.carbType !== sub.carbType && !(await findCarbType(fieldUpdates.carbType))) {
      return res.status(400).json({ message: 'Choose one of the existing carb types.' });
    }
    if (fieldUpdates.mealType !== undefined && !VALID_MEAL_TYPES.includes(fieldUpdates.mealType)) {
      return res.status(400).json({ message: `mealType must be one of: ${VALID_MEAL_TYPES.join(', ')}` });
    }
    if (fieldUpdates.status !== undefined && !VALID_STATUSES.includes(fieldUpdates.status)) {
      return res.status(400).json({ message: `status must be one of: ${VALID_STATUSES.join(', ')}` });
    }
    if (fieldUpdates.paymentMethod !== undefined && fieldUpdates.paymentMethod && !VALID_PAYMENT_METHODS.includes(fieldUpdates.paymentMethod)) {
      return res.status(400).json({ message: `paymentMethod must be one of: ${VALID_PAYMENT_METHODS.join(', ')}` });
    }
    if (fieldUpdates.subscriptionStartDate !== undefined) {
      if (sub.status === 'queued') {
        return res.status(400).json({
          message: 'Cannot set a start date on a queued plan — it gets set automatically to whichever date it actually activates on.'
        });
      }
      const parsedStartDate = parseCalendarDate(fieldUpdates.subscriptionStartDate);
      if (Number.isNaN(parsedStartDate.getTime())) {
        return res.status(400).json({ message: 'subscriptionStartDate must be a valid date.' });
      }
    }

    const before = snapshot(sub);

    if (nextPlan && nextPlan.name !== sub.plan) {
      sub.plan = nextPlan.name;
      sub.pricePerMeal = pricePerMealOfPlan(nextPlan, lunchDinnerOfSub(sub));
    }
    if (fieldUpdates.carbType !== undefined) sub.carbType = fieldUpdates.carbType;
    if (fieldUpdates.dinnerCarbType !== undefined) {
      sub.dinnerCarbType = fieldUpdates.dinnerCarbType && fieldUpdates.dinnerCarbType !== sub.carbType ? fieldUpdates.dinnerCarbType : '';
    } else if (fieldUpdates.carbType !== undefined && sub.dinnerCarbType === sub.carbType) {
      sub.dinnerCarbType = '';
    }
    if (fieldUpdates.mealType !== undefined) sub.mealType = fieldUpdates.mealType;
    if (fieldUpdates.allergy !== undefined) sub.allergy = fieldUpdates.allergy;
    if (fieldUpdates.spiceLevel !== undefined || fieldUpdates.flavourPreferences !== undefined) {
      const taste = await cleanTastePreferences({
        spiceLevel: fieldUpdates.spiceLevel,
        flavourPreferences: fieldUpdates.flavourPreferences
      });
      if (fieldUpdates.spiceLevel !== undefined) sub.spiceLevel = taste.spiceLevel;
      if (fieldUpdates.flavourPreferences !== undefined) sub.flavourPreferences = taste.flavourPreferences;
    }
    if (fieldUpdates.paymentMethod !== undefined) sub.paymentMethod = fieldUpdates.paymentMethod || undefined;
    if (fieldUpdates.paymentId !== undefined) sub.paymentId = fieldUpdates.paymentId;
    if (fieldUpdates.subscriptionStartDate !== undefined) sub.subscriptionStartDate = parseCalendarDate(fieldUpdates.subscriptionStartDate);

    // Meal count deltas (+/-), clamped so a subtract can never go negative.
    // Adding to today's lunch/dinner bucket after that meal's cutoff time
    // reroutes into the next-day bucket instead — same rule the customer
    // purchase flow and new-subscription creation already apply, so a meal
    // added here can't slip into today's already-closed delivery list.
    const currentTimeInMinutes = currentISTMinutesSinceMidnight();
    const lunchCutoffPassed = currentTimeInMinutes > LUNCH_CUTOFF_MINUTES;
    const dinnerCutoffPassed = currentTimeInMinutes > DINNER_CUTOFF_MINUTES;

    const MEAL_FIELD_LABELS = {
      lunchMeals: 'Lunch',
      dinnerMeals: 'Dinner',
      nextDayLunchMeals: 'Next-Day Lunch',
      nextDayDinnerMeals: 'Next-Day Dinner'
    };
    let netDelta = 0;
    const mealChangeSummaries = [];
    MEAL_COUNT_FIELDS.forEach((field) => {
      const delta = Number(mealDeltas[field]);
      if (delta) {
        let targetField = field;
        if (delta > 0 && field === 'lunchMeals' && lunchCutoffPassed) {
          targetField = 'nextDayLunchMeals';
        } else if (delta > 0 && field === 'dinnerMeals' && dinnerCutoffPassed) {
          targetField = 'nextDayDinnerMeals';
        }
        const before2 = sub[targetField] || 0;
        sub[targetField] = Math.max(0, before2 + delta);
        const actualChange = sub[targetField] - before2;
        netDelta += actualChange;
        if (actualChange !== 0) {
          mealChangeSummaries.push(`${MEAL_FIELD_LABELS[targetField]} ${actualChange > 0 ? '+' : ''}${actualChange}`);
        }
      }
    });
    if (netDelta !== 0 && revenueAffected) {
      sub.totalMeals = Math.max(0, (sub.totalMeals || 0) + netDelta);
    }

    let endedActivePlan = false;
    if (fieldUpdates.status !== undefined && fieldUpdates.status !== sub.status) {
      const wasActive = sub.status === 'active';
      const wasEnded = ['cancelled', 'completed'].includes(sub.status);
      sub.status = fieldUpdates.status;
      if (['cancelled', 'completed'].includes(sub.status)) {
        if (!wasEnded || !sub.endedAt) {
          sub.endedAt = new Date();
          sub.endedAtEstimated = false;
        }
      } else {
        sub.endedAt = null;
        sub.endedAtEstimated = false;
      }

      if (wasActive && ['cancelled', 'completed'].includes(sub.status)) {
        sub.lunchMeals = 0;
        sub.dinnerMeals = 0;
        sub.nextDayLunchMeals = 0;
        sub.nextDayDinnerMeals = 0;
        endedActivePlan = true;
      }
    }

    await sub.save();

    await logAction({
      admin,
      userId: sub.userId,
      subscriptionId: sub._id,
      action: 'update',
      reason,
      before,
      after: snapshot(sub),
      revenueAffected: netDelta !== 0 ? revenueAffected : undefined
    });

    // Surfaced to the customer's own Meal Tracking feed too, not just the
    // admin-only audit log — a meal count changing is something they should
    // be able to see happened, even if they don't see the internal reason.
    if (mealChangeSummaries.length > 0) {
      await Activity.create({
        userId: sub.userId,
        date: new Date(),
        description: `Meal count updated: ${mealChangeSummaries.join(', ')}`,
        category: 'meal_count'
      });
    }

    if (endedActivePlan) {
      try {
        await promoteQueuedPlanFor(sub);
      } catch (error) {
        console.error('Error activating the queued plan after ending a subscription:', error);
      }
    }

    let result = sub;
    const isExhausted = sub.status === 'active' && MEAL_COUNT_FIELDS.every((field) => !sub[field]);
    if (isExhausted) {
      try {
        await activateNextQueuedPlan();
        result = (await Subscription.findById(sub._id)) || sub;
      } catch (error) {
        console.error('Error completing exhausted subscription:', error);
      }
    }

    res.json(result);
  } catch (error) {
    console.error('Error updating admin subscription:', error);
    res.status(500).json({ message: 'Internal Server Error', error: error.message });
  }
};

const getSubscriptionAuditLogs = async (req, res) => {
  try {
    const admin = await requireAdmin(req, res);
    if (!admin) return;

    const { userId, subscriptionId, adminId, action, startDate, endDate, page = 1, limit = 50 } = req.query;
    const query = {};
    if (userId) query.userId = userId;
    if (subscriptionId) query.subscriptionId = subscriptionId;
    if (adminId) query.adminId = adminId;
    if (action) query.action = action;
    if (startDate || endDate) {
      query.createdAt = {};
      if (startDate) query.createdAt.$gte = istDayBoundsUTC(startDate).start;
      if (endDate) query.createdAt.$lte = istDayBoundsUTC(endDate).end;
    }

    const pageNum = Math.max(1, Number(page) || 1);
    const limitNum = Math.min(200, Math.max(1, Number(limit) || 50));
    const skip = (pageNum - 1) * limitNum;

    const [logs, total] = await Promise.all([
      SubscriptionAuditLog.find(query)
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(limitNum)
        .populate('userId', 'firstName lastName email mobile'),
      SubscriptionAuditLog.countDocuments(query)
    ]);

    res.json({ logs, total, page: pageNum, limit: limitNum });
  } catch (error) {
    console.error('Error fetching subscription audit logs:', error);
    res.status(500).json({ message: 'Internal Server Error', error: error.message });
  }
};

const closeAccount = async (req, res) => {
  try {
    const admin = await requireAdmin(req, res);
    if (!admin) return;

    const reason = (req.body.reason || '').trim();
    if (!reason) {
      return res.status(400).json({ message: 'A reason is required to close an account.' });
    }

    const user = await User.findById(req.params.userId);
    if (!user) {
      return res.status(404).json({ message: 'User not found.' });
    }

    const openSubs = await Subscription.find({ userId: user._id, status: { $in: ['active', 'queued'] } });
    for (const sub of openSubs) {
      const before = snapshot(sub);
      sub.status = 'cancelled';
      sub.endedAt = new Date();
      sub.endedAtEstimated = false;
      sub.lunchMeals = 0;
      sub.dinnerMeals = 0;
      sub.nextDayLunchMeals = 0;
      sub.nextDayDinnerMeals = 0;
      await sub.save();

      await logAction({
        admin,
        userId: user._id,
        subscriptionId: sub._id,
        action: 'cancel',
        reason: `Account closed: ${reason}`,
        before,
        after: snapshot(sub)
      });
    }

    const deletedRequests = await MealCancellation.deleteMany({ userId: user._id });

    res.json({
      subscriptionsClosed: openSubs.length,
      cancellationRequestsDeleted: deletedRequests.deletedCount
    });
  } catch (error) {
    console.error('Error closing account:', error);
    res.status(500).json({ message: 'Internal Server Error', error: error.message });
  }
};

module.exports = {
  createAdminSubscription,
  updateAdminSubscription,
  getSubscriptionAuditLogs,
  closeAccount
};
