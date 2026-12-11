import 'dotenv/config';
import mongoose from 'mongoose';
import Patient from '../models/Patient.js';

await mongoose.connect(process.env.MONGO_URI || process.env.MONGODB_URI);
try {
  const indexes = await Patient.collection.indexes();
  console.log('Current indexes:');
  indexes.forEach((i) => console.log(` - ${i.name} | unique: ${Boolean(i.unique)}`));

  const bad = indexes.find((i) => i.name === 'registrationNumber_1' && i.unique);
  if (bad) {
    await Patient.collection.dropIndex('registrationNumber_1');
    await Patient.createIndexes(); // recreates it as a normal (non-unique) index
    console.log('Removed the old unique rule on registrationNumber. It is now a normal index.');
  } else {
    console.log('Nothing to fix: registrationNumber is not unique.');
  }
} catch (err) {
  console.error('Error:', err.message);
} finally {
  await mongoose.disconnect();
}