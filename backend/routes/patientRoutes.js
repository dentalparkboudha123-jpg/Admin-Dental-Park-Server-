import { Router } from 'express';
import {
  createPatient,
  getPatients,
  getPatientById,
  updatePatient,
  deletePatient,
} from '../controllers/patientController.js';
import protect from '../middleware/authMiddleware.js';

const router = Router();

router.use(protect); // every patient route requires a logged-in admin

router.route('/').post(createPatient).get(getPatients);
router.route('/:id').get(getPatientById).put(updatePatient).delete(deletePatient);

export default router;