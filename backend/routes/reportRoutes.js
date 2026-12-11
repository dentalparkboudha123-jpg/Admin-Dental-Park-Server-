import { Router } from 'express';
import {
  getIncomeReport,
  getDoctorPaymentsReport,
  getExpensesReport,
  getProfitLossReport,
} from '../controllers/reportController.js';
import protect from '../middleware/authMiddleware.js';

const router = Router();

// This router is mounted at /api, so protect is applied per route (not router.use)
router.get('/reports/income', protect, getIncomeReport);
router.get('/reports/doctor-payments', protect, getDoctorPaymentsReport);
router.get('/reports/expenses', protect, getExpensesReport);
router.get('/reports/profit-loss', protect, getProfitLossReport);

export default router;