import { Router } from 'express';
import {
  getPatientFinance,
  createTreatment,
  updateTreatment,
  cancelTreatment,
  createPayment,
  reversePayment,
} from '../controllers/financeController.js';
import protect from '../middleware/authMiddleware.js';

const router = Router();

// This router is mounted at /api, so protect is applied per route (not router.use)
router.get('/patients/:id/finance', protect, getPatientFinance);

router.post('/treatments', protect, createTreatment);
router.put('/treatments/:id', protect, updateTreatment);
router.post('/treatments/:id/cancel', protect, cancelTreatment);

router.post('/payments', protect, createPayment);
router.post('/payments/:id/reverse', protect, reversePayment);

export default router;