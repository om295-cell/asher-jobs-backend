const mongoose = require('mongoose');

const freeSubscriptionRequestSchema = new mongoose.Schema(
  {
    teamId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'SalesTeam',
      required: true,
      index: true
    },
    requestedByUserId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true
    },
    teamLeaderId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null,
      index: true
    },
    requestType: {
      type: String,
      enum: ['new_account', 'renewal'],
      required: true
    },
    targetCompanyId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Company',
      default: null,
      index: true
    },
    targetCompanyName: {
      type: String,
      default: '',
      trim: true
    },
    targetCompanyPhone: {
      type: String,
      default: '',
      trim: true
    },
    newCompanyPayload: {
      companyName: { type: String, default: '' },
      contactPerson: { type: String, default: '' },
      email: { type: String, default: '' },
      phone: { type: String, default: '' },
      accountType: { type: String, enum: ['company', 'individual_hr'], default: 'company' },
      governorate: { type: String, default: 'الشرقية' },
      area: { type: String, default: 'العاشر من رمضان' }
    },
    planName: {
      type: String,
      enum: ['Basic', 'Gold', 'Platinum'],
      default: 'Basic'
    },
    durationDays: {
      type: Number,
      default: 30
    },
    reason: {
      type: String,
      required: true,
      trim: true,
      minlength: 5,
      maxlength: 1000
    },
    status: {
      type: String,
      enum: ['pending', 'approved', 'rejected'],
      default: 'pending',
      index: true
    },
    reviewedByUserId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null
    },
    reviewedAt: {
      type: Date,
      default: null
    },
    reviewNotes: {
      type: String,
      default: '',
      trim: true
    },
    cairoDate: {
      type: String,
      required: true
    },
    cairoMonth: {
      type: String,
      required: true,
      index: true
    }
  },
  { timestamps: true }
);

freeSubscriptionRequestSchema.index({ requestedByUserId: 1, cairoMonth: 1, status: 1 });
freeSubscriptionRequestSchema.index({ teamId: 1, status: 1, createdAt: -1 });

module.exports = mongoose.model('FreeSubscriptionRequest', freeSubscriptionRequestSchema);
