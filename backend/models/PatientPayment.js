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

    // Optional bill number typed by the admin (saved in capital letters).
    // It is only stored when the admin types one, so older payments simply do not have it.
    billNumber: { type: String, trim: true, maxlength: 40 },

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

// Payment list page: newest first (payment date, then creation time, then id) and one patient's payments
patientPaymentSchema.index({ paymentDate: -1, createdAt: -1, _id: -1 });
patientPaymentSchema.index({ patient: 1, paymentDate: -1 });

// A bill number can be used by only one VALID payment.
// Payments without a bill number are ignored by this index, and a reversed payment frees its bill number.
patientPaymentSchema.index(
  { billNumber: 1 },
  { unique: true, partialFilterExpression: { status: 'valid', billNumber: { $gt: '' } } }
);

export default mongoose.model('PatientPayment', patientPaymentSchema);