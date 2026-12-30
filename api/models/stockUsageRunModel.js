const mongoose = require('mongoose');

const portionSchema = new mongoose.Schema(
  {
    dishName: { type: String },
    libraryItemId: { type: mongoose.Schema.Types.ObjectId, ref: 'MealLibraryItem', default: null },
    carbTypeSlug: { type: String },
    portions: { type: Number }
  },
  { _id: false }
);

const missingSchema = new mongoose.Schema(
  {
    dishName: { type: String },
    carbTypeSlug: { type: String },
    portions: { type: Number },
    reason: { type: String, enum: ['not_in_library', 'no_recipe', 'no_quantities'] }
  },
  { _id: false }
);

const stockUsageRunSchema = new mongoose.Schema(
  {
    date: { type: Date, required: true },
    slot: { type: String, enum: ['lunch', 'dinner'], required: true },
    mealsServed: { type: Number, default: 0 },
    hasMenu: { type: Boolean, default: false },
    portions: { type: [portionSchema], default: [] },
    missing: { type: [missingSchema], default: [] },
    itemsUsed: { type: Number, default: 0 },
    runBy: { type: String, default: 'auto' },
    runAt: { type: Date, default: Date.now }
  },
  { timestamps: true }
);

stockUsageRunSchema.index({ date: 1, slot: 1 }, { unique: true });

module.exports = mongoose.model('StockUsageRun', stockUsageRunSchema);
