const mongoose = require('mongoose');
const Schema = mongoose.Schema;

const DISCOUNT_TYPES = ['percent', 'flat'];
const PLAN_SCOPES = ['all', 'some', 'none'];
const AUDIENCES = ['all', 'new', 'renewal', 'selected'];

const couponSchema = new Schema(
  {
    code: { type: String, required: true, unique: true, uppercase: true, trim: true },
    title: { type: String, default: '', maxlength: 80 },
    discountType: { type: String, enum: DISCOUNT_TYPES, required: true },
    value: { type: Number, required: true },
    maxDiscount: { type: Number, default: null },
    minOrder: { type: Number, default: 0 },
    planScope: { type: String, enum: PLAN_SCOPES, default: 'all' },
    planNames: { type: [String], default: [] },
    alacarte: { type: Boolean, default: false },
    audience: { type: String, enum: AUDIENCES, default: 'all' },
    customerIds: { type: [{ type: Schema.Types.ObjectId, ref: 'Users' }], default: [] },
    totalLimit: { type: Number, default: null },
    perCustomerLimit: { type: Number, default: 1 },
    startDate: { type: Date, required: true },
    endDate: { type: Date, default: null },
    showInOffers: { type: Boolean, default: true },
    isActive: { type: Boolean, default: true },
    createdBy: { type: Schema.Types.ObjectId, ref: 'Users', default: null }
  },
  { timestamps: true }
);

couponSchema.index({ isActive: 1, showInOffers: 1, startDate: 1 });

module.exports = mongoose.model('Coupon', couponSchema);
module.exports.DISCOUNT_TYPES = DISCOUNT_TYPES;
module.exports.PLAN_SCOPES = PLAN_SCOPES;
module.exports.AUDIENCES = AUDIENCES;
