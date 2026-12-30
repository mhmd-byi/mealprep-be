const mongoose = require('mongoose');
const Schema = mongoose.Schema;

const mealItemSchema = new Schema({
  name: { type: String, required: true },
  weight: { type: String, required: true },
  type: { type: String, required: true },
  description: { type: String },
  imageUrl: { type: String, default: '' },
  category: { type: String, trim: true },
  nutrition: {
    kcal: { type: Number },
    protein: { type: Number },
    carbs: { type: Number },
    fat: { type: Number }
  },
  tags: [{ type: String, trim: true }],
  cuisines: [{ type: String, trim: true }],
  cookingStyles: [{ type: String, trim: true }],
  dishTypes: [{ type: String, trim: true }],
  libraryItemId: { type: Schema.Types.ObjectId, ref: 'MealLibraryItem' }
});

const mealSchema = new Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true
    },
    date: {
      type: Date,
      required: true
    },
    mealType: {
      type: String,
      required: true,
      enum: ['lunch', 'dinner']
    },
    items: [mealItemSchema],
    imageUrls: [{ type: String }]
  },
  {
    timestamps: true
  }
);

module.exports = mongoose.model('Meal', mealSchema);
