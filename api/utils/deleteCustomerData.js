const User = require('../models/userModel');
const Subscription = require('../models/subscriptionModel');
const SubscriptionAuditLog = require('../models/subscriptionAuditLogModel');
const AlacarteOrder = require('../models/alacarteOrderModel');
const Coupon = require('../models/couponModel');
const CouponRedemption = require('../models/couponRedemptionModel');
const MealDelivery = require('../models/mealDeliveryModel');
const MealCancellation = require('../models/mealcancellation');
const MealDietaryPreference = require('../models/mealDietaryPreferenceModel');
const CustomiseMeal = require('../models/customiseMealModel');
const Activity = require('../models/activityModel');
const Token = require('../models/token');
const DeviceToken = require('../models/deviceTokenModel');
const UserNotification = require('../models/userNotificationModel');
const Notification = require('../models/notificationModel');
const Note = require('../models/noteModel');
const ConfirmMobileOtp = require('../models/confirmMobileOtp');
const { deleteImageByUrl } = require('./s3Storage');
const WalletTransaction = require('../models/walletTransactionModel');
const Referral = require('../models/referralModel');
const CustomerLabel = require('../models/customerLabelModel');
const LabelEdit = require('../models/labelEditModel');
const TrainerProfile = require('../models/trainerProfileModel');

const countOf = (result) => (result && (result.deletedCount ?? result.nModified ?? result.modifiedCount)) || 0;

const deleteCustomerData = async (user) => {
  const userId = user._id;
  const idText = String(userId);
  const notes = await Note.find({ customerId: userId }, { attachments: 1 }).lean();

  const steps = {
    subscriptions: Subscription.deleteMany({ userId }),
    subscriptionAuditLogs: SubscriptionAuditLog.deleteMany({ userId, action: { $nin: SubscriptionAuditLog.KEPT_AFTER_ACCOUNT_DELETION } }),
    alacarteOrders: AlacarteOrder.deleteMany({ userId }),
    couponRedemptions: CouponRedemption.deleteMany({ userId }),
    walletTransactions: WalletTransaction.deleteMany({ userId }),
    referrals: Referral.deleteMany({ $or: [{ referrerId: userId }, { refereeId: userId }] }),
    couponCustomerLists: Coupon.updateMany({ customerIds: userId }, { $pull: { customerIds: userId } }),
    mealDeliveries: MealDelivery.deleteMany({ userId }),
    mealCancellations: MealCancellation.deleteMany({ userId }),
    mealDietaryPreferences: MealDietaryPreference.deleteMany({ userId }),
    customisedMeals: CustomiseMeal.deleteMany({ userId }),
    activities: Activity.deleteMany({ userId }),
    tokens: Token.deleteMany({ user: userId }),
    deviceTokens: DeviceToken.deleteMany({ userId }),
    userNotifications: UserNotification.deleteMany({ userId }),
    notificationAudiences: Notification.updateMany({ 'filter.userIds': idText }, { $pull: { 'filter.userIds': idText } }),
    customerNotes: Note.deleteMany({ customerId: userId }),
    customerLabels: CustomerLabel.deleteMany({ userId }),
    labelEdits: LabelEdit.deleteMany({ userId }),
    trainerProfiles: TrainerProfile.deleteMany({ userId }),
    mobileOtps: user.mobile ? ConfirmMobileOtp.deleteMany({ mobileNumber: user.mobile }) : Promise.resolve(null)
  };

  const keys = Object.keys(steps);
  const results = await Promise.all(keys.map((key) => steps[key]));
  const removed = Object.fromEntries(keys.map((key, index) => [key, countOf(results[index])]));

  const deletedUser = await User.deleteOne({ _id: userId });
  removed.user = countOf(deletedUser);

  const files = [user.profileImageUrl, ...notes.flatMap((note) => (note.attachments || []).map((attachment) => attachment.url))].filter(Boolean);
  await Promise.all(files.map((url) => deleteImageByUrl(url)));
  removed.files = files.length;

  return removed;
};

module.exports = { deleteCustomerData };
