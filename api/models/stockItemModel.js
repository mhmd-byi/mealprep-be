const mongoose = require('mongoose');

const STOCK_UNITS = ['kg', 'g', 'L', 'ml', 'pcs', 'packet', 'bunch', 'dozen', 'bottle', 'box'];

const stockItemSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 60 },
    categoryId: { type: mongoose.Schema.Types.ObjectId, ref: 'StockCategory', default: null },
    unit: { type: String, enum: STOCK_UNITS, required: true },
    reorderLevel: { type: Number, default: 0, min: 0 },
    isActive: { type: Boolean, default: true }
  },
  { timestamps: true }
);

const StockItem = mongoose.model('StockItem', stockItemSchema);

module.exports = StockItem;
module.exports.STOCK_UNITS = STOCK_UNITS;
