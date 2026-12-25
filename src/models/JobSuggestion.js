const mongoose = require('mongoose');

const jobSuggestionSchema = new mongoose.Schema(
  {
    companyId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Company',
      default: null,
      index: true
    },
    source: {
      type: String,
      enum: ['subscriber', 'public'],
      default: 'subscriber',
      index: true
    },
    // 2 = active subscriber (high priority), 1 = public home-page visitor (standard)
    priority: {
      type: Number,
      default: 2,
      index: true
    },
    subscriptionPlan: {
      type: String,
      default: ''
    },
    whatsappPhone: {
      type: String,
      trim: true,
      default: ''
    },
    whatsappPhoneNormalized: {
      type: String,
      trim: true,
      default: '',
      index: true
    },
    requesterName: {
      type: String,
      trim: true,
      default: ''
    },
    proposedTitle: {
      type: String,
      required: true,
      trim: true
    },
    category: {
      type: String,
      trim: true,
      default: ''
    },
    notes: {
      type: String,
      default: ''
    },
    status: {
      type: String,
      enum: ['Pending', 'Approved', 'Rejected'],
      default: 'Pending',
      index: true
    },
    reviewedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User'
    },
    reviewedAt: {
      type: Date
    }
  },
  {
    timestamps: true
  }
);

jobSuggestionSchema.index({ priority: -1, createdAt: -1 });

module.exports = mongoose.model('JobSuggestion', jobSuggestionSchema);
