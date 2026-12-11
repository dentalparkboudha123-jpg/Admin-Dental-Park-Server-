import mongoose from 'mongoose';

// Only information ABOUT a photo is stored here. The image file itself lives in Cloudinary.
const treatmentPhotoSchema = new mongoose.Schema(
  {
    patient: { type: mongoose.Schema.Types.ObjectId, ref: 'Patient', required: true },
    treatment: { type: mongoose.Schema.Types.ObjectId, ref: 'Treatment', required: true },
    assetId: { type: String, required: true },
    publicId: { type: String, required: true, unique: true },
    secureUrl: { type: String, required: true },
    format: { type: String, required: true },
    width: { type: Number, required: true },
    height: { type: Number, required: true },
    bytes: { type: Number, required: true },
    uploadedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'Admin', required: true },
  },
  { timestamps: true } // createdAt is the upload date
);

treatmentPhotoSchema.index({ patient: 1, treatment: 1, createdAt: 1 });

export default mongoose.model('TreatmentPhoto', treatmentPhotoSchema);