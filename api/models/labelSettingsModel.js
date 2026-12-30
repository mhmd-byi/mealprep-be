const mongoose = require('mongoose');
const Schema = mongoose.Schema;

const labelSettingsSchema = new Schema(
  {
    design: { type: Schema.Types.Mixed, default: {} },
    updatedById: { type: Schema.Types.ObjectId, default: null },
    updatedByName: { type: String, default: '' }
  },
  { timestamps: true, minimize: false }
);

module.exports = mongoose.model('LabelSettings', labelSettingsSchema);
