const mongoose = require('mongoose');

const salesLeadSchema = new mongoose.Schema(
  {
    companyName: {
      type: String,
      required: true,
      trim: true
    },
    contactPerson: {
      type: String,
      default: '',
      trim: true
    },
    phone: {
      type: String,
      required: true,
      trim: true
    },
    phoneNormalized: {
      type: String,
      default: '',
      trim: true,
      index: true
    },
    email: {
      type: String,
      default: '',
      trim: true,
      lowercase: true
    },
    governorate: {
      type: String,
      default: 'الشرقية',
      trim: true
    },
    area: {
      type: String,
      default: 'العاشر من رمضان',
      trim: true
    },
    suggestedPlan: {
      type: String,
      enum: ['Basic', 'Gold', 'Platinum'],
      default: 'Basic'
    },
    notes: {
      type: String,
      default: '',
      trim: true
    },
    assignedToUserId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true
    },
    teamId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'SalesTeam',
      required: true,
      index: true
    },
    sentByAdminId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true
    },
    status: {
      type: String,
      enum: ['assigned', 'converted', 'cancelled'],
      default: 'assigned',
      index: true
    },
    convertedCompanyId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Company',
      default: null
    },
    convertedSaleId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'SalesSale',
      default: null
    },
    convertedAt: {
      type: Date,
      default: null
    }
  },
  { timestamps: true }
);

salesLeadSchema.index({ assignedToUserId: 1, status: 1, createdAt: -1 });
salesLeadSchema.index({ teamId: 1, createdAt: -1 });

module.exports = mongoose.model('SalesLead', salesLeadSchema);
