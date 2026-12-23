const mongoose = require('mongoose');

const validPhoneNumberSchema = new mongoose.Schema(
  {
    phone: {
      type: String,
      required: true,
      trim: true
    },
    phoneNormalized: {
      type: String,
      required: true,
      unique: true,
      trim: true,
      index: true
    },
    notes: {
      type: String,
      default: '',
      trim: true,
      maxlength: 300
    },
    addedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      default: null
    }
  },
  {
    timestamps: true
  }
);

module.exports = mongoose.model('ValidPhoneNumber', validPhoneNumberSchema);
