import 'dotenv/config';
import fs from 'fs';
import mongoose from 'mongoose';
import xlsx from 'xlsx';
import Patient, { PATIENT_CATEGORIES } from '../models/Patient.js';
import Treatment from '../models/Treatment.js';
import PatientPayment from '../models/PatientPayment.js';

// ============ EDIT THIS: the column names in the first row of your Excel file ============
// They must match your Excel headers exactly (capital letters and spaces).
// If your file has no date column, set registrationDate to '' (two quotes) and use --date=YYYY-MM-DD.
const COLUMNS = {
  registrationNumber: 'Registration Number',
  patientName: 'Patient Name',
  address: 'Address',
  contactNumber: 'Phone Number',
  patientCategory: 'Work Done',
  registrationDate: 'Date',
};

// ============ EDIT THIS: are the dates in your Excel Nepali (B.S.) or English (A.D.)? ============
// Write 'BS' or 'AD'. Dates in the Excel must look like 2077-07-03 (year-month-day).
const DATE_TYPE = 'BS';
// ===========================================================================================

const args = process.argv.slice(2);
const file = args.find((a) => !a.startsWith('--'));
const reset = args.includes('--reset'); // without --reset the script only checks the file and writes nothing
const dateArg = (args.find((a) => a.startsWith('--date=')) || '').split('=')[1];

if (!file) {
  console.error('Provide the Excel file path, for example: node scripts/importPatients.js "Dental park paitents.xlsx"');
  process.exit(1);
}

const clean = (v) => String(v ?? '').trim();
const get = (row, column) => (column ? clean(row[column]) : '');

// ---------- Read the Excel file ----------
const workbook = xlsx.readFile(file);
const sheetName = workbook.SheetNames.includes('Patient Records') ? 'Patient Records' : workbook.SheetNames[0];
const rawRows = xlsx.utils.sheet_to_json(workbook.Sheets[sheetName], { defval: '', raw: false });

// Remove accidental spaces around the column names
const rows = rawRows.map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k.trim(), v])));

console.log(`File: ${file} | Sheet: "${sheetName}" | Rows: ${rows.length}`);
if (rows.length === 0) {
  console.error('The sheet has no rows. Nothing was changed.');
  process.exit(1);
}

// ---------- Check that the column names exist ----------
const headers = Object.keys(rows[0]);
const needed = Object.values(COLUMNS).filter((c) => c);
const missing = needed.filter((c) => !headers.includes(c));
if (missing.length || !COLUMNS.registrationNumber || !COLUMNS.patientName || !COLUMNS.patientCategory) {
  console.error('Column(s) not found in your Excel file:', missing.join(', ') || '(a required column name is empty)');
  console.error('Columns that ARE in your file:', headers.join(' | '));
  console.error('Fix the COLUMNS block at the top of this script. Nothing was changed.');
  process.exit(1);
}

// ---------- Date reading ----------
let NepaliDate = null;
if (DATE_TYPE === 'BS' && COLUMNS.registrationDate) {
  const mod = await import('nepali-date-converter');
  NepaliDate = mod.default?.default ?? mod.default;
}

const parseDate = (text) => {
  const t = text.replace(/\//g, '-');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(t)) return null;
  if (DATE_TYPE === 'BS') {
    try {
      const n = new NepaliDate(t);
      if (n.format('YYYY-MM-DD') !== t) return null; // not a real Nepali date
      const j = n.toJsDate();
      return new Date(Date.UTC(j.getFullYear(), j.getMonth(), j.getDate()));
    } catch {
      return null;
    }
  }
  const d = new Date(`${t}T00:00:00.000Z`);
  return Number.isNaN(d.getTime()) ? null : d;
};

const fallbackDate = dateArg
  ? new Date(`${dateArg}T00:00:00.000Z`)
  : (() => {
      const n = new Date();
      return new Date(Date.UTC(n.getFullYear(), n.getMonth(), n.getDate()));
    })();

// ---------- Build and check every patient ----------
const docs = [];
const errors = [];

rows.forEach((r, i) => {
  const rowNo = i + 2; // row 1 of the Excel is the header
  if (Object.values(r).every((v) => clean(v) === '')) return; // skip fully empty rows

  const doc = {
    registrationNumber: get(r, COLUMNS.registrationNumber),
    patientName: get(r, COLUMNS.patientName),
    address: get(r, COLUMNS.address),
    contactNumber: get(r, COLUMNS.contactNumber),
    patientCategory: get(r, COLUMNS.patientCategory),
  };

  if (COLUMNS.registrationDate) {
    const parsed = parseDate(get(r, COLUMNS.registrationDate));
    if (!parsed) {
      errors.push(`Row ${rowNo}: date "${get(r, COLUMNS.registrationDate)}" is not a valid ${DATE_TYPE} date written as YYYY-MM-DD`);
      return;
    }
    doc.registrationDate = parsed;
  } else {
    doc.registrationDate = fallbackDate;
  }

  // Use the same rules as the database model (category must be one of the 4 or blank, phone max 20 characters, etc.)
  const problem = new Patient(doc).validateSync();
  if (problem) {
    errors.push(`Row ${rowNo} (Reg ${doc.registrationNumber || 'blank'}): ${Object.values(problem.errors).map((e) => e.message).join('; ')}`);
    return;
  }
  docs.push(doc);
});

// ---------- Report ----------
const byCat = docs.reduce((a, d) => ((a[d.patientCategory] = (a[d.patientCategory] || 0) + 1), a), {});
console.log(`Patients ready to import: ${docs.length}`);
console.log('Categories (from Excel):', byCat, `| allowed: ${PATIENT_CATEGORIES.join(', ')}`);

if (errors.length) {
  console.error(`\n${errors.length} problem row(s) found. NOTHING was changed. Fix these rows in Excel and run again:`);
  errors.slice(0, 50).forEach((e) => console.error(' -', e));
  if (errors.length > 50) console.error(` ...and ${errors.length - 50} more`);
  process.exit(1);
}

if (!reset) {
  console.log('\nCheck finished with no problems. Nothing was written. To delete everything and import, add --reset');
  process.exit(0);
}

// ---------- Delete everything and import ----------
await mongoose.connect(process.env.MONGO_URI || process.env.MONGODB_URI);

// Safety: deleting all patients would leave treatments and payments pointing at patients that no longer exist.
const financeCount = (await Treatment.countDocuments()) + (await PatientPayment.countDocuments());
if (financeCount > 0) {
  console.error(
    `\nSTOPPED: the database already has ${financeCount} treatment/payment record(s). ` +
      'Deleting all patients would break them. Nothing was changed.'
  );
  await mongoose.disconnect();
  process.exit(1);
}

try {
  const existing = await Patient.find().lean();
  const backupFile = `patients-backup-${Date.now()}.json`;
  fs.writeFileSync(backupFile, JSON.stringify(existing, null, 2));
  console.log(`Backup saved: ${backupFile} (${existing.length} patients)`);

  const del = await Patient.deleteMany({});
  console.log(`Deleted ${del.deletedCount} patients`);

  const inserted = await Patient.insertMany(docs);
  console.log(`Inserted ${inserted.length} patients from Excel`);
} catch (err) {
  console.error('Import error:', err.message);
  console.error('If patients are missing, your old data is in the patients-backup file in this folder.');
} finally {
  console.log('Total patients in DB:', await Patient.countDocuments());
  await mongoose.disconnect();
}