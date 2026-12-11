import Treatment from '../models/Treatment.js';
import PatientPayment from '../models/PatientPayment.js';

export const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

// "YYYY-MM-DD" (AD) -> Date at UTC midnight, or null if it is not a real date
export const parseDateOnly = (value) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const d = new Date(`${value}T00:00:00.000Z`);
  return Number.isNaN(d.getTime()) ? null : d;
};

// Today's date in Nepal (UTC+5:45) at UTC midnight, so "today" is correct even though the server runs in UTC.
export const nepalToday = () => {
  const n = new Date(Date.now() + (5 * 60 + 45) * 60 * 1000);
  return new Date(Date.UTC(n.getUTCFullYear(), n.getUTCMonth(), n.getUTCDate()));
};

// Money amount: a number above 0 with at most 2 decimals. Returns the number, or null if invalid.
export const parseAmount = (value) => {
  const text = String(value ?? '').trim();
  if (!/^\d+(\.\d{1,2})?$/.test(text)) return null;
  const n = Number(text);
  if (n <= 0 || n > 100000000) return null;
  return n;
};

// Figures for ONE treatment. paid = sum of its valid payments.
export const treatmentFigures = (treatment, paid) => {
  const p = round2(paid);
  if (treatment.totalCost == null) {
    return { paid: p, due: null, progress: 0, paymentStatus: 'No cost set' };
  }
  const due = round2(Math.max(treatment.totalCost - p, 0));
  const progress = Math.min(100, Math.floor((Math.min(p, treatment.totalCost) / treatment.totalCost) * 100));
  const paymentStatus = due === 0 ? 'Paid' : p > 0 ? 'Partially Paid' : 'Unpaid';
  return { paid: p, due, progress, paymentStatus };
};

// Figures for ONE patient, built from their ACTIVE treatments.
// paidByTreatment is a Map: treatment id (string) -> total of valid payments.
export const buildSummary = (activeTreatments, paidByTreatment) => {
  let totalCost = 0;
  let totalPaid = 0;
  let totalDue = 0;
  let paidOnPriced = 0;
  let unpricedCount = 0;

  for (const t of activeTreatments) {
    const paid = paidByTreatment.get(String(t._id)) || 0;
    totalPaid += paid;
    if (t.totalCost == null) {
      unpricedCount += 1;
      continue;
    }
    totalCost += t.totalCost;
    paidOnPriced += Math.min(paid, t.totalCost);
    totalDue += Math.max(t.totalCost - paid, 0);
  }

  const treatmentCount = activeTreatments.length;
  const pricedCount = treatmentCount - unpricedCount;

  let paymentStatus = 'No cost set';
  if (pricedCount > 0) {
    if (round2(totalDue) === 0) paymentStatus = 'Paid';
    else if (paidOnPriced > 0) paymentStatus = 'Partially Paid';
    else paymentStatus = 'Unpaid';
  }

  const progress = totalCost > 0 ? Math.min(100, Math.floor((paidOnPriced / totalCost) * 100)) : 0;

  return {
    totalCost: round2(totalCost),
    totalPaid: round2(totalPaid),
    totalDue: round2(totalDue),
    progress,
    paymentStatus,
    treatmentCount,
    unpricedCount,
  };
};

// Finance summary for many patients at once (used by the patient list).
// Returns a Map: patient id (string) -> summary
export const getFinanceSummaries = async (patientIds) => {
  const result = new Map();
  if (!patientIds.length) return result;

  const [treatments, paidRows] = await Promise.all([
    Treatment.find({ patient: { $in: patientIds }, status: 'active' }).select('patient totalCost').lean(),
    PatientPayment.aggregate([
      { $match: { patient: { $in: patientIds }, status: 'valid' } },
      { $group: { _id: '$treatment', paid: { $sum: '$amount' } } },
    ]),
  ]);

  const paidByTreatment = new Map(paidRows.map((r) => [String(r._id), r.paid]));
  const byPatient = new Map();
  treatments.forEach((t) => {
    const key = String(t.patient);
    if (!byPatient.has(key)) byPatient.set(key, []);
    byPatient.get(key).push(t);
  });

  patientIds.forEach((id) => {
    result.set(String(id), buildSummary(byPatient.get(String(id)) || [], paidByTreatment));
  });
  return result;
};