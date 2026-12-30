const mongoose = require('mongoose');
const Schema = mongoose.Schema;

const referralSettingsSchema = new Schema(
  {
    enabled: { type: Boolean, default: false },
    referrerReward: { type: Number, default: 300, min: 0 },
    refereeReward: { type: Number, default: 200, min: 0 },
    minMeals: { type: Number, default: 6, min: 1 },
    monthlyCap: { type: Number, default: 10, min: 0 }
  },
  { timestamps: true }
);

module.exports = mongoose.model('ReferralSettings', referralSettingsSchema);
