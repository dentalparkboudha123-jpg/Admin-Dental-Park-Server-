import mongoose from 'mongoose';

const doctorSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 120 },
    specialty: { type: String, trim: true, maxlength: 80, default: '' },
    phone: { type: String, trim: true, maxlength: 20, default: '' },
    notes: { type: String, trim: true, maxlength: 300, default: '' },
    // Doctors are never deleted. An inactive doctor cannot get new assignments,
    // but any money still owed to them can still be paid.
    isActive: { type: Boolean, default: true },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'Admin', default: null },
  },
  { timestamps: true }
);

doctorSchema.index({ name: 1 });

export default mongoose.model('Doctor', doctorSchema);