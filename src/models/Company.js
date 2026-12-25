const mongoose = require('mongoose');

const companySchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      unique: true,
      index: true
    },
    companyName: {
      type: String,
      required: true,
      trim: true
    },
    email: {
      type: String,
      required: true,
      lowercase: true,
      trim: true,
      index: true
    },
    phone: {
      type: String,
      required: true,
      trim: true
    },
    phoneNormalized: {
      type: String,
      trim: true
    },
    address: {
      type: String,
      trim: true,
      default: ''
    },
    governorate: {
      type: String,
      trim: true,
      default: 'Sharqia'
    },
    area: {
      type: String,
      trim: true,
      default: '10th of Ramadan'
    },
    industry: {
      type: String,
      trim: true,
      default: 'Industrial & Manufacturing'
    },
    website: {
      type: String,
      trim: true,
      default: ''
    },
    contactPerson: {
      type: String,
      trim: true,
      default: ''
    },
    contactPersonPhone: {
      type: String,
      trim: true,
      default: ''
    },
    accountType: {
      type: String,
      enum: ['company', 'individual_hr'],
      default: 'company',
      index: true
    },
    verificationMethod: {
      type: String,
      enum: ['manual', 'verified_by_company'],
      default: 'manual',
      index: true
    },
    verifiedByCompanyId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Company',
      default: null,
      index: true
    },
    verifiedAt: {
      type: Date
    },
    verificationStatus: {
      type: String,
      enum: ['Pending', 'Approved', 'Rejected', 'Suspended', 'Blocked'],
      default: 'Pending',
      index: true
    },
    rejectionReason: {
      type: String,
      default: ''
    },
    approvedAt: {
      type: Date
    },
    approvedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User'
    },
    accountStatus: {
      type: String,
      enum: ['active', 'on_hold', 'suspended', 'banned', 'removed'],
      default: 'active',
      index: true
    },
    mustChangePassword: {
      type: Boolean,
      default: false
    },
    createdByAdmin: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User'
    },
    // Sales Team Attribution & Free Exception Tracking
    createdBySalesUserId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
      index: true
    },
    assignedToSalesUserId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
      index: true
    },
    salesTeamId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'SalesTeam',
      default: null,
      index: true
    },
    freeExceptionsGrantedAt: {
      type: [Date],
      default: []
    },
    // Dummy 2-hour / 1-use trial account tracking (1 per phone per year; TL exception only if unused)
    isDummyTrial: {
      type: Boolean,
      default: false,
      index: true
    },
    dummyTrialPhoneNormalized: {
      type: String,
      default: '',
      index: true
    },
    dummyTrialExpiresAt: {
      type: Date,
      default: null
    },
    dummyTrialUsed: {
      type: Boolean,
      default: false
    },
    dummyTrialUsedAt: {
      type: Date,
      default: null
    },
    dummyTrialCreatedBySalesUserId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null
    },
    dummyTrialTeamId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'SalesTeam',
      default: null,
      index: true
    },
    dummyTrialIsException: {
      type: Boolean,
      default: false
    },
    dummyTrialLeaderSeenAt: {
      type: Date,
      default: null
    },
    dummyTrialNotes: {
      type: String,
      default: ''
    },
    subscriptionStatus: {
      type: String,
      enum: ['active', 'inactive', 'expired'],
      default: 'active',
      index: true
    },
    subscriptionPlan: {
      type: String,
      enum: ['Basic', 'Gold', 'Platinum', 'Free', 'Custom'],
      default: 'Basic',
      index: true
    },
    subscriptionStartDate: {
      type: Date,
      default: Date.now
    },
    subscriptionEndDate: {
      type: Date,
      default: () => new Date(Date.now() + 30 * 24 * 60 * 60 * 1000) // 30 days
    },
    subscriptionPaymentOrderId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'PaymentOrder',
      default: null,
      index: true
    },
    subscriptionPriceEgp: {
      type: Number,
      default: 0
    },
    paymentMethod: {
      type: String,
      enum: ['online', 'cash', 'free'],
      default: 'cash'
    },
    monthlyPriceEgp: {
      type: Number,
      default: 0
    },
    searchesUsed: {
      type: Number,
      default: 0
    },
    searchLimit: {
      type: Number,
      default: 100
    },
    exportsUsed: {
      type: Number,
      default: 0
    },
    exportLimit: {
      type: Number,
      default: 20
    },
    viewsUsed: {
      type: Number,
      default: 0
    },
    viewLimit: {
      type: Number,
      default: 200
    },
    isBlocked: {
      type: Boolean,
      default: false,
      index: true
    },
    blockReason: {
      type: String,
      default: ''
    },
    isDeleted: {
      type: Boolean,
      default: false,
      index: true
    },
    deletedAt: {
      type: Date
    }
  },
  {
    timestamps: true
  }
);

companySchema.index({ isDeleted: 1, createdAt: -1 });
companySchema.index({ verificationStatus: 1, isDeleted: 1, createdAt: -1 });
companySchema.index({ subscriptionStatus: 1, isDeleted: 1, createdAt: -1 });
companySchema.index({ verificationStatus: 1, subscriptionStatus: 1, isBlocked: 1 });

module.exports = mongoose.model('Company', companySchema);
