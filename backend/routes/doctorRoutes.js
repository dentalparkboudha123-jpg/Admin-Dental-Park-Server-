import { Router } from 'express';
import {
  listDoctors,
  createDoctor,
  updateDoctor,
  getDoctorById,
  getPatientDoctorAssignments,
  createAssignment,
  updateAssignment,
  cancelAssignment,
  createDoctorPayment,
  reverseDoctorPayment,
} from '../controllers/doctorController.js';
import protect from '../middleware/authMiddleware.js';

const router = Router();

// This router is mounted at /api, so protect is applied per route (not router.use)
router.get('/doctors', protect, listDoctors);
router.post('/doctors', protect, createDoctor);
router.get('/doctors/:id', protect, getDoctorById);
router.put('/doctors/:id', protect, updateDoctor);

router.get('/patients/:id/doctor-assignments', protect, getPatientDoctorAssignments);

router.post('/doctor-assignments', protect, createAssignment);
router.put('/doctor-assignments/:id', protect, updateAssignment);
router.post('/doctor-assignments/:id/cancel', protect, cancelAssignment);

router.post('/doctor-payments', protect, createDoctorPayment);
router.post('/doctor-payments/:id/reverse', protect, reverseDoctorPayment);

export default router;