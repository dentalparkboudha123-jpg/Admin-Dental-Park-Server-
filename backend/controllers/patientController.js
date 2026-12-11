import mongoose from 'mongoose';
import Patient, { PATIENT_CATEGORIES } from '../models/Patient.js';
import Treatment from '../models/Treatment.js';
import PatientPayment from '../models/PatientPayment.js';
import Appointment from '../models/Appointment.js';
import { getFinanceSummaries } from '../utils/finance.js';

const escapeRegex = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const parseDateOnly = (value) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const d = new Date(`${value}T00:00:00.000Z`);
  return Number.isNaN(d.getTime()) ? null : d;
};

// Nothing is required. Anything that IS typed must still be valid.
const validatePatientInput = (body) => {
  const errors = {};
  const data = {};

  data.patientName = String(body.patientName || '').trim();
  data.address = String(body.address || '').trim();
  data.contactNumber = String(body.contactNumber || '').trim();
  data.registrationNumber = String(body.registrationNumber || '').trim().toUpperCase();
  data.patientCategory = String(body.patientCategory || '').trim();

  // Contact number is optional. If one is typed, it must still look like a phone number.
  if (data.contactNumber && !/^\+?[0-9\s-]{7,15}$/.test(data.contactNumber))
    errors.contactNumber = 'Enter a valid contact number (7-15 digits)';

  // Category is optional. If one is chosen, it must be one of the allowed categories.
  if (data.patientCategory && !PATIENT_CATEGORIES.includes(data.patientCategory))
    errors.patientCategory = `Category must be one of: ${PATIENT_CATEGORIES.join(', ')}`;

  // The website converts the Nepali (BS) date to an English (AD) date before sending it,
  // so registrationDate always arrives here as YYYY-MM-DD in AD.
  if (body.registrationDate) {
    const d = parseDateOnly(String(body.registrationDate));
    if (!d) errors.registrationDate = 'Registration date must be a valid date (YYYY-MM-DD)';
    else data.registrationDate = d;
  } else {
    const now = new Date();
    data.registrationDate = new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()));
  }

  return { errors, data };
};


// POST /api/patients
export const createPatient = async (req, res, next) => {
  try {
    const { errors, data } = validatePatientInput(req.body || {});
    if (Object.keys(errors).length) {
      return res.status(400).json({ success: false, message: 'Validation failed', errors });
    }

    const patient = await Patient.create(data);
    res.status(201).json({ success: true, message: 'Patient added successfully', patient });
  } catch (error) {
    next(error);
  }
};

// GET /api/patients?search=&regNumber=&contact=&date=&from=&to=&category=&order=&page=&limit=
// date = one exact day (AD, YYYY-MM-DD)
// from / to = a range of days (AD, YYYY-MM-DD). "from" is included, "to" is NOT included.
// The website converts Nepali (BS) dates, months and years into these AD values.
// Every patient in the result also carries a "finance" summary (total cost, paid, due, status).
export const getPatients = async (req, res, next) => {
  try {
    const { search, regNumber, contact, date, from, to, category } = req.query;
    const page = Math.max(parseInt(req.query.page, 10) || 1, 1);
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 30, 1), 100);
    const sortDir = req.query.order === 'desc' ? -1 : 1;

    const filter = {};

    // Search bar: patient name or address only
    if (search && String(search).trim()) {
      const rx = new RegExp(escapeRegex(String(search).trim()), 'i');
      filter.$or = [{ patientName: rx }, { address: rx }];
    }

    // Separate registration number filter
    if (regNumber && String(regNumber).trim()) {
      filter.registrationNumber = {
        $regex: escapeRegex(String(regNumber).trim()),
        $options: 'i',
      };
    }

    // Separate contact number filter
    if (contact && String(contact).trim()) {
      filter.contactNumber = {
        $regex: escapeRegex(String(contact).trim()),
        $options: 'i',
      };
    }

    if (category) {
      if (!PATIENT_CATEGORIES.includes(category)) {
        return res.status(400).json({ success: false, message: 'Invalid patient category' });
      }
      filter.patientCategory = category;
    }

    if (date) {
      const start = parseDateOnly(String(date));
      if (!start) return res.status(400).json({ success: false, message: 'Invalid date. Use YYYY-MM-DD' });
      filter.registrationDate = { $gte: start, $lt: new Date(start.getTime() + 24 * 60 * 60 * 1000) };
    } else if (from || to) {
      const range = {};
      if (from) {
        const start = parseDateOnly(String(from));
        if (!start) return res.status(400).json({ success: false, message: 'Invalid from date. Use YYYY-MM-DD' });
        range.$gte = start;
      }
      if (to) {
        const end = parseDateOnly(String(to));
        if (!end) return res.status(400).json({ success: false, message: 'Invalid to date. Use YYYY-MM-DD' });
        range.$lt = end;
      }
      filter.registrationDate = range;
    }

    // Always sorted by registration number (not registration date).
    // numericOrdering makes 20 come before 100, and handles values like 70B / 100A.
    const [total, patientRows] = await Promise.all([
      Patient.countDocuments(filter),
      Patient.find(filter)
        .collation({ locale: 'en', numericOrdering: true })
        .sort({ registrationNumber: sortDir, createdAt: sortDir, _id: sortDir })
        .skip((page - 1) * limit)
        .limit(limit)
        .lean(),
    ]);

    // Add the payment summary to every patient on this page (one extra query for the whole page)
    const summaries = await getFinanceSummaries(patientRows.map((p) => p._id));
    const patients = patientRows.map((p) => ({ ...p, finance: summaries.get(String(p._id)) }));

    res.status(200).json({
      success: true,
      patients,
      pagination: { total, page, limit, totalPages: Math.max(Math.ceil(total / limit), 1) },
    });
  } catch (error) {
    next(error);
  }
};

// GET /api/patients/:id
export const getPatientById = async (req, res, next) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) {
      return res.status(400).json({ success: false, message: 'Invalid patient id' });
    }
    const found = await Patient.findById(req.params.id).lean();
    if (!found) return res.status(404).json({ success: false, message: 'Patient not found' });

    const summaries = await getFinanceSummaries([found._id]);
    const patient = { ...found, finance: summaries.get(String(found._id)) };
    res.status(200).json({ success: true, patient });
  } catch (error) {
    next(error);
  }
};

// PUT /api/patients/:id
export const updatePatient = async (req, res, next) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) {
      return res.status(400).json({ success: false, message: 'Invalid patient id' });
    }

    const { errors, data } = validatePatientInput(req.body || {});
    if (Object.keys(errors).length) {
      return res.status(400).json({ success: false, message: 'Validation failed', errors });
    }

    // validatePatientInput defaults the date to "today" when none is sent.
    // On update we must keep the existing date instead.
    if (!req.body.registrationDate) delete data.registrationDate;

    const patient = await Patient.findByIdAndUpdate(req.params.id, data, {
      new: true,
      runValidators: true,
    }).lean();

    if (!patient) return res.status(404).json({ success: false, message: 'Patient not found' });

    res.status(200).json({ success: true, message: 'Patient updated successfully', patient });
  } catch (error) {
      next(error);
  }
};

// DELETE /api/patients/:id
// A patient with treatment, payment or appointment records cannot be deleted: these records must be kept.
export const deletePatient = async (req, res, next) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) {
      return res.status(400).json({ success: false, message: 'Invalid patient id' });
    }

    const [treatmentCount, paymentCount, appointmentCount] = await Promise.all([
      Treatment.countDocuments({ patient: req.params.id }),
      PatientPayment.countDocuments({ patient: req.params.id }),
      Appointment.countDocuments({ patient: req.params.id }),
    ]);
    if (treatmentCount > 0 || paymentCount > 0) {
      return res.status(409).json({
        success: false,
        message: 'This patient has treatment or payment records and cannot be deleted. Financial records must be kept.',
      });
    }
    if (appointmentCount > 0) {
      return res.status(409).json({
        success: false,
        message: 'This patient has appointment records and cannot be deleted. Appointment history must be kept.',
      });
    }

    const patient = await Patient.findByIdAndDelete(req.params.id);
    if (!patient) return res.status(404).json({ success: false, message: 'Patient not found' });
    res.status(200).json({ success: true, message: 'Patient deleted successfully' });
  } catch (error) {
    next(error);
  }
};