const mongoose = require('mongoose');

const salesMonthlyArchiveSchema = new mongoose.Schema(
  {
    teamId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'SalesTeam',
      required: true,
      index: true
    },
    teamName: {
      type: String,
      required: true,
      trim: true
    },
    // Africa/Cairo closed month key, e.g. "2026-11"
    cairoMonth: {
      type: String,
      required: true,
      match: /^\d{4}-(0[1-9]|1[0-2])$/,
      index: true
    },
    cairoQuarter: {
      type: String,
      required: true
    },
    cairoYear: {
      type: String,
      required: true,
      index: true
    },
    configSnapshot: {
      commissionRatePct: { type: Number, default: 10 },
      tlTeamOverrideRatePct: { type: Number, default: 10 },
      tlSoloBonusRatePct: { type: Number, default: 10 },
      agentMonthlyTargetEgp: { type: Number, default: 25000 },
      netGiftEgp: { type: Number, default: 5000 }
    },
    totals: {
      agentsPaidSales: { type: Number, default: 0 },
      leaderOwnPaidSales: { type: Number, default: 0 },
      totalTeamPaidSales: { type: Number, default: 0 },
      countedSalesForCommission: { type: Number, default: 0 },
      totalDeals: { type: Number, default: 0 },
      totalFreeDeals: { type: Number, default: 0 },
      totalNewAccounts: { type: Number, default: 0 },
      totalRenewals: { type: Number, default: 0 },
      totalCommissionsAndGifts: { type: Number, default: 0 },
      allAgentsHitTarget: { type: Boolean, default: false }
    },
    // Exact Team Leader snapshot for the archived month
    leader: {
      type: mongoose.Schema.Types.Mixed,
      default: null
    },
    // Exact per-agent snapshots for the archived month
    agents: {
      type: [mongoose.Schema.Types.Mixed],
      default: []
    },
    // Compact ledger snapshot of all deals & adjustments belonging to this month
    salesSummary: {
      type: [
        {
          _id: false,
          saleId: { type: String, default: '' },
          companyName: { type: String, default: '' },
          companyPhone: { type: String, default: '' },
          salesUserId: { type: String, default: '' },
          salesUserName: { type: String, default: '' },
          salesRole: { type: String, default: '' },
          saleType: { type: String, default: '' },
          paymentType: { type: String, default: '' },
          planName: { type: String, default: '' },
          durationDays: { type: Number, default: 0 },
          amountEgp: { type: Number, default: 0 },
          isManualAdjustment: { type: Boolean, default: false },
          adjustmentReason: { type: String, default: '' },
          cairoDate: { type: String, default: '' },
          saleDate: { type: Date, default: null },
          notes: { type: String, default: '' }
        }
      ],
      default: []
    },
    archivedAt: {
      type: Date,
      default: Date.now
    },
    lastSyncedAt: {
      type: Date,
      default: Date.now
    },
    archivedBy: {
      type: String,
      enum: ['system', 'admin'],
      default: 'system'
    },
    syncCount: {
      type: Number,
      default: 1
    }
  },
  { timestamps: true }
);

salesMonthlyArchiveSchema.index({ teamId: 1, cairoMonth: 1 }, { unique: true });
salesMonthlyArchiveSchema.index({ cairoMonth: -1, teamName: 1 });

module.exports = mongoose.model('SalesMonthlyArchive', salesMonthlyArchiveSchema);
