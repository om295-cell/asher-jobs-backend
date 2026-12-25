const mongoose = require('mongoose');

const salesPasswordResetLogSchema = new mongoose.Schema(
  {
    companyId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Company',
      required: true,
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
    companyEmail: {
      type: String,
      default: '',
      trim: true
    },
    resetByUserId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true
    },
    resetByRole: {
      type: String,
      enum: ['sales_leader', 'sales_agent', 'admin'],
      required: true
    },
    teamId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'SalesTeam',
      default: null,
      index: true
    },
    leaderSeenAt: {
      type: Date,
      default: null,
      index: true
    }
  },
  { timestamps: true }
);

salesPasswordResetLogSchema.index({ teamId: 1, createdAt: -1 });
salesPasswordResetLogSchema.index({ resetByUserId: 1, createdAt: -1 });

module.exports = mongoose.model('SalesPasswordResetLog', salesPasswordResetLogSchema);
