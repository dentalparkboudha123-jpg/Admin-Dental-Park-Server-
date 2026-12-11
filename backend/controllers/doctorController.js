import mongoose from 'mongoose';
import Doctor from '../models/Doctor.js';
import DoctorAssignment from '../models/DoctorAssignment.js';
import DoctorPayment from '../models/DoctorPayment.js';
import Patient from '../models/Patient.js';
import Treatment from '../models/Treatment.js';
import { PAYMENT_METHODS } from '../models/PatientPayment.js';
import { nepalToday, parseAmount, parseDateOnly, round2 } from '../utils/finance.js';
import { assignmentFigures, getDoctorTotals, getPaidByAssignment } from '../utils/doctorFinance.js';

const AMOUNT_MESSAGE = 'Enter a valid amount above 0 (up to 2 decimals)';

const escapeRegex = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// A payment date may be at most 1 day ahead of Nepal's today
const latestAllowedDate = () => new Date(nepalToday().getTime() + 24 * 60 * 60 * 1000);

const checkReason = (value) => {
  const reason = String(value || '').trim();
  if (reason.length < 3) return { error: 'Please give a reason (at least 3 characters)' };
  if (reason.length > 300) return { error: 'Reason is too long (max 300 characters)' };
  return { reason };
};

const paidForAssignment = async (assignmentId) => {
  const map = await getPaidByAssignment({ assignment: { $in: [new mongoose.Types.ObjectId(String(assignmentId))] } });
  return map.get(String(assignmentId)) || 0;
};

// ---------------------------------------------------------------- Doctors

// GET /api/doctors?search=&active=true|false
export const listDoctors = async (req, res, next) => {
  try {
    const { search, active } = req.query;
    const filter = {};
    if (search && String(search).trim()) {
      const rx = new RegExp(escapeRegex(String(search).trim()), 'i');
      filter.$or = [{ name: rx }, { specialty: rx }];
    }
    if (active === 'true') filter.isActive = true;
    else if (active === 'false') filter.isActive = false;

    const found = await Doctor.find(filter).sort({ name: 1 }).lean();
    const totals = await getDoctorTotals(found.map((d) => d._id));
    const doctors = found.map((d) => ({ ...d, summary: totals.get(String(d._id)) }));

    const overall = doctors.reduce(
      (a, d) => ({
        totalAgreed: round2(a.totalAgreed + d.summary.totalAgreed),
        totalPaid: round2(a.totalPaid + d.summary.totalPaid),
        totalPayable: round2(a.totalPayable + d.summary.totalPayable),
      }),
      { totalAgreed: 0, totalPaid: 0, totalPayable: 0 }
    );

    res.status(200).json({ success: true, doctors, totals: overall });
  } catch (error) {
    next(error);
  }
};

// POST /api/doctors
export const createDoctor = async (req, res, next) => {
  try {
    const body = req.body || {};
    const errors = {};

    const name = String(body.name || '').trim();
    if (!name) errors.name = 'Doctor name is required';
    else if (name.length > 120) errors.name = 'Name is too long (max 120 characters)';

    const specialty = String(body.specialty || '').trim();
    if (specialty.length > 80) errors.specialty = 'Specialty is too long (max 80 characters)';

    const phone = String(body.phone || '').trim();
    if (phone && !/^\+?[0-9\s-]{7,15}$/.test(phone)) errors.phone = 'Enter a valid phone number (7-15 digits)';

    const notes = String(body.notes || '').trim();
    if (notes.length > 300) errors.notes = 'Notes are too long (max 300 characters)';

    if (Object.keys(errors).length) {
      return res.status(400).json({ success: false, message: 'Validation failed', errors });
    }

    const doctor = await Doctor.create({ name, specialty, phone, notes, createdBy: req.admin._id });
    res.status(201).json({ success: true, message: 'Doctor added successfully', doctor });
  } catch (error) {
    next(error);
  }
};

// PUT /api/doctors/:id  (only the fields that are sent are changed)
export const updateDoctor = async (req, res, next) => {
  try {
    const { id } = req.params;
    if (!mongoose.isValidObjectId(id)) {
      return res.status(400).json({ success: false, message: 'Invalid doctor id' });
    }
    const doctor = await Doctor.findById(id);
    if (!doctor) return res.status(404).json({ success: false, message: 'Doctor not found' });

    const body = req.body || {};
    const errors = {};

    if ('name' in body) {
      const name = String(body.name || '').trim();
      if (!name) errors.name = 'Doctor name is required';
      else if (name.length > 120) errors.name = 'Name is too long (max 120 characters)';
      else doctor.name = name;
    }
    if ('specialty' in body) {
      const specialty = String(body.specialty || '').trim();
      if (specialty.length > 80) errors.specialty = 'Specialty is too long (max 80 characters)';
      else doctor.specialty = specialty;
    }
    if ('phone' in body) {
      const phone = String(body.phone || '').trim();
      if (phone && !/^\+?[0-9\s-]{7,15}$/.test(phone)) errors.phone = 'Enter a valid phone number (7-15 digits)';
      else doctor.phone = phone;
    }
    if ('notes' in body) {
      const notes = String(body.notes || '').trim();
      if (notes.length > 300) errors.notes = 'Notes are too long (max 300 characters)';
      else doctor.notes = notes;
    }
    if ('isActive' in body) {
      if (typeof body.isActive !== 'boolean') errors.isActive = 'isActive must be true or false';
      else doctor.isActive = body.isActive;
    }

    if (Object.keys(errors).length) {
      return res.status(400).json({ success: false, message: 'Validation failed', errors });
    }

    await doctor.save();
    res.status(200).json({ success: true, message: 'Doctor updated successfully', doctor });
  } catch (error) {
    next(error);
  }
};

// GET /api/doctors/:id  -> the doctor's complete financial record
export const getDoctorById = async (req, res, next) => {
  try {
    const { id } = req.params;
    if (!mongoose.isValidObjectId(id)) {
      return res.status(400).json({ success: false, message: 'Invalid doctor id' });
    }
    const doctor = await Doctor.findById(id).lean();
    if (!doctor) return res.status(404).json({ success: false, message: 'Doctor not found' });

    const [assignments, payments] = await Promise.all([
      DoctorAssignment.find({ doctor: id })
        .sort({ createdAt: -1 })
        .populate('patient', 'patientName registrationNumber')
        .populate('treatment', 'title totalCost status')
        .lean(),
      DoctorPayment.find({ doctor: id })
        .sort({ paymentDate: -1, createdAt: -1 })
        .populate('createdBy', 'name')
        .populate('reversedBy', 'name')
        .lean(),
    ]);

    const paidMap = new Map();
    payments.forEach((p) => {
      if (p.status !== 'valid') return;
      const key = String(p.assignment);
      paidMap.set(key, round2((paidMap.get(key) || 0) + p.amount));
    });

    const assignmentsOut = assignments.map((a) => ({ ...a, ...assignmentFigures(a, paidMap.get(String(a._id)) || 0) }));
    const active = assignmentsOut.filter((a) => a.status === 'active');

    const summary = {
      assignmentCount: active.length,
      totalAgreed: round2(active.reduce((s, a) => s + a.agreedAmount, 0)),
      totalPaid: round2([...paidMap.values()].reduce((s, v) => s + v, 0)),
      totalPayable: round2(active.reduce((s, a) => s + a.payable, 0)),
    };

    const infoById = new Map(
      assignmentsOut.map((a) => [
        String(a._id),
        { patientName: a.patient?.patientName || '', treatmentTitle: a.treatment?.title || '' },
      ])
    );

    res.status(200).json({
      success: true,
      doctor,
      summary,
      assignments: assignmentsOut,
      payments: payments.map((p) => ({ ...p, ...(infoById.get(String(p.assignment)) || {}) })),
    });
  } catch (error) {
    next(error);
  }
};

// ---------------------------------------------------------------- Assignments

// GET /api/patients/:id/doctor-assignments
// The patient's active treatments with their doctor totals and clinic gross share,
// plus every doctor assignment of the patient.
export const getPatientDoctorAssignments = async (req, res, next) => {
  try {
    const { id } = req.params;
    if (!mongoose.isValidObjectId(id)) {
      return res.status(400).json({ success: false, message: 'Invalid patient id' });
    }
    const patient = await Patient.findById(id).select('_id').lean();
    if (!patient) return res.status(404).json({ success: false, message: 'Patient not found' });

    const [assignments, treatments] = await Promise.all([
      DoctorAssignment.find({ patient: id }).sort({ createdAt: 1 }).populate('doctor', 'name specialty isActive').lean(),
      Treatment.find({ patient: id, status: 'active' }).sort({ treatmentDate: 1, createdAt: 1 }).select('title totalCost treatmentDate').lean(),
    ]);

    const paidMap = await getPaidByAssignment({ assignment: { $in: assignments.map((a) => a._id) } });
    const assignmentsOut = assignments.map((a) => ({ ...a, ...assignmentFigures(a, paidMap.get(String(a._id)) || 0) }));

    const treatmentsOut = treatments.map((t) => {
      const mine = assignmentsOut.filter((a) => String(a.treatment) === String(t._id) && a.status === 'active');
      const doctorAgreedTotal = round2(mine.reduce((s, a) => s + a.agreedAmount, 0));
      const doctorPaidTotal = round2(mine.reduce((s, a) => s + a.paid, 0));
      const doctorPayableTotal = round2(mine.reduce((s, a) => s + a.payable, 0));
      return {
        ...t,
        doctorAgreedTotal,
        doctorPaidTotal,
        doctorPayableTotal,
        // Treatment cost minus what the clinic agreed to pay doctors. null while the cost is not set.
        clinicShare: t.totalCost == null ? null : round2(t.totalCost - doctorAgreedTotal),
      };
    });

    res.status(200).json({ success: true, treatments: treatmentsOut, assignments: assignmentsOut });
  } catch (error) {
    next(error);
  }
};

// POST /api/doctor-assignments
export const createAssignment = async (req, res, next) => {
  try {
    const { treatmentId, doctorId, agreedAmount, note } = req.body || {};
    const errors = {};

    if (!mongoose.isValidObjectId(treatmentId)) errors.treatmentId = 'Select a treatment';
    if (!mongoose.isValidObjectId(doctorId)) errors.doctorId = 'Select a doctor';

    const amount = parseAmount(agreedAmount);
    if (amount === null) errors.agreedAmount = AMOUNT_MESSAGE;

    const cleanNote = String(note || '').trim();
    if (cleanNote.length > 300) errors.note = 'Note is too long (max 300 characters)';

    if (Object.keys(errors).length) {
      return res.status(400).json({ success: false, message: 'Validation failed', errors });
    }

    const [treatment, doctor] = await Promise.all([Treatment.findById(treatmentId), Doctor.findById(doctorId)]);
    if (!treatment) return res.status(404).json({ success: false, message: 'Treatment not found' });
    if (!doctor) return res.status(404).json({ success: false, message: 'Doctor not found' });
    if (treatment.status !== 'active') {
      return res.status(409).json({ success: false, message: 'A doctor cannot be assigned to a cancelled treatment' });
    }
    if (!doctor.isActive) {
      return res.status(409).json({ success: false, message: 'This doctor is inactive. Activate the doctor first.' });
    }

    const assignment = await DoctorAssignment.create({
      doctor: doctor._id,
      patient: treatment.patient,
      treatment: treatment._id,
      agreedAmount: amount,
      note: cleanNote,
      createdBy: req.admin._id,
    });

    res.status(201).json({ success: true, message: 'Doctor assigned successfully', assignment });
  } catch (error) {
    next(error);
  }
};

// PUT /api/doctor-assignments/:id  (agreed amount and note)
export const updateAssignment = async (req, res, next) => {
  try {
    const { id } = req.params;
    if (!mongoose.isValidObjectId(id)) {
      return res.status(400).json({ success: false, message: 'Invalid assignment id' });
    }
    const assignment = await DoctorAssignment.findById(id);
    if (!assignment) return res.status(404).json({ success: false, message: 'Assignment not found' });
    if (assignment.status !== 'active') {
      return res.status(409).json({ success: false, message: 'A cancelled assignment cannot be edited' });
    }

    const body = req.body || {};
    const errors = {};

    if ('agreedAmount' in body) {
      const amount = parseAmount(body.agreedAmount);
      if (amount === null) {
        errors.agreedAmount = AMOUNT_MESSAGE;
      } else {
        const paid = await paidForAssignment(assignment._id);
        if (amount < paid) errors.agreedAmount = `Agreed amount cannot be less than the NPR ${paid} already paid`;
        else assignment.agreedAmount = amount;
      }
    }
    if ('note' in body) {
      const n = String(body.note || '').trim();
      if (n.length > 300) errors.note = 'Note is too long (max 300 characters)';
      else assignment.note = n;
    }

    if (Object.keys(errors).length) {
      return res.status(400).json({ success: false, message: 'Validation failed', errors });
    }

    await assignment.save();
    res.status(200).json({ success: true, message: 'Assignment updated successfully', assignment });
  } catch (error) {
    next(error);
  }
};

// POST /api/doctor-assignments/:id/cancel
export const cancelAssignment = async (req, res, next) => {
  try {
    const { id } = req.params;
    if (!mongoose.isValidObjectId(id)) {
      return res.status(400).json({ success: false, message: 'Invalid assignment id' });
    }
    const check = checkReason(req.body?.reason);
    if (check.error) {
      return res.status(400).json({ success: false, message: 'Validation failed', errors: { reason: check.error } });
    }

    const assignment = await DoctorAssignment.findById(id);
    if (!assignment) return res.status(404).json({ success: false, message: 'Assignment not found' });
    if (assignment.status !== 'active') {
      return res.status(409).json({ success: false, message: 'This assignment is already cancelled' });
    }

    const validPayments = await DoctorPayment.countDocuments({ assignment: assignment._id, status: 'valid' });
    if (validPayments > 0) {
      return res.status(409).json({
        success: false,
        message: 'This assignment has payments. Reverse its payments first, then cancel the assignment.',
      });
    }

    assignment.status = 'cancelled';
    assignment.cancelledAt = new Date();
    assignment.cancelledBy = req.admin._id;
    assignment.cancelReason = check.reason;
    await assignment.save();

    res.status(200).json({ success: true, message: 'Assignment cancelled', assignment });
  } catch (error) {
    next(error);
  }
};

// ---------------------------------------------------------------- Doctor payments

// POST /api/doctor-payments
export const createDoctorPayment = async (req, res, next) => {
  try {
    const { assignmentId, amount, paymentDate, method, reference, note, idempotencyKey } = req.body || {};
    const errors = {};
    const key = String(idempotencyKey || '').trim().slice(0, 100);

    if (!mongoose.isValidObjectId(assignmentId)) errors.assignmentId = 'Select an assignment';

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

    if (Object.keys(errors).length) {
      return res.status(400).json({ success: false, message: 'Validation failed', errors });
    }

    // Same form submitted twice -> return the payment that was already saved
    if (key) {
      const existing = await DoctorPayment.findOne({ idempotencyKey: key }).lean();
      if (existing) {
        return res
          .status(200)
          .json({ success: true, duplicate: true, message: 'This payment was already recorded', payment: existing });
      }
    }

    const assignment = await DoctorAssignment.findById(assignmentId);
    if (!assignment) return res.status(404).json({ success: false, message: 'Assignment not found' });
    if (assignment.status !== 'active') {
      return res.status(409).json({ success: false, message: 'Payments cannot be added to a cancelled assignment' });
    }

    // A payment can never be more than what is still owed to the doctor for this assignment
    const paid = await paidForAssignment(assignment._id);
    const remaining = round2(assignment.agreedAmount - paid);
    if (amt > remaining) {
      return res.status(400).json({
        success: false,
        message: 'Validation failed',
        errors: {
          amount: remaining <= 0 ? 'This assignment is already fully paid' : `Amount is more than the remaining payable of NPR ${remaining}`,
        },
      });
    }

    try {
      const payment = await DoctorPayment.create({
        doctor: assignment.doctor,
        assignment: assignment._id,
        amount: amt,
        paymentDate: date,
        method: cleanMethod,
        reference: cleanReference,
        note: cleanNote,
        createdBy: req.admin._id,
        ...(key ? { idempotencyKey: key } : {}),
      });
      return res.status(201).json({ success: true, message: 'Doctor payment recorded successfully', payment });
    } catch (createError) {
      if (createError?.code === 11000 && key) {
        const existing = await DoctorPayment.findOne({ idempotencyKey: key }).lean();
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

// POST /api/doctor-payments/:id/reverse
export const reverseDoctorPayment = async (req, res, next) => {
  try {
    const { id } = req.params;
    if (!mongoose.isValidObjectId(id)) {
      return res.status(400).json({ success: false, message: 'Invalid payment id' });
    }
    const check = checkReason(req.body?.reason);
    if (check.error) {
      return res.status(400).json({ success: false, message: 'Validation failed', errors: { reason: check.error } });
    }

    const payment = await DoctorPayment.findById(id);
    if (!payment) return res.status(404).json({ success: false, message: 'Payment not found' });
    if (payment.status === 'reversed') {
      return res.status(409).json({ success: false, message: 'This payment is already reversed' });
    }

    payment.status = 'reversed';
    payment.reversedAt = new Date();
    payment.reversedBy = req.admin._id;
    payment.reversalReason = check.reason;
    await payment.save();

    res.status(200).json({ success: true, message: 'Payment reversed. It stays in the history.', payment });
  } catch (error) {
    next(error);
  }
};