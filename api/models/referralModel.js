const mongoose = require('mongoose');
const Schema = mongoose.Schema;

const STATUSES = ['joined', 'rewarded', 'reversed'];

const referralSchema = new Schema(
  {
    referrerId: { type: Schema.Types.ObjectId, ref: 'Users', required: true },
    refereeId: { type: Schema.Types.ObjectId, ref: 'Users', required: true },
    code: { type: String, required: true },
    status: { type: String, enum: STATUSES, default: 'joined' },
    subscriptionId: { type: Schema.Types.ObjectId, default: null },
    referrerReward: { type: Number, default: 0 },
    refereeReward: { type: Number, default: 0 },
    note: { type: String, default: '', maxlength: 200 },
    rewardedAt: { type: Date, default: null },
    viaTrainer: { type: Boolean, default: false },
    commissionUntil: { type: Date, default: null },
    linkedById: { type: Schema.Types.ObjectId, default: null }
  },
  { timestamps: true }
);

referralSchema.index({ refereeId: 1 }, { unique: true });
referralSchema.index({ referrerId: 1, createdAt: -1 });
referralSchema.index({ status: 1, createdAt: -1 });

module.exports = mongoose.model('Referral', referralSchema);
