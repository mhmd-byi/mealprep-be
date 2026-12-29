const mongoose = require('mongoose');
const Schema = mongoose.Schema;

const mealTagOptionSchema = new Schema(
  {
    group: { type: String, enum: ['cuisine', 'cookingStyle', 'dishType'], required: true },
    label: { type: String, required: true, trim: true },
    sortOrder: { type: Number, default: 0 }
  },
  {
    timestamps: true
  }
);

mealTagOptionSchema.index({ group: 1, sortOrder: 1 });

module.exports = mongoose.model('MealTagOption', mealTagOptionSchema);
