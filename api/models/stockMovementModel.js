const mongoose = require('mongoose');

const MOVEMENT_KINDS = ['opening', 'purchase', 'usage', 'wastage', 'adjustment'];

const breakdownSchema = new mongoose.Schema(
  {
    dishName: { type: String },
    libraryItemId: { type: mongoose.Schema.Types.ObjectId, ref: 'MealLibraryItem' },
    carbTypeSlug: { type: String },
    portions: { type: Number },
    quantity: { type: Number }
  },
  { _id: false }
);

const stockMovementSchema = new mongoose.Schema(
  {
    itemId: { type: mongoose.Schema.Types.ObjectId, ref: 'StockItem', required: true },
    date: { type: Date, required: true },
    kind: { type: String, enum: MOVEMENT_KINDS, required: true },
    quantity: { type: Number, required: true },
    unitCost: { type: Number, default: 0 },
    amount: { type: Number, default: 0 },
    supplier: { type: String, default: '', trim: true, maxlength: 80 },
    note: { type: String, default: '', trim: true, maxlength: 300 },
    paymentMethod: { type: String, default: '' },
    expenseId: { type: mongoose.Schema.Types.ObjectId, ref: 'Expense', default: null },
    usageRunId: { type: mongoose.Schema.Types.ObjectId, ref: 'StockUsageRun', default: null },
    slot: { type: String, default: '' },
    breakdown: { type: [breakdownSchema], default: undefined },
    countedQuantity: { type: Number },
    systemQuantity: { type: Number },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'Users', default: null },
    createdByName: { type: String, default: '' }
  },
  { timestamps: true }
);

stockMovementSchema.index({ itemId: 1, date: 1 });
stockMovementSchema.index({ kind: 1, date: -1 });
stockMovementSchema.index({ usageRunId: 1 });

const StockMovement = mongoose.model('StockMovement', stockMovementSchema);

module.exports = StockMovement;
module.exports.MOVEMENT_KINDS = MOVEMENT_KINDS;
