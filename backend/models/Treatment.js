import mongoose from 'mongoose';

export const TREATMENT_STATUSES = ['active', 'cancelled'];

const treatmentSchema = new mongoose.Schema(
  {
    patient: { type: mongoose.Schema.Types.ObjectId, ref: 'Patient', required: true, index: true },
    title: { type: String, required: true, trim: true, maxlength: 120 },
    // null means "cost not set yet". It can be filled in later by editing the treatment.
    totalCost: { type: Number, default: null, min: 0.01 },
    treatmentDate: { type: Date, required: true, default: Date.now },
    notes: { type: String, trim: true, maxlength: 500, default: '' },
    status: { type: String, enum: TREATMENT_STATUSES, default: 'active' },
    cancelledAt: { type: Date, default: null },
    cancelledBy: { type: mongoose.Schema.Types.ObjectId, ref: 'Admin', default: null },
    cancelReason: { type: String, trim: true, maxlength: 300, default: '' },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'Admin', default: null },
  },
  { timestamps: true }
);

treatmentSchema.index({ treatmentDate: -1 });
treatmentSchema.index({ patient: 1, status: 1 });

export default mongoose.model('Treatment', treatmentSchema);