const mongoose = require('mongoose');

const adminNotificationSchema = new mongoose.Schema(
  {
    type: {
      type: String,
      enum: ['CHAIN_LINKED_RECOMMENDATION', 'PHONE_CONFLICT_DIFFERENT_NAMES', 'INSTAPAY_PAYMENT_CLICK', 'DUMMY_TRIAL_CREATED', 'SALES_COMPANY_PASSWORD_RESET', 'GENERAL'],
      required: true,
      index: true
    },
    title: {
      type: String,
      required: true
    },
    message: {
      type: String,
      required: true
    },
    priority: {
      type: String,
      enum: ['low', 'medium', 'high', 'urgent'],
      default: 'medium'
    },
    status: {
      type: String,
      enum: ['unread', 'read'],
      default: 'unread',
      index: true
    },
    isArchived: {
      type: Boolean,
      default: false,
      index: true
    },
    archivedAt: {
      type: Date,
      default: null
    },
    requestId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'RecommendationRequest',
      index: true
    },
    requestNumber: {
      type: String,
      index: true
    },
    data: {
      conflictingPhone: { type: String, default: '' },
      firstListing: {
        requestNumber: String,
        submitterName: String,
        submitterPhone: String,
        submittedAt: Date,
        status: String
      },
      secondListing: {
        requestNumber: String,
        submitterName: String,
        submitterPhone: String,
        submittedAt: Date,
        recommendationsCount: Number,
        people: Array
      },
      chain: {
        parentRequestNumber: String,
        parentSubmitterName: String,
        parentSubmitterPhone: String,
        newRequestNumber: String,
        newSubmitterName: String,
        newSubmitterPhone: String,
        recommendationsCount: Number
      },
      instapayClick: {
        companyId: { type: mongoose.Schema.Types.ObjectId, ref: 'Company', default: null },
        userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
        companyName: { type: String, default: '' },
        contactPerson: { type: String, default: '' },
        email: { type: String, default: '' },
        phone: { type: String, default: '' },
        governorate: { type: String, default: '' },
        area: { type: String, default: '' },
        currentPlan: { type: String, default: '' },
        currentStatus: { type: String, default: '' },
        requestedPlan: { type: String, default: '' },
        billingMonths: { type: Number, default: 1 },
        amountEgp: { type: Number, default: 0 },
        paymentUrl: { type: String, default: '' },
        orderId: { type: String, default: '' },
        clickedAt: { type: Date, default: null },
        ip: { type: String, default: '' }
      },
      resolution: {
        action: {
          type: String,
          enum: ['approved_both', 'rejected_main_keep_recommendations', 'reject_whole_listing', 'none'],
          default: 'none'
        },
        resolvedAt: Date,
        resolvedBy: {
          type: mongoose.Schema.Types.ObjectId,
          ref: 'User'
        },
        notes: String
      }
    }
  },
  {
    timestamps: true
  }
);

adminNotificationSchema.index({ isArchived: 1, status: 1, createdAt: -1 });
adminNotificationSchema.index({ type: 1, isArchived: 1, createdAt: -1 });

module.exports = mongoose.model('AdminNotification', adminNotificationSchema);
