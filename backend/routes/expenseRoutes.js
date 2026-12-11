import { Router } from 'express';
import { listExpenses, listExpenseCategories, createExpense, reverseExpense } from '../controllers/expenseController.js';
import protect from '../middleware/authMiddleware.js';

const router = Router();

// This router is mounted at /api, so protect is applied per route (not router.use)
router.get('/expenses/categories', protect, listExpenseCategories);
router.get('/expenses', protect, listExpenses);
router.post('/expenses', protect, createExpense);
router.post('/expenses/:id/reverse', protect, reverseExpense);

export default router;