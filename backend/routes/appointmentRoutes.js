import { Router } from 'express';
import {
  listAppointments,
  getAppointmentSummary,
  getTomorrowAppointments,
  getAppointmentById,
  createAppointment,
  updateAppointment,
  rescheduleAppointment,
  changeAppointmentStatus,
  updateAppointmentReminder,
} from '../controllers/appointmentController.js';
import protect from '../middleware/authMiddleware.js';

const router = Router();

// This router is mounted at /api, so protect is applied per route (not router.use)
// "summary" and "tomorrow" must stay above "/:id" so they are not mistaken for an id
router.get('/appointments', protect, listAppointments);
router.get('/appointments/summary', protect, getAppointmentSummary);
router.get('/appointments/tomorrow', protect, getTomorrowAppointments);
router.get('/appointments/:id', protect, getAppointmentById);
router.post('/appointments', protect, createAppointment);
router.put('/appointments/:id', protect, updateAppointment);
router.patch('/appointments/:id/reschedule', protect, rescheduleAppointment);
router.patch('/appointments/:id/status', protect, changeAppointmentStatus);
router.patch('/appointments/:id/reminder', protect, updateAppointmentReminder);

export default router;