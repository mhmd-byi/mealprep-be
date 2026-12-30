const mongoose = require('mongoose');
const Schema = mongoose.Schema;

const KINDS = ['referral_reward', 'referral_bonus', 'purchase', 'refund', 'admin_adjust', 'reversal'];
const STATUSES = ['posted', 'held', 'released'];

const walletTransactionSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'Users', required: true },
    amount: { type: Number, required: true },
    kind: { type: String, enum: KINDS, required: true },
    status: { type: String, enum: STATUSES, default: 'posted' },
    note: { type: String, default: '', maxlength: 200 },
    orderId: { type: String, default: '' },
    subscriptionId: { type: Schema.Types.ObjectId, default: null },
    referralId: { type: Schema.Types.ObjectId, default: null },
    adminId: { type: Schema.Types.ObjectId, default: null },
    expiresAt: { type: Date, default: null }
  },
  { timestamps: true }
);

walletTransactionSchema.index({ userId: 1, status: 1, createdAt: -1 });
walletTransactionSchema.index({ orderId: 1 });
walletTransactionSchema.index({ subscriptionId: 1, kind: 1 });

module.exports = mongoose.model('WalletTransaction', walletTransactionSchema);
module.exports.KINDS = KINDS;
