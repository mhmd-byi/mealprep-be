const mongoose = require('mongoose');
const Schema = mongoose.Schema;

const trainerProfileSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'Users', required: true, unique: true },
    active: { type: Boolean, default: true },
    rate: { type: Number, default: null, min: 0, max: 50 },
    gymName: { type: String, default: '', maxlength: 80 },
    activatedAt: { type: Date, default: null },
    updatedById: { type: Schema.Types.ObjectId, default: null },
    updatedByName: { type: String, default: '' }
  },
  { timestamps: true }
);

trainerProfileSchema.index({ active: 1 });

module.exports = mongoose.model('TrainerProfile', trainerProfileSchema);
