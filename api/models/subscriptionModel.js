const mongoose = require('mongoose');
const Schema = mongoose.Schema;

const subscriptionSchema = new Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Users',
      required: true
    },
    subscriptionStartDate: {
      type: Date,
      required: true,
      default: Date.now
    },
    plan: {
      type: String,
      required: true
    },
    lunchMeals: {
      type: Number,
      required: true
    },
    dinnerMeals: {
      type: Number,
      required: true
    },
    // New fields for next-day meals
    nextDayLunchMeals: {
      type: Number,
      default: 0
    },
    nextDayDinnerMeals: {
      type: Number,
      default: 0
    },
    totalMeals: {
      type: Number,
      required: true
    },
    mealType: {
      type: String,
      required: true
    },
    carbType: {
      type: String,
      required: true
    },
    dinnerCarbType: {
      type: String,
      default: ''
    },
    paymentId: { type: String },
    // Only set for admin-created subscriptions (Razorpay purchases already
    // carry their own paymentId/orderId and don't need this).
    paymentMethod: {
      type: String,
      enum: ['Cash', 'UPI', 'Card', 'Bank Transfer']
    },
    orderId: { type: String },
    pricePerMeal: { type: Number, default: null },
    listPrice: { type: Number, default: null },
    couponCode: { type: String, default: '' },
    couponDiscount: { type: Number, default: 0 },
    walletUsed: { type: Number, default: 0 },
    endedAt: { type: Date, default: null },
    endedAtEstimated: { type: Boolean, default: false },
    refundId: { type: String },
    mealStartDate: { type: String },
    allergy: { type: String, default: "" },
    spiceLevel: { type: String, default: '' },
    flavourPreferences: { type: [String], default: [] },
    // 'active' = currently delivering, 'queued' = waiting for current to finish, 'completed' = meals exhausted
    status: {
      type: String,
      enum: ['active', 'queued', 'completed', 'cancelled'],
      default: 'active'
    },
    // Tracks which expiration-reminder emails (and, separately, WhatsApp
    // messages) have already gone out for this subscription, so the daily
    // reminder job never sends the same one twice. Email and WhatsApp are
    // independent flags per threshold so one channel failing never blocks
    // or duplicates the other.
    remindersSent: {
      sevenDay: { type: Boolean, default: false },
      threeDay: { type: Boolean, default: false },
      oneDay: { type: Boolean, default: false },
      sevenDayWhatsapp: { type: Boolean, default: false },
      threeDayWhatsapp: { type: Boolean, default: false },
      oneDayWhatsapp: { type: Boolean, default: false }
    }
  },
  {
    timestamps: true
  }
);

module.exports = mongoose.model('Subscription', subscriptionSchema);
