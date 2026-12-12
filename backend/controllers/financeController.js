import mongoose from 'mongoose';
import Patient from '../models/Patient.js';
import Treatment from '../models/Treatment.js';
import PatientPayment, { PAYMENT_METHODS } from '../models/PatientPayment.js';
import DoctorAssignment from '../models/DoctorAssignment.js';
import { buildSummary, nepalToday, parseAmount, parseDateOnly, round2, treatmentFigures } from '../utils/finance.js';

const AMOUNT_MESSAGE = 'Enter a valid amount above 0 (up to 2 decimals)';
const BILL_NUMBER_MESSAGE = 'Bill number can only contain letters, numbers, dashes and slashes (max 40 characters)';

// A payment or treatment date may be at most 1 day ahead of Nepal's today
const latestAllowedDate = () => new Date(nepalToday().getTime() + 24 * 60 * 60 * 1000);

// The bill number is typed by the admin and is optional.
// Returns { value } (capital letters, or '' when left blank) or { error }.
const checkBillNumber = (raw) => {
  const value = String(raw ?? '')
    .trim()
    .replace(/\s+/g, ' ')
    .toUpperCase();
  if (!value) return { value: '' };
  if (value.length > 40 || !/^[A-Z0-9][A-Z0-9 \/-]*$/.test(value)) return { error: BILL_NUMBER_MESSAGE };
  return { value };
};

const billAlreadyUsedMessage = (value) => `Bill number ${value} is already used on another payment`;

// True when MongoDB blocked a save because the bill number is already used by another valid payment
const isBillNumberDuplicate = (error) =>
  error?.code === 11000 && Boolean(error.keyPattern?.billNumber || String(error.message || '').includes('billNumber'));

const paidForTreatment = async (treatmentId) => {
  const rows = await PatientPayment.aggregate([
    { $match: { treatment: new mongoose.Types.ObjectId(String(treatmentId)), status: 'valid' } },
    { $group: { _id: null, paid: { $sum: '$amount' } } },
  ]);
  return round2(rows[0]?.paid || 0);
};

// GET /api/patients/:id/finance
export const getPatientFinance = async (req, res, next) => {
  try {
    const { id } = req.params;
    if (!mongoose.isValidObjectId(id)) {
      return res.status(400).json({ success: false, message: 'Invalid patient id' });
    }
    const patient = await Patient.findById(id).select('_id').lean();
    if (!patient) return res.status(404).json({ success: false, message: 'Patient not found' });

    const [treatments, payments] = await Promise.all([
      Treatment.find({ patient: id }).sort({ treatmentDate: 1, createdAt: 1 }).lean(),
      PatientPayment.find({ patient: id })
        .sort({ paymentDate: -1, createdAt: -1 })
        .populate('createdBy', 'name')
        .populate('reversedBy', 'name')
        .lean(),
    ]);

    const paidByTreatment = new Map();
    payments.forEach((p) => {
      if (p.status !== 'valid') return;
      const key = String(p.treatment);
      paidByTreatment.set(key, round2((paidByTreatment.get(key) || 0) + p.amount));
    });

    const summary = buildSummary(
      treatments.filter((t) => t.status === 'active'),
      paidByTreatment
    );

    const titleById = new Map(treatments.map((t) => [String(t._id), t.title]));

    res.status(200).json({
      success: true,
      summary,
      treatments: treatments.map((t) => ({ ...t, ...treatmentFigures(t, paidByTreatment.get(String(t._id)) || 0) })),
      payments: payments.map((p) => ({ ...p, treatmentTitle: titleById.get(String(p.treatment)) || '' })),
    });
  } catch (error) {
    next(error);
  }
};

// POST /api/treatments
export const createTreatment = async (req, res, next) => {
  try {
    const { patientId, title, totalCost, treatmentDate, notes } = req.body || {};
    const errors = {};

    if (!mongoose.isValidObjectId(patientId)) {
      return res.status(400).json({ success: false, message: 'Invalid patient id' });
    }
    const patient = await Patient.findById(patientId).select('_id').lean();
    if (!patient) return res.status(404).json({ success: false, message: 'Patient not found' });

    const cleanTitle = String(title || '').trim();
    if (!cleanTitle) errors.title = 'Treatment name is required';
    else if (cleanTitle.length > 120) errors.title = 'Treatment name is too long (max 120 characters)';

    let cost = null;
    if (totalCost !== undefined && totalCost !== null && String(totalCost).trim() !== '') {
      cost = parseAmount(totalCost);
      if (cost === null) errors.totalCost = AMOUNT_MESSAGE;
    }

    let date = nepalToday();
    if (treatmentDate) {
      date = parseDateOnly(String(treatmentDate));
      if (!date) errors.treatmentDate = 'Treatment date must be a valid date';
      else if (date > latestAllowedDate()) errors.treatmentDate = 'Treatment date cannot be in the future';
    }

    const cleanNotes = String(notes || '').trim();
    if (cleanNotes.length > 500) errors.notes = 'Notes are too long (max 500 characters)';

    if (Object.keys(errors).length) {
      return res.status(400).json({ success: false, message: 'Validation failed', errors });
    }

    const treatment = await Treatment.create({
      patient: patientId,
      title: cleanTitle,
      totalCost: cost,
      treatmentDate: date,
      notes: cleanNotes,
      createdBy: req.admin._id,
    });

    res.status(201).json({ success: true, message: 'Treatment added successfully', treatment });
  } catch (error) {
    next(error);
  }
};

// PUT /api/treatments/:id  (only the fields that are sent are changed; totalCost "" clears the cost)
export const updateTreatment = async (req, res, next) => {
  try {
    const { id } = req.params;
    if (!mongoose.isValidObjectId(id)) {
      return res.status(400).json({ success: false, message: 'Invalid treatment id' });
    }
    const treatment = await Treatment.findById(id);
    if (!treatment) return res.status(404).json({ success: false, message: 'Treatment not found' });
    if (treatment.status !== 'active') {
      return res.status(409).json({ success: false, message: 'A cancelled treatment cannot be edited' });
    }

    const body = req.body || {};
    const errors = {};

    if ('title' in body) {
      const t = String(body.title || '').trim();
      if (!t) errors.title = 'Treatment name is required';
      else if (t.length > 120) errors.title = 'Treatment name is too long (max 120 characters)';
      else treatment.title = t;
    }

    if ('totalCost' in body) {
      const raw = body.totalCost;
      if (raw === null || String(raw).trim() === '') {
        treatment.totalCost = null;
      } else {
        const cost = parseAmount(raw);
        if (cost === null) {
          errors.totalCost = AMOUNT_MESSAGE;
        } else {
          const paid = await paidForTreatment(treatment._id);
          if (cost < paid) errors.totalCost = `Cost cannot be less than the NPR ${paid} already paid`;
          else treatment.totalCost = cost;
        }
      }
    }

    if ('treatmentDate' in body && body.treatmentDate) {
      const d = parseDateOnly(String(body.treatmentDate));
      if (!d) errors.treatmentDate = 'Treatment date must be a valid date';
      else if (d > latestAllowedDate()) errors.treatmentDate = 'Treatment date cannot be in the future';
      else treatment.treatmentDate = d;
    }

    if ('notes' in body) {
      const n = String(body.notes || '').trim();
      if (n.length > 500) errors.notes = 'Notes are too long (max 500 characters)';
      else treatment.notes = n;
    }

    if (Object.keys(errors).length) {
      return res.status(400).json({ success: false, message: 'Validation failed', errors });
    }

    await treatment.save();
    res.status(200).json({ success: true, message: 'Treatment updated successfully', treatment });
  } catch (error) {
    next(error);
  }
};

// POST /api/treatments/:id/cancel
export const cancelTreatment = async (req, res, next) => {
  try {
    const { id } = req.params;
    if (!mongoose.isValidObjectId(id)) {
      return res.status(400).json({ success: false, message: 'Invalid treatment id' });
    }
    const reason = String(req.body?.reason || '').trim();
    if (reason.length < 3) {
      return res.status(400).json({
        success: false,
        message: 'Validation failed',
        errors: { reason: 'Please give a reason (at least 3 characters)' },
      });
    }
    if (reason.length > 300) {
      return res.status(400).json({
        success: false,
        message: 'Validation failed',
        errors: { reason: 'Reason is too long (max 300 characters)' },
      });
    }

    const treatment = await Treatment.findById(id);
    if (!treatment) return res.status(404).json({ success: false, message: 'Treatment not found' });
    if (treatment.status !== 'active') {
      return res.status(409).json({ success: false, message: 'This treatment is already cancelled' });
    }

    const validPayments = await PatientPayment.countDocuments({ treatment: treatment._id, status: 'valid' });
    if (validPayments > 0) {
      return res.status(409).json({
        success: false,
        message: 'This treatment has payments. Reverse its payments first, then cancel the treatment.',
      });
    }

    const activeAssignments = await DoctorAssignment.countDocuments({ treatment: treatment._id, status: 'active' });
    if (activeAssignments > 0) {
      return res.status(409).json({
        success: false,
        message: 'This treatment has doctor assignments. Cancel the doctor assignments first, then cancel the treatment.',
      });
    }

    treatment.status = 'cancelled';
    treatment.cancelledAt = new Date();
    treatment.cancelledBy = req.admin._id;
    treatment.cancelReason = reason;
    await treatment.save();

    res.status(200).json({ success: true, message: 'Treatment cancelled', treatment });
  } catch (error) {
    next(error);
  }
};

// POST /api/payments
export const createPayment = async (req, res, next) => {
  try {
    const { treatmentId, amount, paymentDate, method, reference, note, billNumber, idempotencyKey } = req.body || {};
    const errors = {};
    const key = String(idempotencyKey || '').trim().slice(0, 100);

    if (!mongoose.isValidObjectId(treatmentId)) errors.treatmentId = 'Select a treatment';

    const amt = parseAmount(amount);
    if (amt === null) errors.amount = AMOUNT_MESSAGE;

    let date = nepalToday();
    if (paymentDate) {
      date = parseDateOnly(String(paymentDate));
      if (!date) errors.paymentDate = 'Payment date must be a valid date';
      else if (date > latestAllowedDate()) errors.paymentDate = 'Payment date cannot be in the future';
    }

    const cleanMethod = method ? String(method).trim() : 'Cash';
    if (!PAYMENT_METHODS.includes(cleanMethod)) errors.method = `Method must be one of: ${PAYMENT_METHODS.join(', ')}`;

    const cleanReference = String(reference || '').trim();
    if (cleanReference.length > 100) errors.reference = 'Reference is too long (max 100 characters)';

    const cleanNote = String(note || '').trim();
    if (cleanNote.length > 300) errors.note = 'Note is too long (max 300 characters)';

    // Bill number: optional, typed by the admin
    const bill = checkBillNumber(billNumber);
    if (bill.error) errors.billNumber = bill.error;

    if (Object.keys(errors).length) {
      return res.status(400).json({ success: false, message: 'Validation failed', errors });
    }

    // Same form submitted twice -> return the payment that was already saved
    if (key) {
      const existing = await PatientPayment.findOne({ idempotencyKey: key }).lean();
      if (existing) {
        return res
          .status(200)
          .json({ success: true, duplicate: true, message: 'This payment was already recorded', payment: existing });
      }
    }

    const treatment = await Treatment.findById(treatmentId);
    if (!treatment) return res.status(404).json({ success: false, message: 'Treatment not found' });
    if (treatment.status !== 'active') {
      return res.status(409).json({ success: false, message: 'Payments cannot be added to a cancelled treatment' });
    }

    // When a cost is set, a payment cannot be more than what is still due
    if (treatment.totalCost != null) {
      const paid = await paidForTreatment(treatment._id);
      const remaining = round2(treatment.totalCost - paid);
      if (amt > remaining) {
        return res.status(400).json({
          success: false,
          message: 'Validation failed',
          errors: {
            amount: remaining <= 0 ? 'This treatment is already fully paid' : `Amount is more than the remaining due of NPR ${remaining}`,
          },
        });
      }
    }

    // A bill number can only be used by one valid payment
    if (bill.value) {
      const used = await PatientPayment.exists({ billNumber: bill.value, status: 'valid' });
      if (used) {
        return res.status(400).json({
          success: false,
          message: 'Validation failed',
          errors: { billNumber: billAlreadyUsedMessage(bill.value) },
        });
      }
    }

    try {
      const payment = await PatientPayment.create({
        patient: treatment.patient,
        treatment: treatment._id,
        amount: amt,
        paymentDate: date,
        method: cleanMethod,
        reference: cleanReference,
        note: cleanNote,
        createdBy: req.admin._id,
        ...(bill.value ? { billNumber: bill.value } : {}),
        ...(key ? { idempotencyKey: key } : {}),
      });
      return res.status(201).json({ success: true, message: 'Payment recorded successfully', payment });
    } catch (createError) {
      // Two payments with the same bill number arrived at the same moment: the database blocked the second one
      if (isBillNumberDuplicate(createError)) {
        return res.status(400).json({
          success: false,
          message: 'Validation failed',
          errors: { billNumber: billAlreadyUsedMessage(bill.value) },
        });
      }
      // Two identical requests arrived at the same moment: the database blocked the second one
      if (createError?.code === 11000 && key) {
        const existing = await PatientPayment.findOne({ idempotencyKey: key }).lean();
        if (existing) {
          return res
            .status(200)
            .json({ success: true, duplicate: true, message: 'This payment was already recorded', payment: existing });
        }
      }
      throw createError;
    }
  } catch (error) {
    next(error);
  }
};

// PATCH /api/payments/:id/bill-number   { billNumber }
// Adds, changes or removes (blank) the bill number of a VALID payment. Nothing else about the payment changes.
export const updatePaymentBillNumber = async (req, res, next) => {
  try {
    const { id } = req.params;
    if (!mongoose.isValidObjectId(id)) {
      return res.status(400).json({ success: false, message: 'Invalid payment id' });
    }

    const bill = checkBillNumber(req.body?.billNumber);
    if (bill.error) {
      return res.status(400).json({ success: false, message: 'Validation failed', errors: { billNumber: bill.error } });
    }

    const payment = await PatientPayment.findById(id);
    if (!payment) return res.status(404).json({ success: false, message: 'Payment not found' });
    if (payment.status !== 'valid') {
      return res.status(409).json({
        success: false,
        message: 'The bill number of a reversed payment cannot be changed. It stays in the history as it was.',
      });
    }

    if (bill.value === (payment.billNumber || '')) {
      return res.status(200).json({ success: true, message: 'Bill number is unchanged', payment: payment.toObject() });
    }

    if (bill.value) {
      const used = await PatientPayment.exists({ billNumber: bill.value, status: 'valid', _id: { $ne: payment._id } });
      if (used) {
        return res.status(400).json({
          success: false,
          message: 'Validation failed',
          errors: { billNumber: billAlreadyUsedMessage(bill.value) },
        });
      }
    }

    payment.billNumber = bill.value || undefined;
    try {
      await payment.save();
    } catch (saveError) {
      if (isBillNumberDuplicate(saveError)) {
        return res.status(400).json({
          success: false,
          message: 'Validation failed',
          errors: { billNumber: billAlreadyUsedMessage(bill.value) },
        });
      }
      throw saveError;
    }

    res.status(200).json({
      success: true,
      message: bill.value ? 'Bill number saved' : 'Bill number removed',
      payment: payment.toObject(),
    });
  } catch (error) {
    next(error);
  }
};

// POST /api/payments/:id/reverse
export const reversePayment = async (req, res, next) => {
  try {
    const { id } = req.params;
    if (!mongoose.isValidObjectId(id)) {
      return res.status(400).json({ success: false, message: 'Invalid payment id' });
    }
    const reason = String(req.body?.reason || '').trim();
    if (reason.length < 3) {
      return res.status(400).json({
        success: false,
        message: 'Validation failed',
        errors: { reason: 'Please give a reason (at least 3 characters)' },
      });
    }
    if (reason.length > 300) {
      return res.status(400).json({
        success: false,
        message: 'Validation failed',
        errors: { reason: 'Reason is too long (max 300 characters)' },
      });
    }

    const payment = await PatientPayment.findById(id);
    if (!payment) return res.status(404).json({ success: false, message: 'Payment not found' });
    if (payment.status === 'reversed') {
      return res.status(409).json({ success: false, message: 'This payment is already reversed' });
    }

    payment.status = 'reversed';
    payment.reversedAt = new Date();
    payment.reversedBy = req.admin._id;
    payment.reversalReason = reason;
    await payment.save();

    res.status(200).json({ success: true, message: 'Payment reversed. It stays in the history.', payment });
  } catch (error) {
    next(error);
  }
};