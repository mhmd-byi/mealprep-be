const mongoose = require('mongoose');

const quantitySchema = new mongoose.Schema(
  {
    carbTypeSlug: { type: String, required: true },
    quantity: { type: Number, required: true, min: 0 }
  },
  { _id: false }
);

const lineSchema = new mongoose.Schema(
  {
    itemId: { type: mongoose.Schema.Types.ObjectId, ref: 'StockItem', required: true },
    quantities: { type: [quantitySchema], default: [] }
  },
  { _id: false }
);

const dishRecipeSchema = new mongoose.Schema(
  {
    libraryItemId: { type: mongoose.Schema.Types.ObjectId, ref: 'MealLibraryItem', required: true, unique: true },
    lines: { type: [lineSchema], default: [] },
    updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'Users', default: null }
  },
  { timestamps: true }
);

dishRecipeSchema.index({ 'lines.itemId': 1 });

module.exports = mongoose.model('DishRecipe', dishRecipeSchema);
