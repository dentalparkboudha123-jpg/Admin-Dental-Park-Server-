import Doctor from '../models/Doctor.js';
import DoctorPayment from '../models/DoctorPayment.js';
import Expense from '../models/Expense.js';
import PatientPayment from '../models/PatientPayment.js';
import { parseDateOnly, round2 } from '../utils/finance.js';

const MAX_ROWS = 10000;

// Reports need both dates. "from" is included, "to" is NOT included (the frontend adds one day to the admin's last day).
const getRange = (req) => {
  const from = req.query.from ? parseDateOnly(String(req.query.from)) : null;
  const to = req.query.to ? parseDateOnly(String(req.query.to)) : null;
  if (!from || !to) return { error: 'Choose a valid from and to date' };
  if (to <= from) return { error: 'The "to" date must be after the "from" date' };
  return { from, to };
};

const tooMany = (res) =>
  res.status(400).json({ success: false, message: `This report has more than ${MAX_ROWS} rows. Please choose a shorter date range.` });

const sumRows = (rows) => round2(rows.reduce((s, r) => s + r.amount, 0));

// rows -> [{ name, total, count }] biggest first
const groupTotals = (rows, keyFn) => {
  const map = new Map();
  rows.forEach((r) => {
    const key = keyFn(r) || 'Not set';
    const current = map.get(key) || { name: key, total: 0, count: 0 };
    current.total += r.amount;
    current.count += 1;
    map.set(key, current);
  });
  return [...map.values()].map((g) => ({ ...g, total: round2(g.total) })).sort((a, b) => b.total - a.total);
};

// GET /api/reports/income?from=&to=
export const getIncomeReport = async (req, res, next) => {
  try {
    const range = getRange(req);
    if (range.error) return res.status(400).json({ success: false, message: range.error });

    const filter = { status: 'valid', paymentDate: { $gte: range.from, $lt: range.to } };
    if ((await PatientPayment.countDocuments(filter)) > MAX_ROWS) return tooMany(res);

    const payments = await PatientPayment.find(filter)
      .sort({ paymentDate: 1, createdAt: 1 })
      .populate('patient', 'patientName registrationNumber')
      .populate('treatment', 'title')
      .lean();

    const rows = payments.map((p) => ({
      date: p.paymentDate,
      patientName: p.patient?.patientName || '',
      registrationNumber: p.patient?.registrationNumber ?? '',
      treatment: p.treatment?.title || '',
      method: p.method,
      reference: p.reference || '',
      amount: p.amount,
    }));

    res.status(200).json({
      success: true,
      rows,
      totals: { total: sumRows(rows), count: rows.length, byMethod: groupTotals(rows, (r) => r.method) },
    });
  } catch (error) {
    next(error);
  }
};

// GET /api/reports/doctor-payments?from=&to=
export const getDoctorPaymentsReport = async (req, res, next) => {
  try {
    const range = getRange(req);
    if (range.error) return res.status(400).json({ success: false, message: range.error });

    const filter = { status: 'valid', paymentDate: { $gte: range.from, $lt: range.to } };
    if ((await DoctorPayment.countDocuments(filter)) > MAX_ROWS) return tooMany(res);

    const payments = await DoctorPayment.find(filter)
      .sort({ paymentDate: 1, createdAt: 1 })
      .populate('doctor', 'name')
      .populate({
        path: 'assignment',
        select: 'patient treatment',
        populate: [
          { path: 'patient', select: 'patientName registrationNumber' },
          { path: 'treatment', select: 'title' },
        ],
      })
      .lean();

    const rows = payments.map((p) => ({
      date: p.paymentDate,
      doctorName: p.doctor?.name || '',
      patientName: p.assignment?.patient?.patientName || '',
      treatment: p.assignment?.treatment?.title || '',
      method: p.method,
      reference: p.reference || '',
      amount: p.amount,
    }));

    res.status(200).json({
      success: true,
      rows,
      totals: {
        total: sumRows(rows),
        count: rows.length,
        byDoctor: groupTotals(rows, (r) => r.doctorName),
        byMethod: groupTotals(rows, (r) => r.method),
      },
    });
  } catch (error) {
    next(error);
  }
};

// GET /api/reports/expenses?from=&to=
export const getExpensesReport = async (req, res, next) => {
  try {
    const range = getRange(req);
    if (range.error) return res.status(400).json({ success: false, message: range.error });

    const filter = { status: 'valid', expenseDate: { $gte: range.from, $lt: range.to } };
    if ((await Expense.countDocuments(filter)) > MAX_ROWS) return tooMany(res);

    const expenses = await Expense.find(filter).sort({ expenseDate: 1, createdAt: 1 }).lean();

    const rows = expenses.map((x) => ({
      date: x.expenseDate,
      category: x.category,
      payee: x.payee || '',
      method: x.method,
      reference: x.reference || '',
      note: x.note || '',
      amount: x.amount,
    }));

    res.status(200).json({
      success: true,
      rows,
      totals: {
        total: sumRows(rows),
        count: rows.length,
        byCategory: groupTotals(rows, (r) => r.category),
        byMethod: groupTotals(rows, (r) => r.method),
      },
    });
  } catch (error) {
    next(error);
  }
};

// Sum of valid amounts grouped by one field, inside the period
const groupSum = (Model, dateField, groupExpression, from, to) =>
  Model.aggregate([
    { $match: { status: 'valid', [dateField]: { $gte: from, $lt: to } } },
    { $group: { _id: groupExpression, total: { $sum: '$amount' }, count: { $sum: 1 } } },
  ]);

const toGroups = (rows, nameFn) =>
  rows
    .map((r) => ({ name: nameFn(r._id) || 'Not set', total: round2(r.total), count: r.count }))
    .sort((a, b) => b.total - a.total);

const sumGroups = (groups) => round2(groups.reduce((s, g) => s + g.total, 0));

// GET /api/reports/profit-loss?from=&to=   (cash basis, same as the accounting dashboard)
export const getProfitLossReport = async (req, res, next) => {
  try {
    const range = getRange(req);
    if (range.error) return res.status(400).json({ success: false, message: range.error });

    const [incomeRows, doctorRows, expenseRows] = await Promise.all([
      groupSum(PatientPayment, 'paymentDate', '$method', range.from, range.to),
      groupSum(DoctorPayment, 'paymentDate', '$doctor', range.from, range.to),
      groupSum(Expense, 'expenseDate', '$category', range.from, range.to),
    ]);

    const doctors = await Doctor.find({ _id: { $in: doctorRows.map((r) => r._id) } })
      .select('name')
      .lean();
    const doctorName = new Map(doctors.map((d) => [String(d._id), d.name]));

    const byMethod = toGroups(incomeRows, (id) => id);
    const byDoctor = toGroups(doctorRows, (id) => doctorName.get(String(id)))
    const byCategory = toGroups(expenseRows, (id) => id);

    const incomeTotal = sumGroups(byMethod);
    const doctorTotal = sumGroups(byDoctor);
    const expenseTotal = sumGroups(byCategory);

    res.status(200).json({
      success: true,
      income: { total: incomeTotal, byMethod },
      doctorPayments: { total: doctorTotal, byDoctor },
      expenses: { total: expenseTotal, byCategory },
      netProfit: round2(incomeTotal - doctorTotal - expenseTotal),
    });
  } catch (error) {
    next(error);
  }
};