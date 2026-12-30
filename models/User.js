const mongoose = require('mongoose');

const userSchema = new mongoose.Schema(
  {
    nom: { type: String, required: true, trim: true },
    email: {
      type: String,
      required: true,
      trim: true,
      match: /^[^\s@]+@[^\s@]+\.[^\s@]+$/,
    },
    passwordHash: {
      type: String,
      required: true,
      select: false,
      // Refuser les mots de passe en clair lors de la validation Mongoose.
      match: /^\$2[aby]\$(?:0[4-9]|[12][0-9]|3[01])\$[./A-Za-z0-9]{53}$/,
    },
    tokenVersion: { type: Number, default: 0, select: false },
    passwordReset: {
      type: new mongoose.Schema({
        tokenHash: { type: String, required: true },
        expiresAt: { type: Date, required: true },
      }, { _id: false }),
      select: false,
    },
    role: {
      type: String,
      enum: ['admin', 'user'],
      default: 'user',
      required: true,
    },
  },
  {
    collection: 'users',
    timestamps: { createdAt: true, updatedAt: false },
  }
);

// L’unicité est garantie par MongoDB, pas par la validation Mongoose.
userSchema.index({ email: 1 }, { unique: true });
userSchema.index({ 'passwordReset.tokenHash': 1 }, { sparse: true });

module.exports = mongoose.model('User', userSchema);
