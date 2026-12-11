import Treatment from '../models/Treatment.js';
import PatientPayment from '../models/PatientPayment.js';
import DoctorPayment from '../models/DoctorPayment.js';
import DoctorAssignment from '../models/DoctorAssignment.js';
import Expense from '../models/Expense.js';
import { parseDateOnly, round2 } from '../utils/finance.js';
import { getPaidByAssignment } from '../utils/doctorFinance.js';

// { field: { $gte: from, $lt: to } } - either side can be missing
const dateMatch = (field, from, to) => {
  if (!from && !to) return {};
  const range = {};
  if (from) range.$gte = from;
  if (to) range.$lt = to;
  return { [field]: range };
};

// Sum of the valid amounts of one collection inside the period
const sumValid = async (Model, field, from, to) => {
  const rows = await Model.aggregate([
    { $match: { status: 'valid', ...dateMatch(field, from, to) } },
    { $group: { _id: null, total: { $sum: '$amount' } } },
  ]);
  return round2(rows[0]?.total || 0);
};

// One total per period slice. boundaries = ascending Dates, so N+1 boundaries make N slices.
const sliceTotals = async (Model, field, boundaries) => {
  const rows = await Model.aggregate([
    { $match: { status: 'valid', [field]: { $gte: boundaries[0], $lt: boundaries[boundaries.length - 1] } } },
    { $bucket: { groupBy: `$${field}`, boundaries, default: 'other', output: { total: { $sum: '$amount' } } } },
  ]);
  const byStart = new Map();
  rows.forEach((r) => {
    if (r._id !== 'other') byStart.set(new Date(r._id).getTime(), round2(r.total));
  });
  return boundaries.slice(0, -1).map((b) => byStart.get(b.getTime()) || 0);
};

// "2083-01-01,2083-02-01,..." -> array of Dates, or null if it is not valid
const parseBoundaries = (value) => {
  if (!value) return null;
  const dates = String(value)
    .split(',')
    .map((s) => parseDateOnly(s.trim()));
  if (dates.length < 2 || dates.length > 13 || dates.some((d) => !d)) return undefined;
  for (let i = 1; i < dates.length; i += 1) {
    if (dates[i] <= dates[i - 1]) return undefined;
  }
  return dates;
};

// GET /api/accounting/dashboard?from=YYYY-MM-DD&to=YYYY-MM-DD&boundaries=d1,d2,...
// "from" is included, "to" is NOT included. No dates = all time.
// "boundaries" (optional) gives a trend with one value per slice.
export const getAccountingDashboard = async (req, res, next) => {
  try {
    const { from, to, boundaries } = req.query;
    const fromDate = from ? parseDateOnly(String(from)) : null;
    const toDate = to ? parseDateOnly(String(to)) : null;
    if ((from && !fromDate) || (to && !toDate)) {
      return res.status(400).json({ success: false, message: 'Invalid date filter' });
    }
    const slices = parseBoundaries(boundaries);
    if (slices === undefined) {
      return res.status(400).json({ success: false, message: 'Invalid trend boundaries' });
    }

    const periodTreatmentFilter = { status: 'active', ...dateMatch('treatmentDate', fromDate, toDate) };

    const [
      income,
      doctorPaid,
      expenseTotal,
      expenseRows,
      methodRows,
      pricedTreatments,
      unpricedCount,
      allPricedTreatments,
      patientPaidRows,
      activeAssignments,
      paidByAssignment,
    ] = await Promise.all([
      sumValid(PatientPayment, 'paymentDate', fromDate, toDate),
      sumValid(DoctorPayment, 'paymentDate', fromDate, toDate),
      sumValid(Expense, 'expenseDate', fromDate, toDate),
      Expense.aggregate([
        { $match: { status: 'valid', ...dateMatch('expenseDate', fromDate, toDate) } },
        { $group: { _id: '$category', total: { $sum: '$amount' } } },
      ]),
      // Money received, split by payment method
      PatientPayment.aggregate([
        { $match: { status: 'valid', ...dateMatch('paymentDate', fromDate, toDate) } },
        { $group: { _id: '$method', total: { $sum: '$amount' } } },
      ]),
      Treatment.find({ ...periodTreatmentFilter, totalCost: { $ne: null } }).select('totalCost').lean(),
      Treatment.countDocuments({ ...periodTreatmentFilter, totalCost: null }),
      // ---- all time, for the "still owed" figures ----
      Treatment.find({ status: 'active', totalCost: { $ne: null } }).select('totalCost').lean(),
      PatientPayment.aggregate([
        { $match: { status: 'valid' } },
        { $group: { _id: '$treatment', paid: { $sum: '$amount' } } },
      ]),
      DoctorAssignment.find({ status: 'active' }).select('agreedAmount').lean(),
      getPaidByAssignment({}),
    ]);

    // Projected profit: cost of the period's priced treatments minus what doctors were promised for them
    const billed = round2(pricedTreatments.reduce((s, t) => s + t.totalCost, 0));
    let doctorAgreed = 0;
    if (pricedTreatments.length) {
      const rows = await DoctorAssignment.aggregate([
        { $match: { status: 'active', treatment: { $in: pricedTreatments.map((t) => t._id) } } },
        { $group: { _id: null, total: { $sum: '$agreedAmount' } } },
      ]);
      doctorAgreed = round2(rows[0]?.total || 0);
    }

    // Still owed by patients (all time)
    const paidByTreatment = new Map(patientPaidRows.map((r) => [String(r._id), r.paid]));
    const patientDue = round2(
      allPricedTreatments.reduce((s, t) => s + Math.max(t.totalCost - (paidByTreatment.get(String(t._id)) || 0), 0), 0)
    );

    // Still owed to doctors (all time)
    const doctorPayable = round2(
      activeAssignments.reduce((s, a) => s + Math.max(a.agreedAmount - (paidByAssignment.get(String(a._id)) || 0), 0), 0)
    );

    let trend = null;
    if (slices) {
      const [tIncome, tDoctor, tExpenses] = await Promise.all([
        sliceTotals(PatientPayment, 'paymentDate', slices),
        sliceTotals(DoctorPayment, 'paymentDate', slices),
        sliceTotals(Expense, 'expenseDate', slices),
      ]);
      trend = { income: tIncome, doctorPaid: tDoctor, expenses: tExpenses };
    }

    res.status(200).json({
      success: true,
      totals: {
        income,
        doctorPaid,
        expenses: expenseTotal,
        netProfit: round2(income - doctorPaid - expenseTotal),
        billed,
        doctorAgreed,
        projectedProfit: round2(billed - doctorAgreed - expenseTotal),
        pricedTreatments: pricedTreatments.length,
        unpricedTreatments: unpricedCount,
      },
      outstanding: { patientDue, doctorPayable },
      expensesByCategory: expenseRows
        .map((r) => ({ category: r._id, total: round2(r.total) }))
        .sort((a, b) => b.total - a.total),
      incomeByMethod: methodRows
        .map((r) => ({ method: r._id || 'Other', total: round2(r.total) }))
        .sort((a, b) => b.total - a.total),
      trend,
    });
  } catch (error) {
    next(error);
  }
};