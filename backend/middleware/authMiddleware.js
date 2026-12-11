import jwt from 'jsonwebtoken';
import Admin from '../models/Admin.js';

// Reads the token from the `aToken` header (same header the frontend context sends)
// or from a standard "Authorization: Bearer <token>" header.
const protect = async (req, res, next) => {
  try {
    let token = req.headers.atoken;
    const authHeader = req.headers.authorization;
    if (!token && authHeader?.startsWith('Bearer ')) token = authHeader.split(' ')[1];

    if (!token) {
      return res.status(401).json({ success: false, message: 'Not authorized. Please log in.' });
    }

    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    const admin = await Admin.findById(decoded.id).select('-passwordHash');
    if (!admin) {
      return res.status(401).json({ success: false, message: 'Admin account no longer exists.' });
    }

    req.admin = admin;
    next();
  } catch {
    return res.status(401).json({ success: false, message: 'Session expired or invalid. Please log in again.' });
  }
};

export default protect;
