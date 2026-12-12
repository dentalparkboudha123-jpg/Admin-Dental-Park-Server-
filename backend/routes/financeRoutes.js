import { Router } from 'express';
import {
  getPatientFinance,
  createTreatment,
  updateTreatment,
  cancelTreatment,
  createPayment,
  reversePayment,
  updatePaymentBillNumber,
} from '../controllers/financeController.js';
import { getPaymentList } from '../controllers/paymentListController.js';
import protect from '../middleware/authMiddleware.js';

const router = Router();

// This router is mounted at /api, so protect is applied per route (not router.use)
router.get('/patients/:id/finance', protect, getPatientFinance);

router.post('/treatments', protect, createTreatment);
router.put('/treatments/:id', protect, updateTreatment);
router.post('/treatments/:id/cancel', protect, cancelTreatment);

router.get('/payments', protect, getPaymentList);
router.post('/payments', protect, createPayment);
router.patch('/payments/:id/bill-number', protect, updatePaymentBillNumber);
router.post('/payments/:id/reverse', protect, reversePayment);

export default router;