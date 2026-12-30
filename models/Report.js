const mongoose = require('mongoose');

const reasons = ['inappropriate', 'dangerous', 'copyright', 'other'];
const reportSchema = new mongoose.Schema({
  // GridFS gère fs.files sans modèle Mongoose ; la jointure se fait par ObjectId.
  fileId: { type: mongoose.Schema.Types.ObjectId, required: true },
  reporterId: { type: mongoose.Schema.Types.ObjectId, required: true, ref: 'User' },
  reason: { type: String, required: true, enum: reasons },
  status: { type: String, required: true, enum: ['pending', 'dismissed', 'resolved'], default: 'pending' },
  resolvedAt: Date,
}, { collection: 'reports', timestamps: { createdAt: true, updatedAt: false } });

reportSchema.index({ fileId: 1, reporterId: 1 }, { unique: true });
reportSchema.index({ status: 1 });

module.exports = mongoose.model('Report', reportSchema);
