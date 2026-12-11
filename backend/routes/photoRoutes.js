import { Router } from 'express';
import { listPatientPhotos, createUploadSignature, savePhoto, deletePhoto } from '../controllers/photoController.js';
import protect from '../middleware/authMiddleware.js';

const router = Router();

// This router is mounted at /api, so protect is applied per route (not router.use)
router.get('/patients/:id/photos', protect, listPatientPhotos);
router.post('/treatments/:treatmentId/photos/signature', protect, createUploadSignature);
router.post('/treatments/:treatmentId/photos', protect, savePhoto);
router.delete('/photos/:id', protect, deletePhoto);

export default router;