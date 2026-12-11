import mongoose from 'mongoose';
import { PAYMENT_METHODS } from './PatientPayment.js';

// The ready-made categories. The admin can also type their own (e.g. "Food"),
// so the database accepts any category text (2 to 40 characters).
export const EXPENSE_CATEGORIES = [
  'Salaries',
  'Rent',
  'Utilities',
  'Dental Materials',
  'Equipment Purchase',
  'Equipment Maintenance',
  'Marketing',
  'Miscellaneous',
];

const expenseSchema = new mongoose.Schema(
  {
    category: { type: String, required: true, trim: true, minlength: 2, maxlength: 40 },
    amount: { type: Number, required: true, min: 0.01 },
    expenseDate: { type: Date, required: true },
    // Who or what was paid, e.g. "NEA electricity bill" or a staff member's name
    payee: { type: String, trim: true, maxlength: 120, default: '' },
    method: { type: String, enum: PAYMENT_METHODS, default: 'Cash' },
    reference: { type: String, trim: true, maxlength: 100, default: '' },
    note: { type: String, trim: true, maxlength: 300, default: '' },

    // Never deleted. A wrong expense is "reversed" and stays in the history.
    status: { type: String, enum: ['valid', 'reversed'], default: 'valid' },
    reversedAt: { type: Date, default: null },
    reversedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'Admin', default: null },
    reversalReason: { type: String, trim: true, maxlength: 300, default: '' },

    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'Admin', default: null },
    idempotencyKey: { type: String, trim: true, maxlength: 100 },
  },
  { timestamps: true }
);

expenseSchema.index({ idempotencyKey: 1 }, { unique: true, sparse: true });
expenseSchema.index({ expenseDate: -1 });
expenseSchema.index({ category: 1, status: 1 });

export default mongoose.model('Expense', expenseSchema);