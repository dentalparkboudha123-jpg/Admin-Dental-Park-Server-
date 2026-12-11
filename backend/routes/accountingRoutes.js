import { Router } from 'express';
import { getAccountingDashboard } from '../controllers/accountingController.js';
import protect from '../middleware/authMiddleware.js';

const router = Router();

// This router is mounted at /api, so protect is applied per route (not router.use)
router.get('/accounting/dashboard', protect, getAccountingDashboard);

export default router;