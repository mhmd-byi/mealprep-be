const mongoose = require('mongoose');
const Schema = mongoose.Schema;

const WALLET_ACTIONS = ['wallet_payout', 'wallet_payout_undo', 'wallet_adjust'];
const TRAINER_ACTIONS = ['trainer_update', 'trainer_link'];
const KEPT_AFTER_ACCOUNT_DELETION = ['delete_account', 'wallet_payout', 'wallet_payout_undo'];

const subscriptionAuditLogSchema = new Schema(
  {
    actor: { type: String, enum: ['admin', 'customer'], default: 'admin' },
    adminId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Users',
      required: function () {
        return this.actor !== 'customer';
      }
    },
    // Snapshot admin identity at the time of the action, so the log stays
    // readable even if the admin's account is later renamed or removed.
    adminName: {
      type: String,
      required: function () {
        return this.actor !== 'customer';
      }
    },
    adminEmail: {
      type: String,
      required: function () {
        return this.actor !== 'customer';
      }
    },
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Users',
      required: true
    },
    customerName: { type: String },
    customerEmail: { type: String },
    customerMobile: { type: String },
    subscriptionId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Subscription',
      required: function () {
        return this.action !== 'delete_account' && !WALLET_ACTIONS.includes(this.action) && !TRAINER_ACTIONS.includes(this.action);
      }
    },
    action: {
      type: String,
      enum: ['create', 'update', 'cancel', 'delete_account', ...WALLET_ACTIONS, ...TRAINER_ACTIONS],
      required: true
    },
    reason: {
      type: String,
      required: true
    },
    revenueAffected: { type: Boolean },
    before: { type: Schema.Types.Mixed, default: null },
    after: { type: Schema.Types.Mixed, default: null }
  },
  {
    timestamps: true
  }
);

module.exports = mongoose.model('SubscriptionAuditLog', subscriptionAuditLogSchema);
module.exports.WALLET_ACTIONS = WALLET_ACTIONS;
module.exports.TRAINER_ACTIONS = TRAINER_ACTIONS;
module.exports.KEPT_AFTER_ACCOUNT_DELETION = KEPT_AFTER_ACCOUNT_DELETION;
