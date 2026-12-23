const mongoose = require('mongoose');

const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;

const jobPostLinkSchema = new mongoose.Schema(
  {
    slug: {
      type: String,
      required: true,
      unique: true,
      trim: true,
      index: true
    },
    originalText: {
      type: String,
      required: true,
      trim: true,
      maxlength: 12000
    },
    jobTitles: {
      type: [String],
      required: true,
      validate: {
        validator: (v) => Array.isArray(v) && v.length > 0,
        message: 'At least one job title is required.'
      }
    },
    whatsappNumber: {
      type: String,
      default: '',
      trim: true
    },
    whatsappNormalized: {
      type: String,
      default: '',
      trim: true
    },
    whatsappCarrier: {
      type: String,
      default: '',
      trim: true
    },
    whatsappCheckStatus: {
      type: String,
      enum: ['verified', 'unverified', 'not_working', 'none'],
      default: 'none'
    },
    whatsappCheckNote: {
      type: String,
      default: ''
    },
    email: {
      type: String,
      default: '',
      trim: true,
      lowercase: true
    },
    contactType: {
      type: String,
      enum: ['whatsapp', 'email', 'both'],
      required: true
    },
    clicksCount: {
      type: Number,
      default: 0
    },
    applicationsCount: {
      type: Number,
      default: 0
    },
    createdBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null
    },
    expiresAt: {
      type: Date,
      required: true,
      default: () => new Date(Date.now() + THIRTY_DAYS_MS)
    }
  },
  {
    timestamps: true
  }
);

// MongoDB TTL index: automatically deletes document once expiresAt is reached (30 days)
jobPostLinkSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
jobPostLinkSchema.index({ createdAt: -1 });

module.exports = mongoose.model('JobPostLink', jobPostLinkSchema);
