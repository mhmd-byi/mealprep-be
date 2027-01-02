const mongoose = require('mongoose');
const Schema = mongoose.Schema;

const KINDS = ['referral_reward', 'referral_bonus', 'purchase', 'refund', 'admin_adjust', 'reversal', 'payout', 'commission'];
const STATUSES = ['posted', 'held', 'released', 'undone'];
const HIDDEN_FROM_CUSTOMER = ['payout'];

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
    paymentMethod: { type: String, default: '' },
    reference: { type: String, default: '', maxlength: 60 },
    paidOn: { type: Date, default: null },
    expenseId: { type: Schema.Types.ObjectId, default: null },
    adminName: { type: String, default: '' },
    undoneAt: { type: Date, default: null },
    undoneById: { type: Schema.Types.ObjectId, default: null },
    undoneByName: { type: String, default: '' },
    undoReason: { type: String, default: '', maxlength: 200 },
    memberId: { type: Schema.Types.ObjectId, default: null },
    planName: { type: String, default: '' },
    baseAmount: { type: Number, default: null },
    rate: { type: Number, default: null },
    dedupeKey: { type: String },
    expiresAt: { type: Date, default: null }
  },
  { timestamps: true }
);

walletTransactionSchema.index({ userId: 1, status: 1, createdAt: -1 });
walletTransactionSchema.index({ orderId: 1 });
walletTransactionSchema.index({ subscriptionId: 1, kind: 1 });
walletTransactionSchema.index({ kind: 1, createdAt: -1 });
walletTransactionSchema.index({ dedupeKey: 1 }, { unique: true, sparse: true });

module.exports = mongoose.model('WalletTransaction', walletTransactionSchema);
module.exports.KINDS = KINDS;
module.exports.HIDDEN_FROM_CUSTOMER = HIDDEN_FROM_CUSTOMER;
