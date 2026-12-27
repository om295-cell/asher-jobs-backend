const mongoose = require('mongoose');

const salesConfigSchema = new mongoose.Schema(
  {
    key: {
      type: String,
      default: 'default',
      unique: true
    },
    // Agent commission % on their paid sales value (default 10%)
    commissionRatePct: {
      type: Number,
      default: 10,
      min: 0,
      max: 100
    },
    // Team Leader commission % over all sales agents' paid sales in his team (default 10%)
    tlTeamOverrideRatePct: {
      type: Number,
      default: 10,
      min: 0,
      max: 100
    },
    // Team Leader commission % on his own sales once ALL agents hit target (default 10%)
    tlSoloBonusRatePct: {
      type: Number,
      default: 10,
      min: 0,
      max: 100
    },
    // Monthly sales target in EGP per agent (repeatable: every target multiple earns netGiftEgp for agent & TL)
    agentMonthlyTargetEgp: {
      type: Number,
      default: 25000,
      min: 0
    },
    // Optional: 1-month net gift awarded when an agent reaches their monthly target (default 5000 EGP)
    netGiftEgp: {
      type: Number,
      default: 5000,
      min: 0
    },
    // Free 1-month exception limits
    monthlyFreeExceptionsLimit: {
      type: Number,
      default: 2,
      min: 0
    },
    annualCompanyFreeLimit: {
      type: Number,
      default: 2,
      min: 0
    },
    updatedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null
    }
  },
  { timestamps: true }
);

module.exports = mongoose.model('SalesConfig', salesConfigSchema);
