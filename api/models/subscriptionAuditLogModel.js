const mongoose = require('mongoose');
const Schema = mongoose.Schema;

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
        return this.action !== 'delete_account';
      }
    },
    action: {
      type: String,
      enum: ['create', 'update', 'cancel', 'delete_account'],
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
