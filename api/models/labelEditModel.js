const mongoose = require('mongoose');
const Schema = mongoose.Schema;

const labelEditSchema = new Schema(
  {
    date: { type: Date, required: true },
    slot: { type: String, enum: ['lunch', 'dinner'], required: true },
    userId: { type: Schema.Types.ObjectId, ref: 'Users', required: true },
    fields: { type: Schema.Types.Mixed, default: {} },
    updatedById: { type: Schema.Types.ObjectId, default: null },
    updatedByName: { type: String, default: '' }
  },
  { timestamps: true, minimize: false }
);

labelEditSchema.index({ date: 1, slot: 1, userId: 1 }, { unique: true });
labelEditSchema.index({ userId: 1 });

module.exports = mongoose.model('LabelEdit', labelEditSchema);
