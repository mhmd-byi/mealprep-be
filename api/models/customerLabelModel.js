const mongoose = require('mongoose');
const Schema = mongoose.Schema;

const customerLabelSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, ref: 'Users', required: true, unique: true },
    name: { type: String, default: '', maxlength: 60 },
    address: { type: String, default: '', maxlength: 200 },
    updatedById: { type: Schema.Types.ObjectId, default: null },
    updatedByName: { type: String, default: '' }
  },
  { timestamps: true }
);

module.exports = mongoose.model('CustomerLabel', customerLabelSchema);
