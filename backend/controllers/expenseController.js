import mongoose from 'mongoose';
import Expense, { EXPENSE_CATEGORIES } from '../models/Expense.js';
import { PAYMENT_METHODS } from '../models/PatientPayment.js';
import { nepalToday, parseAmount, parseDateOnly, round2 } from '../utils/finance.js';

const AMOUNT_MESSAGE = 'Enter a valid amount above 0 (up to 2 decimals)';

// Letters (any language), numbers, spaces and  & - / ( ) . , '
const CATEGORY_PATTERN = /^[\p{L}\p{N} &\-/().,']+$/u;

const escapeRegex = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// An expense date may be at most 1 day ahead of Nepal's today
const latestAllowedDate = () => new Date(nepalToday().getTime() + 24 * 60 * 60 * 1000);

const checkReason = (value) => {
  const reason = String(value || '').trim();
  if (reason.length < 3) return { error: 'Please give a reason (at least 3 characters)' };
  if (reason.length > 300) return { error: 'Reason is too long (max 300 characters)' };
  return { reason };
};

const cleanCategoryText = (value) => String(value || '').replace(/\s+/g, ' ').trim();

// Ready-made categories first, then every custom category already used in an expense
const getKnownCategories = async () => {
  const used = await Expense.distinct('category');
  const custom = used.filter((c) => c && !EXPENSE_CATEGORIES.includes(c));
  return [...EXPENSE_CATEGORIES, ...custom];
};

// GET /api/expenses/categories
export const listExpenseCategories = async (req, res, next) => {
  try {
    const known = await getKnownCategories();
    const custom = known.filter((c) => !EXPENSE_CATEGORIES.includes(c)).sort((a, b) => a.localeCompare(b));
    res.status(200).json({ success: true, categories: [...EXPENSE_CATEGORIES, ...custom], defaults: EXPENSE_CATEGORIES });
  } catch (error) {
    next(error);
  }
};

// GET /api/expenses?page=&limit=&search=&category=&status=valid|reversed&from=YYYY-MM-DD&to=YYYY-MM-DD
// "from" is included, "to" is NOT included (same as bsPeriodToAdRange on the frontend).
export const listExpenses = async (req, res, next) => {
  try {
    const { search, category, status, from, to } = req.query;
    const page = Math.max(parseInt(req.query.page, 10) || 1, 1);
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 20, 1), 100);

    const base = {};
    const categoryFilter = cleanCategoryText(category);
    if (categoryFilter) base.category = categoryFilter.slice(0, 40);

    const fromDate = from ? parseDateOnly(String(from)) : null;
    const toDate = to ? parseDateOnly(String(to)) : null;
    if ((from && !fromDate) || (to && !toDate)) {
      return res.status(400).json({ success: false, message: 'Invalid date filter' });
    }
    if (fromDate || toDate) {
      base.expenseDate = {};
      if (fromDate) base.expenseDate.$gte = fromDate;
      if (toDate) base.expenseDate.$lt = toDate;
    }

    if (search && String(search).trim()) {
      const rx = new RegExp(escapeRegex(String(search).trim()), 'i');
      base.$or = [{ payee: rx }, { note: rx }, { reference: rx }];
    }

    // The list can show reversed entries, but the totals only count valid ones
    const listFilter = { ...base };
    if (status === 'valid' || status === 'reversed') listFilter.status = status;

    const [total, expenses, categoryRows] = await Promise.all([
      Expense.countDocuments(listFilter),
      Expense.find(listFilter)
        .sort({ expenseDate: -1, createdAt: -1 })
        .skip((page - 1) * limit)
        .limit(limit)
        .populate('createdBy', 'name')
        .populate('reversedBy', 'name')
        .lean(),
      Expense.aggregate([
        { $match: { ...base, status: 'valid' } },
        { $group: { _id: '$category', total: { $sum: '$amount' }, count: { $sum: 1 } } },
      ]),
    ]);

    const byCategory = categoryRows
      .map((r) => ({ category: r._id, total: round2(r.total), count: r.count }))
      .sort((a, b) => b.total - a.total);

    const summary = {
      totalAmount: round2(byCategory.reduce((s, r) => s + r.total, 0)),
      count: byCategory.reduce((s, r) => s + r.count, 0),
      byCategory,
    };

    res.status(200).json({
      success: true,
      expenses,
      summary,
      pagination: { page, limit, total, pages: Math.max(Math.ceil(total / limit), 1) },
    });
  } catch (error) {
    next(error);
  }
};

// POST /api/expenses
export const createExpense = async (req, res, next) => {
  try {
    const { category, amount, expenseDate, payee, method, reference, note, idempotencyKey } = req.body || {};
    const errors = {};
    const key = String(idempotencyKey || '').trim().slice(0, 100);

    let cleanCategory = cleanCategoryText(category);
    if (!cleanCategory) errors.category = 'Select a category or type your own';
    else if (cleanCategory.length < 2) errors.category = 'Category is too short (at least 2 characters)';
    else if (cleanCategory.length > 40) errors.category = 'Category is too long (max 40 characters)';
    else if (!CATEGORY_PATTERN.test(cleanCategory)) errors.category = 'Category can only have letters, numbers, spaces and & - / ( ) . , \'';
    else {
      // "food" typed when "Food" already exists -> reuse the existing spelling
      const known = await getKnownCategories();
      const match = known.find((c) => c.toLowerCase() === cleanCategory.toLowerCase());
      if (match) cleanCategory = match;
    }

    const amt = parseAmount(amount);
    if (amt === null) errors.amount = AMOUNT_MESSAGE;

    let date = nepalToday();
    if (expenseDate) {
      date = parseDateOnly(String(expenseDate));
      if (!date) errors.expenseDate = 'Expense date must be a valid date';
      else if (date > latestAllowedDate()) errors.expenseDate = 'Expense date cannot be in the future';
    }

    const cleanPayee = String(payee || '').trim();
    if (cleanPayee.length > 120) errors.payee = 'Paid to is too long (max 120 characters)';

    const cleanMethod = method ? String(method).trim() : 'Cash';
    if (!PAYMENT_METHODS.includes(cleanMethod)) errors.method = `Method must be one of: ${PAYMENT_METHODS.join(', ')}`;

    const cleanReference = String(reference || '').trim();
    if (cleanReference.length > 100) errors.reference = 'Reference is too long (max 100 characters)';

    const cleanNote = String(note || '').trim();
    if (cleanNote.length > 300) errors.note = 'Note is too long (max 300 characters)';

    if (Object.keys(errors).length) {
      return res.status(400).json({ success: false, message: 'Validation failed', errors });
    }

    // Same form submitted twice -> return the expense that was already saved
    if (key) {
      const existing = await Expense.findOne({ idempotencyKey: key }).lean();
      if (existing) {
        return res
          .status(200)
          .json({ success: true, duplicate: true, message: 'This expense was already recorded', expense: existing });
      }
    }

    try {
      const expense = await Expense.create({
        category: cleanCategory,
        amount: amt,
        expenseDate: date,
        payee: cleanPayee,
        method: cleanMethod,
        reference: cleanReference,
        note: cleanNote,
        createdBy: req.admin._id,
        ...(key ? { idempotencyKey: key } : {}),
      });
      return res.status(201).json({ success: true, message: 'Expense recorded successfully', expense });
    } catch (createError) {
      if (createError?.code === 11000 && key) {
        const existing = await Expense.findOne({ idempotencyKey: key }).lean();
        if (existing) {
          return res
            .status(200)
            .json({ success: true, duplicate: true, message: 'This expense was already recorded', expense: existing });
        }
      }
      throw createError;
    }
  } catch (error) {
    next(error);
  }
};

// POST /api/expenses/:id/reverse
export const reverseExpense = async (req, res, next) => {
  try {
    const { id } = req.params;
    if (!mongoose.isValidObjectId(id)) {
      return res.status(400).json({ success: false, message: 'Invalid expense id' });
    }
    const check = checkReason(req.body?.reason);
    if (check.error) {
      return res.status(400).json({ success: false, message: 'Validation failed', errors: { reason: check.error } });
    }

    const expense = await Expense.findById(id);
    if (!expense) return res.status(404).json({ success: false, message: 'Expense not found' });
    if (expense.status === 'reversed') {
      return res.status(409).json({ success: false, message: 'This expense is already reversed' });
    }

    expense.status = 'reversed';
    expense.reversedAt = new Date();
    expense.reversedBy = req.admin._id;
    expense.reversalReason = check.reason;
    await expense.save();

    res.status(200).json({ success: true, message: 'Expense reversed. It stays in the history.', expense });
  } catch (error) {
    next(error);
  }
};