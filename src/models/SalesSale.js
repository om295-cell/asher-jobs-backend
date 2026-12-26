const mongoose = require('mongoose');

const salesSaleSchema = new mongoose.Schema(
  {
    companyId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Company',
      default: null,
      index: true
    },
    companyName: {
      type: String,
      default: '',
      trim: true
    },
    companyPhone: {
      type: String,
      default: '',
      trim: true
    },
    // User credited with this sale (agent or team leader)
    salesUserId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true
    },
    salesRole: {
      type: String,
      enum: ['sales_leader', 'sales_agent'],
      required: true
    },
    teamId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'SalesTeam',
      required: true,
      index: true
    },
    // Who actually submitted the action (differs if TL assigned/sent a sale to an agent)
    createdByUserId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true
    },
    saleType: {
      type: String,
      enum: ['new_account', 'renewal', 'adjustment', 'refund'],
      required: true,
      index: true
    },
    paymentType: {
      type: String,
      enum: ['paid', 'free_exception', 'adjustment'],
      required: true,
      default: 'paid',
      index: true
    },
    planName: {
      type: String,
      enum: ['Basic', 'Gold', 'Platinum', 'Custom', 'Adjustment'],
      default: 'Basic'
    },
    durationDays: {
      type: Number,
      default: 30
    },
    amountEgp: {
      type: Number,
      required: true
    },
    isManualAdjustment: {
      type: Boolean,
      default: false,
      index: true
    },
    adjustmentReason: {
      type: String,
      default: '',
      trim: true
    },
    saleDate: {
      type: Date,
      default: Date.now,
      index: true
    },
    // Africa/Cairo calendar keys for fast, accurate daily/weekly/monthly/quarterly/yearly analytics
    cairoDate: {
      type: String,
      required: true,
      index: true // YYYY-MM-DD
    },
    cairoMonth: {
      type: String,
      required: true,
      index: true // YYYY-MM
    },
    cairoQuarter: {
      type: String,
      required: true,
      index: true // YYYY-Q1..Q4
    },
    cairoYear: {
      type: String,
      required: true,
      index: true // YYYY
    },
    notes: {
      type: String,
      default: '',
      trim: true
    },
    freeExceptionRequestId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'FreeSubscriptionRequest',
      default: null
    }
  },
  { timestamps: true }
);

salesSaleSchema.index({ teamId: 1, cairoMonth: 1 });
salesSaleSchema.index({ salesUserId: 1, cairoMonth: 1 });
salesSaleSchema.index({ cairoDate: 1, paymentType: 1 });

module.exports = mongoose.model('SalesSale', salesSaleSchema);
