import mongoose from 'mongoose';

// One doctor agreed to do one job on one treatment for one agreed amount.
// A treatment can have several assignments (for example a surgeon and a post-op doctor).
const doctorAssignmentSchema = new mongoose.Schema(
  {
    doctor: { type: mongoose.Schema.Types.ObjectId, ref: 'Doctor', required: true, index: true },
    patient: { type: mongoose.Schema.Types.ObjectId, ref: 'Patient', required: true, index: true },
    treatment: { type: mongoose.Schema.Types.ObjectId, ref: 'Treatment', required: true, index: true },
    agreedAmount: { type: Number, required: true, min: 0.01 },
    note: { type: String, trim: true, maxlength: 300, default: '' },
    status: { type: String, enum: ['active', 'cancelled'], default: 'active' },
    cancelledAt: { type: Date, default: null },
    cancelledBy: { type: mongoose.Schema.Types.ObjectId, ref: 'Admin', default: null },
    cancelReason: { type: String, trim: true, maxlength: 300, default: '' },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'Admin', default: null },
  },
  { timestamps: true }
);

doctorAssignmentSchema.index({ doctor: 1, status: 1 });
doctorAssignmentSchema.index({ treatment: 1, status: 1 });

export default mongoose.model('DoctorAssignment', doctorAssignmentSchema);