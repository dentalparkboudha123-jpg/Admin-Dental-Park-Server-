import mongoose from 'mongoose';

export const PATIENT_CATEGORIES = ['Regular', 'Ortho', 'Surgery', 'Prostho'];

export const PATIENT_GENDERS = ['Male', 'Female'];

const patientSchema = new mongoose.Schema(
  {
    registrationDate: { type: Date, required: true, default: Date.now },
    patientName: { type: String, trim: true, maxlength: 120, default: '' },
    address: { type: String, trim: true, maxlength: 300, default: '' },
    contactNumber: { type: String, trim: true, maxlength: 20, default: '' },
    registrationNumber: { type: String, trim: true, uppercase: true, maxlength: 40, default: '' },
    patientCategory: { type: String, enum: [...PATIENT_CATEGORIES, ''], default: '' },
    age: { type: Number, min: 0, max: 150, default: null }, // optional
    gender: { type: String, enum: [...PATIENT_GENDERS, ''], default: '' }, // optional
  },
  { timestamps: true } // adds createdAt and updatedAt
);

patientSchema.index({ registrationDate: -1, createdAt: -1 });
patientSchema.index({ patientCategory: 1 });
patientSchema.index({ patientName: 1 });
patientSchema.index({ contactNumber: 1 });
patientSchema.index({ registrationNumber: 1 }); // regular (non-unique) index for fast search

export default mongoose.model('Patient', patientSchema);