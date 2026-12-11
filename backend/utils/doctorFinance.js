import DoctorAssignment from '../models/DoctorAssignment.js';
import DoctorPayment from '../models/DoctorPayment.js';
import { round2 } from './finance.js';

// Figures for ONE assignment. paid = sum of its valid payments.
export const assignmentFigures = (assignment, paid) => {
  const p = round2(paid);
  return { paid: p, payable: round2(Math.max(assignment.agreedAmount - p, 0)) };
};

// Total of valid payments per assignment, as a Map: assignment id (string) -> paid.
// match example: { assignment: { $in: [ids as ObjectIds] } }
export const getPaidByAssignment = async (match) => {
  const rows = await DoctorPayment.aggregate([
    { $match: { ...match, status: 'valid' } },
    { $group: { _id: '$assignment', paid: { $sum: '$amount' } } },
  ]);
  return new Map(rows.map((r) => [String(r._id), round2(r.paid)]));
};

// Totals for many doctors at once. Returns a Map: doctor id (string) -> totals.
// Only ACTIVE assignments count as "agreed".
export const getDoctorTotals = async (doctorIds) => {
  const result = new Map();
  doctorIds.forEach((id) =>
    result.set(String(id), { assignmentCount: 0, totalAgreed: 0, totalPaid: 0, totalPayable: 0 })
  );
  if (!doctorIds.length) return result;

  const assignments = await DoctorAssignment.find({ doctor: { $in: doctorIds }, status: 'active' })
    .select('doctor agreedAmount')
    .lean();
  const paidMap = await getPaidByAssignment({ assignment: { $in: assignments.map((a) => a._id) } });

  assignments.forEach((a) => {
    const s = result.get(String(a.doctor));
    const paid = paidMap.get(String(a._id)) || 0;
    s.assignmentCount += 1;
    s.totalAgreed += a.agreedAmount;
    s.totalPaid += paid;
    s.totalPayable += Math.max(a.agreedAmount - paid, 0);
  });

  result.forEach((s) => {
    s.totalAgreed = round2(s.totalAgreed);
    s.totalPaid = round2(s.totalPaid);
    s.totalPayable = round2(s.totalPayable);
  });
  return result;
};