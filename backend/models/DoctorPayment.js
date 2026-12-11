import mongoose from 'mongoose';
import { PAYMENT_METHODS } from './PatientPayment.js';

const doctorPaymentSchema = new mongoose.Schema(
  {
    doctor: { type: mongoose.Schema.Types.ObjectId, ref: 'Doctor', required: true, index: true },
    assignment: { type: mongoose.Schema.Types.ObjectId, ref: 'DoctorAssignment', required: true, index: true },
    amount: { type: Number, required: true, min: 0.01 },
    paymentDate: { type: Date, required: true },
    method: { type: String, enum: PAYMENT_METHODS, default: 'Cash' },
    reference: { type: String, trim: true, maxlength: 100, default: '' },
    note: { type: String, trim: true, maxlength: 300, default: '' },

    // Never deleted. A wrong payment is "reversed" and stays in the history.
    status: { type: String, enum: ['valid', 'reversed'], default: 'valid' },
    reversedAt: { type: Date, default: null },
    reversedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'Admin', default: null },
    reversalReason: { type: String, trim: true, maxlength: 300, default: '' },

    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'Admin', default: null },
    idempotencyKey: { type: String, trim: true, maxlength: 100 },
  },
  { timestamps: true }
);

doctorPaymentSchema.index({ idempotencyKey: 1 }, { unique: true, sparse: true });
doctorPaymentSchema.index({ assignment: 1, status: 1 });
doctorPaymentSchema.index({ paymentDate: -1 });

export default mongoose.model('DoctorPayment', doctorPaymentSchema);