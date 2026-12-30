const mongoose = require('mongoose');

const BANNER_LINKS = ['', 'plans', 'food-menu', 'a-la-carte', 'macro-calculator', 'wallet', 'meal-tracking', 'my-billing', 'help'];

const dashboardBannerSchema = new mongoose.Schema(
  {
    imageUrl: { type: String, required: true, trim: true },
    buttonText: { type: String, default: '', trim: true, maxlength: 30 },
    buttonLink: { type: String, enum: BANNER_LINKS, default: '' },
    isActive: { type: Boolean, default: true },
    sortOrder: { type: Number, default: 0 }
  },
  { timestamps: true }
);

const DashboardBanner = mongoose.model('DashboardBanner', dashboardBannerSchema);

module.exports = DashboardBanner;
module.exports.BANNER_LINKS = BANNER_LINKS;
