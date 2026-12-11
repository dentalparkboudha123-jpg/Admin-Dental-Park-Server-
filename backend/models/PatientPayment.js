import mongoose from 'mongoose';

export const PAYMENT_METHODS = ['Cash', 'Bank Transfer', 'Cheque', 'Other'];

const patientPaymentSchema = new mongoose.Schema(
  {
    patient: { type: mongoose.Schema.Types.ObjectId, ref: 'Patient', required: true, index: true },
    treatment: { type: mongoose.Schema.Types.ObjectId, ref: 'Treatment', required: true, index: true },
    amount: { type: Number, required: true, min: 0.01 },
    paymentDate: { type: Date, required: true },
    method: { type: String, enum: PAYMENT_METHODS, default: 'Cash' },
    reference: { type: String, trim: true, maxlength: 100, default: '' },
    note: { type: String, trim: true, maxlength: 300, default: '' },

    // A payment is never deleted. A wrong payment is "reversed" and stays in the history.
    status: { type: String, enum: ['valid', 'reversed'], default: 'valid' },
    reversedAt: { type: Date, default: null },
    reversedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'Admin', default: null },
    reversalReason: { type: String, trim: true, maxlength: 300, default: '' },

    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'Admin', default: null },

    // Sent by the website for every form, so the same payment can never be saved twice.
    idempotencyKey: { type: String, trim: true, maxlength: 100 },
  },
  { timestamps: true }
);

patientPaymentSchema.index({ idempotencyKey: 1 }, { unique: true, sparse: true });
patientPaymentSchema.index({ treatment: 1, status: 1 });
patientPaymentSchema.index({ paymentDate: -1 });

export default mongoose.model('PatientPayment', patientPaymentSchema);