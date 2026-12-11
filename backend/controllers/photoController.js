import { randomUUID } from 'node:crypto';
import mongoose from 'mongoose';
import cloudinary, { cloudinaryReady } from '../config/cloudinary.js';
import Patient from '../models/Patient.js';
import Treatment from '../models/Treatment.js';
import TreatmentPhoto from '../models/TreatmentPhoto.js';

const ALLOWED_FORMATS = ['jpg', 'jpeg', 'png', 'webp'];
const MAX_BYTES = 10 * 1024 * 1024; // 10 MB

const folderFor = (patientId, treatmentId) => `dental-park/treatment-photos/${patientId}/${treatmentId}`;

const fail = (res, status, message) => res.status(status).json({ success: false, message });

const notReady = (res) => fail(res, 503, 'Photo uploads are not set up yet. Add the Cloudinary keys to backend/.env.');

// Checks that the treatment exists, belongs to this patient and still accepts photos.
// If not, it sends the error response itself and returns null.
const loadOpenTreatment = async (req, res) => {
  const { treatmentId } = req.params;
  const patientId = String(req.body?.patientId || '');
  if (!mongoose.isValidObjectId(treatmentId) || !mongoose.isValidObjectId(patientId)) {
    fail(res, 400, 'Invalid patient or treatment id');
    return null;
  }
  const treatment = await Treatment.findById(treatmentId).select('patient status').lean();
  if (!treatment || String(treatment.patient) !== patientId) {
    fail(res, 404, 'Treatment not found for this patient');
    return null;
  }
  if (treatment.status !== 'active') {
    fail(res, 409, 'Photos cannot be added to a cancelled treatment');
    return null;
  }
  return treatment;
};

// GET /api/patients/:id/photos
export const listPatientPhotos = async (req, res, next) => {
  try {
    const { id } = req.params;
    if (!mongoose.isValidObjectId(id)) return fail(res, 400, 'Invalid patient id');
    if (!(await Patient.exists({ _id: id }))) return fail(res, 404, 'Patient not found');

    const photos = await TreatmentPhoto.find({ patient: id }).sort({ createdAt: 1 }).lean();
    res.status(200).json({ success: true, photos });
  } catch (error) {
    next(error);
  }
};

// POST /api/treatments/:treatmentId/photos/signature   { patientId }
// One signature allows ONE upload to a file name chosen here. The API secret never leaves the server.
export const createUploadSignature = async (req, res, next) => {
  try {
    if (!cloudinaryReady) return notReady(res);
    const treatment = await loadOpenTreatment(req, res);
    if (!treatment) return;

    const folder = folderFor(treatment.patient, req.params.treatmentId);
    const params = {
      allowed_formats: 'jpg,jpeg,png,webp',
      asset_folder: folder,
      overwrite: 'false',
      public_id: `${folder}/${randomUUID()}`,
      timestamp: Math.round(Date.now() / 1000),
    };
    const { api_key: apiKey, api_secret: apiSecret, cloud_name: cloudName } = cloudinary.config();
    const signature = cloudinary.utils.api_sign_request(params, apiSecret);

    res.status(200).json({
      success: true,
      uploadUrl: `https://api.cloudinary.com/v1_1/${cloudName}/image/upload`,
      fields: { ...params, api_key: apiKey, signature },
    });
  } catch (error) {
    next(error);
  }
};

// POST /api/treatments/:treatmentId/photos   { patientId, publicId }
// The browser's word is not trusted: every saved value is read back from Cloudinary.
export const savePhoto = async (req, res, next) => {
  try {
    if (!cloudinaryReady) return notReady(res);
    const treatment = await loadOpenTreatment(req, res);
    if (!treatment) return;

    const publicId = String(req.body.publicId || '');
    const prefix = `${folderFor(treatment.patient, req.params.treatmentId)}/`;
    if (!publicId.startsWith(prefix) || !/^[0-9a-f-]{36}$/.test(publicId.slice(prefix.length))) {
      return fail(res, 400, 'This photo does not belong to this treatment');
    }

    // Saving the same upload twice (for example after a retry) returns the first record
    const existing = await TreatmentPhoto.findOne({ publicId }).lean();
    if (existing) return res.status(200).json({ success: true, message: 'Photo already saved', photo: existing });

    let asset;
    try {
      asset = await cloudinary.api.resource(publicId, { resource_type: 'image', type: 'upload' });
    } catch (error) {
      if (error?.error?.http_code === 404) return fail(res, 404, 'The photo was not found in Cloudinary');
      console.error('Cloudinary lookup failed:', error?.error?.message || error.message);
      return fail(res, 502, 'Could not check the photo with Cloudinary. Please try again.');
    }

    if (!ALLOWED_FORMATS.includes(asset.format) || asset.bytes > MAX_BYTES) {
      await cloudinary.uploader.destroy(publicId, { resource_type: 'image', invalidate: true });
      return fail(res, 400, 'Only JPG, PNG or WebP photos up to 10 MB are allowed');
    }

    const photo = await TreatmentPhoto.create({
      patient: treatment.patient,
      treatment: req.params.treatmentId,
      assetId: asset.asset_id,
      publicId: asset.public_id,
      secureUrl: asset.secure_url,
      format: asset.format,
      width: asset.width,
      height: asset.height,
      bytes: asset.bytes,
      uploadedBy: req.admin._id,
    });

    res.status(201).json({ success: true, message: 'Photo saved', photo });
  } catch (error) {
    next(error);
  }
};

// DELETE /api/photos/:id
// Cloudinary first, then MongoDB. If Cloudinary fails, the record stays so the admin can try again.
export const deletePhoto = async (req, res, next) => {
  try {
    if (!cloudinaryReady) return notReady(res);
    const { id } = req.params;
    if (!mongoose.isValidObjectId(id)) return fail(res, 400, 'Invalid photo id');

    const photo = await TreatmentPhoto.findById(id);
    if (!photo) return fail(res, 404, 'Photo not found');

    let result = '';
    try {
      ({ result } = await cloudinary.uploader.destroy(photo.publicId, { resource_type: 'image', invalidate: true }));
    } catch (error) {
      console.error('Cloudinary delete failed:', error?.error?.message || error.message);
    }
    // "not found" means it is already gone from Cloudinary
    if (result !== 'ok' && result !== 'not found') {
      return fail(res, 502, 'Could not delete the photo from Cloudinary. Please try again.');
    }

    await photo.deleteOne();
    res.status(200).json({ success: true, message: 'Photo deleted' });
  } catch (error) {
    next(error);
  }
};