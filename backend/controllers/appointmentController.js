import mongoose from 'mongoose';
import Appointment, {
  ACTIVE_APPOINTMENT_STATUSES,
  APPOINTMENT_STATUSES,
  REMINDER_STATUSES,
  TIME_PATTERN,
} from '../models/Appointment.js';
import Patient from '../models/Patient.js';
import { nepalToday, parseDateOnly } from '../utils/finance.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const PATIENT_FIELDS = 'patientName registrationNumber contactNumber patientCategory';

const escapeRegex = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const clean = (value) => String(value ?? '').trim();
const toIso = (date) => date.toISOString().slice(0, 10);

// Tomorrow in Nepal, at UTC midnight (nepalToday already handles the Nepal time zone)
const nepalTomorrow = () => new Date(nepalToday().getTime() + DAY_MS);

// A date typed more than 3 years ahead is almost certainly a typing mistake
const latestAllowedDate = () => {
  const t = nepalToday();
  return new Date(Date.UTC(t.getUTCFullYear() + 3, t.getUTCMonth(), t.getUTCDate()));
};

// Checks an appointment date (AD, YYYY-MM-DD) and time (HH:mm). Returns the errors and the clean values.
const checkSlot = (dateValue, timeValue) => {
  const errors = {};
  let date = null;

  const dateText = clean(dateValue);
  if (!dateText) {
    errors.appointmentDate = 'Appointment date is required';
  } else {
    date = parseDateOnly(dateText);
    if (!date) errors.appointmentDate = 'Appointment date must be a valid date (YYYY-MM-DD)';
    else if (date < nepalToday()) errors.appointmentDate = 'Appointment date cannot be in the past';
    else if (date > latestAllowedDate()) errors.appointmentDate = 'Appointment date is too far in the future';
  }

  const time = clean(timeValue);
  if (!time) errors.appointmentTime = 'Appointment time is required';
  else if (!TIME_PATTERN.test(time)) errors.appointmentTime = 'Appointment time must be HH:mm (for example 14:30)';

  return { errors, date, time };
};

const validationFailed = (res, errors) =>
  res.status(400).json({ success: false, message: 'Validation failed', errors });

// Finds an appointment by id. If it cannot, it sends the error response itself and returns null.
const loadAppointment = async (id, res) => {
  if (!mongoose.isValidObjectId(id)) {
    res.status(400).json({ success: false, message: 'Invalid appointment id' });
    return null;
  }
  const appointment = await Appointment.findById(id);
  if (!appointment) {
    res.status(404).json({ success: false, message: 'Appointment not found' });
    return null;
  }
  return appointment;
};

const sendAppointment = async (res, statusCode, message, appointment) => {
  await appointment.populate({ path: 'patient', select: PATIENT_FIELDS });
  res.status(statusCode).json({ success: true, message, appointment: appointment.toObject() });
};

// GET /api/appointments?date=&from=&to=&status=&search=&contact=&patientId=&limit=
// date = one exact day (AD, YYYY-MM-DD). from / to = a range ("from" included, "to" NOT included).
// status = one status or several separated by commas, e.g. upcoming,rescheduled
// search = patient name, contact = patient contact number, patientId = one patient's appointments
export const listAppointments = async (req, res, next) => {
  try {
    const { date, from, to, status, search, contact, patientId } = req.query;
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 500, 1), 1000);
    const filter = {};

    if (date) {
      const start = parseDateOnly(String(date));
      if (!start) return res.status(400).json({ success: false, message: 'Invalid date. Use YYYY-MM-DD' });
      filter.appointmentDate = { $gte: start, $lt: new Date(start.getTime() + DAY_MS) };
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
      filter.appointmentDate = range;
    }

    if (status) {
      const list = String(status)
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      if (!list.length || list.some((s) => !APPOINTMENT_STATUSES.includes(s))) {
        return res.status(400).json({ success: false, message: `Status must be one of: ${APPOINTMENT_STATUSES.join(', ')}` });
      }
      filter.status = { $in: list };
    }

    if (patientId) {
      if (!mongoose.isValidObjectId(patientId)) {
        return res.status(400).json({ success: false, message: 'Invalid patient id' });
      }
      filter.patient = patientId;
    } else {
      // Name and phone number live on the patient, so find the matching patients first
      const patientFilter = {};
      if (search && clean(search)) patientFilter.patientName = new RegExp(escapeRegex(clean(search)), 'i');
      if (contact && clean(contact)) patientFilter.contactNumber = new RegExp(escapeRegex(clean(contact)), 'i');
      if (Object.keys(patientFilter).length) {
        const matches = await Patient.find(patientFilter).select('_id').lean();
        filter.patient = { $in: matches.map((p) => p._id) };
      }
    }

    const appointments = await Appointment.find(filter)
      .sort({ appointmentDate: 1, appointmentTime: 1, createdAt: 1 })
      .limit(limit)
      .populate('patient', PATIENT_FIELDS)
      .lean();

    res.status(200).json({ success: true, appointments, count: appointments.length });
  } catch (error) {
    next(error);
  }
};

// GET /api/appointments/summary?from=&to=
// today / tomorrow / upcoming are always counted from Nepal's today.
// completed and cancelled are counted for the from/to range if one is sent (for example the month being viewed), otherwise all time.
export const getAppointmentSummary = async (req, res, next) => {
  try {
    const today = nepalToday();
    const tomorrow = nepalTomorrow();
    const dayAfter = new Date(tomorrow.getTime() + DAY_MS);

    const period = {};
    const { from, to } = req.query;
    if (from || to) {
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
      period.appointmentDate = range;
    }

    const [todayCount, tomorrowCount, upcomingCount, completedCount, cancelledCount] = await Promise.all([
      Appointment.countDocuments({ appointmentDate: { $gte: today, $lt: tomorrow }, status: { $ne: 'cancelled' } }),
      Appointment.countDocuments({ appointmentDate: { $gte: tomorrow, $lt: dayAfter }, status: { $in: ACTIVE_APPOINTMENT_STATUSES } }),
      Appointment.countDocuments({ appointmentDate: { $gte: today }, status: { $in: ACTIVE_APPOINTMENT_STATUSES } }),
      Appointment.countDocuments({ status: 'completed', ...period }),
      Appointment.countDocuments({ status: 'cancelled', ...period }),
    ]);

    res.status(200).json({
      success: true,
      todayAd: toIso(today),
      tomorrowAd: toIso(tomorrow),
      summary: {
        today: todayCount,
        tomorrow: tomorrowCount,
        upcoming: upcomingCount,
        completed: completedCount,
        cancelled: cancelledCount,
      },
    });
  } catch (error) {
    next(error);
  }
};

// GET /api/appointments/tomorrow  -> the patients to contact today for tomorrow's appointments
export const getTomorrowAppointments = async (req, res, next) => {
  try {
    const tomorrow = nepalTomorrow();
    const dayAfter = new Date(tomorrow.getTime() + DAY_MS);

    const appointments = await Appointment.find({
      appointmentDate: { $gte: tomorrow, $lt: dayAfter },
      status: { $in: ACTIVE_APPOINTMENT_STATUSES },
    })
      .sort({ appointmentTime: 1, createdAt: 1 })
      .populate('patient', PATIENT_FIELDS)
      .lean();

    const counts = {
      total: appointments.length,
      notContacted: appointments.filter((a) => a.reminderStatus === 'not_contacted').length,
      contacted: appointments.filter((a) => a.reminderStatus === 'contacted').length,
      confirmed: appointments.filter((a) => a.reminderStatus === 'confirmed').length,
      unableToReach: appointments.filter((a) => a.reminderStatus === 'unable_to_reach').length,
    };

    res.status(200).json({ success: true, dateAd: toIso(tomorrow), appointments, counts });
  } catch (error) {
    next(error);
  }
};

// GET /api/appointments/:id
export const getAppointmentById = async (req, res, next) => {
  try {
    const { id } = req.params;
    if (!mongoose.isValidObjectId(id)) {
      return res.status(400).json({ success: false, message: 'Invalid appointment id' });
    }
    const appointment = await Appointment.findById(id).populate('patient', PATIENT_FIELDS).lean();
    if (!appointment) return res.status(404).json({ success: false, message: 'Appointment not found' });
    res.status(200).json({ success: true, appointment });
  } catch (error) {
    next(error);
  }
};

// POST /api/appointments
// The admin books it by hand after confirming with the patient.
// appointmentDate arrives as AD (YYYY-MM-DD): the website converts the Nepali date first.
export const createAppointment = async (req, res, next) => {
  try {
    const body = req.body || {};
    const errors = {};

    if (!mongoose.isValidObjectId(body.patientId)) errors.patientId = 'Select a patient';

    const slot = checkSlot(body.appointmentDate, body.appointmentTime);
    Object.assign(errors, slot.errors);

    const purpose = clean(body.purpose);
    if (purpose.length > 200) errors.purpose = 'Purpose is too long (max 200 characters)';

    const notes = clean(body.notes);
    if (notes.length > 500) errors.notes = 'Notes are too long (max 500 characters)';

    const followUpOf = clean(body.followUpOf);
    if (followUpOf && !mongoose.isValidObjectId(followUpOf)) {
      return res.status(400).json({ success: false, message: 'Invalid appointment id' });
    }

    if (Object.keys(errors).length) return validationFailed(res, errors);

    const patient = await Patient.findById(body.patientId).select('_id').lean();
    if (!patient) return res.status(404).json({ success: false, message: 'Patient not found' });

    // A follow-up must come from an appointment of the same patient that was not cancelled
    if (followUpOf) {
      const source = await Appointment.findById(followUpOf).select('patient status').lean();
      if (!source || String(source.patient) !== String(patient._id)) {
        return res.status(404).json({ success: false, message: 'Original appointment not found for this patient' });
      }
      if (source.status === 'cancelled') {
        return res.status(409).json({ success: false, message: 'A follow-up cannot be booked from a cancelled appointment' });
      }
    }

    // Same patient already booked on the same day: ask first, unless the admin chose to book anyway
    if (body.allowDuplicate !== true) {
      const existing = await Appointment.exists({
        patient: patient._id,
        appointmentDate: slot.date,
        status: { $in: ACTIVE_APPOINTMENT_STATUSES },
      });
      if (existing) {
        return res.status(409).json({
          success: false,
          duplicate: true,
          message: 'This patient already has an appointment on this date.',
        });
      }
    }

    const appointment = await Appointment.create({
      patient: patient._id,
      appointmentDate: slot.date,
      appointmentTime: slot.time,
      purpose,
      notes,
      createdBy: req.admin._id,
      ...(followUpOf ? { type: 'followup', followUpOf } : {}),
    });

    const message = followUpOf ? 'Follow-up booked successfully' : 'Appointment booked successfully';
    await sendAppointment(res, 201, message, appointment);
  } catch (error) {
    next(error);
  }
};

// PUT /api/appointments/:id  (purpose and notes only; use reschedule, status and reminder for the rest)
export const updateAppointment = async (req, res, next) => {
  try {
    const appointment = await loadAppointment(req.params.id, res);
    if (!appointment) return;

    const body = req.body || {};
    const errors = {};
    let changed = false;

    if ('purpose' in body) {
      const purpose = clean(body.purpose);
      if (purpose.length > 200) errors.purpose = 'Purpose is too long (max 200 characters)';
      else {
        appointment.purpose = purpose;
        changed = true;
      }
    }
    if ('notes' in body) {
      const notes = clean(body.notes);
      if (notes.length > 500) errors.notes = 'Notes are too long (max 500 characters)';
      else {
        appointment.notes = notes;
        changed = true;
      }
    }

    if (Object.keys(errors).length) return validationFailed(res, errors);
    if (!changed) return res.status(400).json({ success: false, message: 'Nothing to update' });

    await appointment.save();
    await sendAppointment(res, 200, 'Appointment updated successfully', appointment);
  } catch (error) {
    next(error);
  }
};

// PATCH /api/appointments/:id/reschedule   { appointmentDate (AD), appointmentTime, reason }
// A cancelled appointment can also be rescheduled: that recalls it on the new date.
export const rescheduleAppointment = async (req, res, next) => {
  try {
    const appointment = await loadAppointment(req.params.id, res);
    if (!appointment) return;

    if (appointment.status === 'completed') {
      return res.status(409).json({
        success: false,
        message: 'A completed appointment cannot be rescheduled. Set it back to upcoming first.',
      });
    }

    const body = req.body || {};
    const slot = checkSlot(body.appointmentDate, body.appointmentTime);
    const errors = { ...slot.errors };

    const reason = clean(body.reason);
    if (reason.length > 300) errors.reason = 'Reason is too long (max 300 characters)';

    if (!Object.keys(errors).length && appointment.status !== 'cancelled') {
      const sameDate = appointment.appointmentDate.getTime() === slot.date.getTime();
      if (sameDate && appointment.appointmentTime === slot.time) {
        errors.appointmentDate = 'This is already the date and time of the appointment';
      }
    }
    if (Object.keys(errors).length) return validationFailed(res, errors);

    appointment.rescheduleHistory.push({
      fromDate: appointment.appointmentDate,
      fromTime: appointment.appointmentTime,
      toDate: slot.date,
      toTime: slot.time,
      reason,
      changedBy: req.admin._id,
    });
    appointment.appointmentDate = slot.date;
    appointment.appointmentTime = slot.time;
    appointment.status = 'rescheduled';

    // A new date needs a fresh reminder, so the old reminder status and note are cleared
    appointment.reminderStatus = 'not_contacted';
    appointment.reminderNote = '';
    appointment.reminderUpdatedAt = null;

    // If it was cancelled, rescheduling recalls it
    appointment.cancelledAt = null;
    appointment.cancelledBy = null;
    appointment.cancelReason = '';

    await appointment.save();
    await sendAppointment(res, 200, 'Appointment rescheduled successfully', appointment);
  } catch (error) {
    next(error);
  }
};

// PATCH /api/appointments/:id/status   { status: 'upcoming' | 'completed' | 'cancelled', reason }
// upcoming on a cancelled appointment = recall. The reason is only used when cancelling (optional).
// 'rescheduled' is set only by the reschedule endpoint.
export const changeAppointmentStatus = async (req, res, next) => {
  try {
    const body = req.body || {};
    const errors = {};

    const status = clean(body.status);
    if (!['upcoming', 'completed', 'cancelled'].includes(status)) {
      errors.status = 'Status must be upcoming, completed or cancelled (use reschedule to move an appointment)';
    }
    const reason = clean(body.reason);
    if (reason.length > 300) errors.reason = 'Reason is too long (max 300 characters)';
    if (Object.keys(errors).length) return validationFailed(res, errors);

    const appointment = await loadAppointment(req.params.id, res);
    if (!appointment) return;

    const current = appointment.status;
    const isActive = ACTIVE_APPOINTMENT_STATUSES.includes(current);

    if (current === status) {
      return res.status(409).json({ success: false, message: `This appointment is already ${status}` });
    }
    if (status === 'upcoming' && isActive) {
      return res.status(409).json({ success: false, message: 'This appointment is already scheduled' });
    }

    let message = '';

    if (current === 'cancelled') {
      // From cancelled the only possible step is recall
      if (status !== 'upcoming') {
        return res.status(409).json({ success: false, message: 'A cancelled appointment must be recalled first' });
      }
      if (appointment.appointmentDate < nepalToday()) {
        return res.status(409).json({
          success: false,
          message: 'The date of this appointment has passed. Reschedule it to a new date to recall it.',
        });
      }
      appointment.reminderStatus = 'not_contacted';
      appointment.reminderNote = '';
      appointment.reminderUpdatedAt = null;
      message = 'Appointment recalled';
    } else if (status === 'cancelled') {
      if (!isActive) {
        return res.status(409).json({ success: false, message: 'A completed appointment cannot be cancelled' });
      }
      appointment.cancelledAt = new Date();
      appointment.cancelledBy = req.admin._id;
      appointment.cancelReason = reason;
      message = 'Appointment cancelled';
    } else if (status === 'completed') {
      message = 'Appointment marked as completed';
    } else {
      // completed -> upcoming (undo a mistake)
      message = 'Appointment set back to upcoming';
    }

    if (status !== 'cancelled') {
      appointment.cancelledAt = null;
      appointment.cancelledBy = null;
      appointment.cancelReason = '';
    }
    appointment.status = status;

    await appointment.save();
    await sendAppointment(res, 200, message, appointment);
  } catch (error) {
    next(error);
  }
};

// PATCH /api/appointments/:id/reminder   { reminderStatus, reminderNote }
// Only the admin changes this, by hand, after contacting the patient.
export const updateAppointmentReminder = async (req, res, next) => {
  try {
    const appointment = await loadAppointment(req.params.id, res);
    if (!appointment) return;

    if (!ACTIVE_APPOINTMENT_STATUSES.includes(appointment.status)) {
      return res.status(409).json({
        success: false,
        message: 'Reminders can only be updated for upcoming or rescheduled appointments',
      });
    }

    const body = req.body || {};
    const errors = {};
    let changed = false;

    if ('reminderStatus' in body) {
      const value = clean(body.reminderStatus);
      if (!REMINDER_STATUSES.includes(value)) {
        errors.reminderStatus = `Reminder status must be one of: ${REMINDER_STATUSES.join(', ')}`;
      } else {
        appointment.reminderStatus = value;
        changed = true;
      }
    }
    if ('reminderNote' in body) {
      const note = clean(body.reminderNote);
      if (note.length > 300) errors.reminderNote = 'Note is too long (max 300 characters)';
      else {
        appointment.reminderNote = note;
        changed = true;
      }
    }

    if (Object.keys(errors).length) return validationFailed(res, errors);
    if (!changed) return res.status(400).json({ success: false, message: 'Nothing to update' });

    appointment.reminderUpdatedAt = new Date();
    await appointment.save();
    await sendAppointment(res, 200, 'Reminder updated successfully', appointment);
  } catch (error) {
    next(error);
  }
};