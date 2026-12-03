const mongoose = require('mongoose');
const Schema = mongoose.Schema;

const STATUSES = ['pending', 'used', 'released'];
const KINDS = ['plan', 'alacarte'];

const couponRedemptionSchema = new Schema(
  {
    couponId: { type: Schema.Types.ObjectId, ref: 'Coupon', required: true },
    code: { type: String, required: true },
    userId: { type: Schema.Types.ObjectId, ref: 'Users', required: true },
    customerName: { type: String, default: '' },
    mobile: { type: String, default: '' },
    kind: { type: String, enum: KINDS, required: true },
    itemLabel: { type: String, default: '' },
    listPrice: { type: Number, required: true },
    discount: { type: Number, required: true },
    paid: { type: Number, required: true },
    newCustomer: { type: Boolean, default: false },
    razorpayOrderId: { type: String, required: true },
    refId: { type: Schema.Types.ObjectId, default: null },
    paymentId: { type: String, default: '' },
    status: { type: String, enum: STATUSES, default: 'pending' },
    usedAt: { type: Date, default: null }
  },
  { timestamps: true }
);

couponRedemptionSchema.index({ razorpayOrderId: 1 }, { unique: true });
couponRedemptionSchema.index({ couponId: 1, status: 1, createdAt: -1 });
couponRedemptionSchema.index({ userId: 1, couponId: 1, status: 1 });
couponRedemptionSchema.index({ status: 1, usedAt: 1 });

module.exports = mongoose.model('CouponRedemption', couponRedemptionSchema);
module.exports.STATUSES = STATUSES;
module.exports.KINDS = KINDS;
