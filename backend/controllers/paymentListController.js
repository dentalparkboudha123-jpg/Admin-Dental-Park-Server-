import mongoose from 'mongoose';
import Patient from '../models/Patient.js';
import PatientPayment from '../models/PatientPayment.js';
import { parseDateOnly, round2 } from '../utils/finance.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_PAGE_SIZE = 100;

const escapeRegex = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// A whole number of at least 1. Returns the fallback when nothing was sent, or null when the value is not valid.
const parsePositiveInt = (value, fallback) => {
  if (value === undefined || value === '') return fallback;
  const n = Number(value);
  return Number.isInteger(n) && n >= 1 ? n : null;
};

const QUERY_FIELDS = ['search', 'date', 'from', 'to', 'type', 'patientId', 'page', 'limit'];

const badRequest = (res, message) => res.status(400).json({ success: false, message });

// GET /api/payments?search=&date=&from=&to=&type=&patientId=&page=&limit=
// search = patient name, registration number or bill number (partial text is fine)
// date = one exact day (AD, YYYY-MM-DD). from / to = a range of days ("from" included, "to" NOT included)
// type = cash | bank  (bank means every payment method that is not Cash)
// patientId = only the payments of one patient
// The website converts Nepali (BS) dates, months and years into the AD values above.
// Every payment is its own row. Reversed payments are listed, but they are NOT counted in the summary.
export const getPaymentList = async (req, res, next) => {
  try {
    if (QUERY_FIELDS.some((name) => req.query[name] !== undefined && typeof req.query[name] !== 'string')) {
      return badRequest(res, 'Invalid query parameters');
    }
    const { search, date, from, to, type, patientId } = req.query;

    const requestedPage = parsePositiveInt(req.query.page, 1);
    if (requestedPage === null) return badRequest(res, 'Invalid page number');
    const limit = parsePositiveInt(req.query.limit, MAX_PAGE_SIZE);
    if (limit === null || limit > MAX_PAGE_SIZE) {
      return badRequest(res, `Limit must be a number from 1 to ${MAX_PAGE_SIZE}`);
    }

    const filter = {};

    // One patient only
    if (patientId) {
      if (!mongoose.isValidObjectId(patientId)) return badRequest(res, 'Invalid patient id');
      filter.patient = new mongoose.Types.ObjectId(patientId);
    }

    // Search: patient name, registration number or bill number (all payments in the database)
    const text = String(search || '').trim();
    if (text) {
      if (text.length > 100) return badRequest(res, 'Search text is too long (max 100 characters)');
      const rx = new RegExp(escapeRegex(text), 'i');
      const matchingPatients = await Patient.find({ $or: [{ patientName: rx }, { registrationNumber: rx }] })
        .select('_id')
        .lean();
      filter.$or = [{ billNumber: rx }];
      if (matchingPatients.length) filter.$or.push({ patient: { $in: matchingPatients.map((p) => p._id) } });
    }

    // Payment date
    if (date) {
      const start = parseDateOnly(String(date));
      if (!start) return badRequest(res, 'Invalid date. Use YYYY-MM-DD');
      filter.paymentDate = { $gte: start, $lt: new Date(start.getTime() + DAY_MS) };
    } else if (from || to) {
      const range = {};
      if (from) {
        const start = parseDateOnly(String(from));
        if (!start) return badRequest(res, 'Invalid from date. Use YYYY-MM-DD');
        range.$gte = start;
      }
      if (to) {
        const end = parseDateOnly(String(to));
        if (!end) return badRequest(res, 'Invalid to date. Use YYYY-MM-DD');
        range.$lt = end;
      }
      if (range.$gte && range.$lt && range.$gte >= range.$lt) {
        return badRequest(res, 'The from date must be before the to date');
      }
      filter.paymentDate = range;
    }

    // Cash or Bank
    if (type) {
      const wanted = String(type).toLowerCase();
      if (wanted === 'cash') filter.method = 'Cash';
      else if (wanted === 'bank') filter.method = { $ne: 'Cash' };
      else return badRequest(res, 'Type must be cash or bank');
    }

    // The summary counts valid payments only, the same rule the Accounting dashboard uses
    const [total, summaryRows, reversedCount] = await Promise.all([
      PatientPayment.countDocuments(filter),
      PatientPayment.aggregate([
        { $match: { ...filter, status: 'valid' } },
        {
          $group: {
            _id: null,
            totalAmount: { $sum: '$amount' },
            cashAmount: { $sum: { $cond: [{ $eq: ['$method', 'Cash'] }, '$amount', 0] } },
            count: { $sum: 1 },
          },
        },
      ]),
      PatientPayment.countDocuments({ ...filter, status: 'reversed' }),
    ]);

    const totalPages = Math.max(Math.ceil(total / limit), 1);
    const page = Math.min(requestedPage, totalPages);

    // Newest payment first. Same day: newest created first. The id is the last tie-breaker, so pages never repeat or skip a row.
    const rows = await PatientPayment.find(filter)
      .sort({ paymentDate: -1, createdAt: -1, _id: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .populate('patient', 'patientName registrationNumber')
      .lean();

    const payments = rows.map((p) => ({
      _id: p._id,
      billNumber: p.billNumber || '',
      paymentDate: p.paymentDate,
      amount: p.amount,
      method: p.method,
      status: p.status,
      reversedAt: p.reversedAt || null,
      reversalReason: p.reversalReason || '',
      patient: p.patient
        ? { _id: p.patient._id, patientName: p.patient.patientName || '', registrationNumber: p.patient.registrationNumber || '' }
        : null,
    }));

    const sums = summaryRows[0] || {};
    const totalAmount = round2(sums.totalAmount || 0);
    const cashAmount = round2(sums.cashAmount || 0);

    res.status(200).json({
      success: true,
      payments,
      pagination: { total, page, limit, totalPages },
      summary: {
        totalAmount,
        cashAmount,
        bankAmount: round2(totalAmount - cashAmount),
        transactionCount: sums.count || 0,
        reversedCount,
      },
    });
  } catch (error) {
    next(error);
  }
};