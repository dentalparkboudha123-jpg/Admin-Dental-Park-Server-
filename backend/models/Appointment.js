import mongoose from 'mongoose';

export const APPOINTMENT_STATUSES = ['upcoming', 'completed', 'cancelled', 'rescheduled'];
// "upcoming" and "rescheduled" are both appointments that still have to happen
export const ACTIVE_APPOINTMENT_STATUSES = ['upcoming', 'rescheduled'];
export const REMINDER_STATUSES = ['not_contacted', 'contacted', 'confirmed', 'unable_to_reach'];
// A follow-up is a normal appointment that was booked from an earlier one
export const APPOINTMENT_TYPES = ['appointment', 'followup'];

// 24-hour time, e.g. 09:30 or 14:00. Always means Nepal time.
export const TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;

// One entry is added every time an appointment is moved to a new date or time
const rescheduleSchema = new mongoose.Schema(
  {
    fromDate: { type: Date, required: true },
    fromTime: { type: String, required: true },
    toDate: { type: Date, required: true },
    toTime: { type: String, required: true },
    reason: { type: String, trim: true, maxlength: 300, default: '' },
    changedAt: { type: Date, default: Date.now },
    changedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'Admin', default: null },
  },
  { _id: false }
);

const appointmentSchema = new mongoose.Schema(
  {
    patient: { type: mongoose.Schema.Types.ObjectId, ref: 'Patient', required: true },
    // AD date at UTC midnight (same way registrationDate is stored). The website shows it as a Nepali (BS) date.
    appointmentDate: { type: Date, required: true },
    appointmentTime: { type: String, required: true, match: TIME_PATTERN },
    purpose: { type: String, trim: true, maxlength: 200, default: '' },
    notes: { type: String, trim: true, maxlength: 500, default: '' },
    status: { type: String, enum: APPOINTMENT_STATUSES, default: 'upcoming' },

    // Older records have no type, which simply means a normal appointment
    type: { type: String, enum: APPOINTMENT_TYPES, default: 'appointment' },
    // The appointment this follow-up was booked from
    followUpOf: { type: mongoose.Schema.Types.ObjectId, ref: 'Appointment', default: null },

    // Cancelled appointments are kept (never deleted) and can be recalled
    cancelledAt: { type: Date, default: null },
    cancelledBy: { type: mongoose.Schema.Types.ObjectId, ref: 'Admin', default: null },
    cancelReason: { type: String, trim: true, maxlength: 300, default: '' },

    rescheduleHistory: { type: [rescheduleSchema], default: [] },

    // One-day-before reminder. The admin sets these by hand after contacting the patient.
    reminderStatus: { type: String, enum: REMINDER_STATUSES, default: 'not_contacted' },
    reminderNote: { type: String, trim: true, maxlength: 300, default: '' },
    reminderUpdatedAt: { type: Date, default: null },

    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'Admin', default: null },
  },
  { timestamps: true }
);

appointmentSchema.index({ appointmentDate: 1, appointmentTime: 1 });
appointmentSchema.index({ patient: 1, appointmentDate: 1 });
appointmentSchema.index({ status: 1, appointmentDate: 1 });

export default mongoose.model('Appointment', appointmentSchema);