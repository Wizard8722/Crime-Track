import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { Pool } from 'pg';

const app = express();
const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const allowedOrigins = process.env.FRONTEND_ORIGIN?.split(',') || [];
app.use(cors({ origin: (origin, callback) => !origin || allowedOrigins.includes(origin) || ['http://localhost:5173', 'http://127.0.0.1:5173'].includes(origin) ? callback(null, true) : callback(new Error('Origin not allowed')) }));
app.use(express.json({ limit: '40mb' }));
const asyncRoute = (handler) => (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
const authenticate = (req, res, next) => {
  try { req.admin = jwt.verify((req.headers.authorization || '').replace('Bearer ', ''), process.env.JWT_SECRET); next(); }
  catch { res.status(401).json({ message: 'အုပ်ချုပ်သူ အကောင့်ဖြင့် ဝင်ရောက်ရန်လိုအပ်ပါသည်။' }); }
};
const requireAdmin = (req, res, next) => req.admin?.role === 'admin' ? next() : res.status(403).json({ message: 'Administrator permission required.' });
const requireAutoAdmin = (req, res, next) => req.admin?.id === 'admin' ? next() : res.status(403).json({ message: 'Only the auto administrator can manage account requests.' });
const FACE_MATCH_THRESHOLD = 0.5; // keep in sync with frontend/src/faceMatch.js
const parseSignature = (signature) => {
  if (typeof signature !== 'string') return null;
  try {
    const values = JSON.parse(signature.startsWith('v2:') ? signature.slice(3) : signature);
    return Array.isArray(values) && values.length === 128 && values.every(Number.isFinite) ? values : null;
  } catch { return null; }
};
const faceDistance = (a, b) => { if (!a || !b) return Infinity; let sum = 0; for (let i = 0; i < 128; i += 1) sum += (a[i] - b[i]) ** 2; return Math.sqrt(sum); };
const nrcParams = (body, reference) => [body.name?.trim(), reference.state_code, reference.township_code_mm, reference.id, body.nrcType, body.nrcNumber?.trim(), body.dateOfBirth || null, body.gender?.trim() || null, body.crimeDate, body.crimeSection?.trim(), body.crimeDetail?.trim(), '', body.crimePdfName?.trim() || null, body.crimePdfData || null, body.crimePhotoName?.trim() || null, body.crimePhotoData || null, body.faceSignature || null, body.fatherName?.trim() || null, body.address?.trim() || null];

app.get('/api/health', (req, res) => res.json({ ok: true }));
app.get('/api/nrc-reference', asyncRoute(async (req, res) => { const { rows } = await pool.query('SELECT * FROM nrc_reference ORDER BY state_code, township_mm'); res.json(rows); }));
app.post('/api/admin/login', asyncRoute(async (req, res) => {
  const { username, password } = req.body;
  const { rows } = await pool.query('SELECT * FROM users WHERE username=$1', [String(username || '').trim().toLowerCase()]);
  const user = rows[0];
  if (user && await bcrypt.compare(password || '', user.password_hash)) {
    if (user.role !== 'admin') return res.status(403).json({ message: 'Administrator permission required.' });
    return res.json({ token: jwt.sign({ id: String(user.id), username: user.username, role: 'admin' }, process.env.JWT_SECRET, { expiresIn: '8h' }) });
  }
  if (username === process.env.ADMIN_USERNAME && password === process.env.ADMIN_PASSWORD) {
    return res.json({ token: jwt.sign({ id: 'admin', username, role: 'admin' }, process.env.JWT_SECRET, { expiresIn: '8h' }) });
  }
  return res.status(401).json({ message: 'အသုံးပြုသူအမည် သို့မဟုတ် စကားဝှက် မမှန်ပါ။' });
}));
app.post('/api/auth/register', asyncRoute(async (req, res) => {
  const username = String(req.body?.username || '').trim().toLowerCase();
  const password = String(req.body?.password || '');
  if (!/^(?=.{3,64}$)[\p{L}\p{N}._ -]+$/u.test(username) || password.length < 6) return res.status(400).json({ message: 'Username is invalid or password is fewer than 6 characters.' });
  const hash = await bcrypt.hash(password, 10);
  try {
    const { rows } = await pool.query("INSERT INTO users (username,password_hash,role) VALUES ($1,$2,'user') RETURNING id,username,role,created_at", [username, hash]);
    const user = rows[0];
    res.status(201).json({ token: jwt.sign({ id: String(user.id), username: user.username, role: user.role }, process.env.JWT_SECRET, { expiresIn: '8h' }), account: user });
  } catch (error) { if (error.code === '23505') return res.status(400).json({ message: 'That username is already registered.' }); throw error; }
}));
app.post('/api/auth/login', asyncRoute(async (req, res) => {
  const username = String(req.body?.username || '').trim().toLowerCase();
  const { rows } = await pool.query('SELECT id,username,password_hash,role FROM users WHERE username=$1', [username]);
  const user = rows[0];
  if (!user || !(await bcrypt.compare(String(req.body?.password || ''), user.password_hash))) return res.status(401).json({ message: 'Username or password is incorrect.' });
  res.json({ token: jwt.sign({ id: String(user.id), username: user.username, role: user.role }, process.env.JWT_SECRET, { expiresIn: '8h' }), account: { id: user.id, username: user.username, role: user.role } });
}));
app.get('/api/account/profile', authenticate, asyncRoute(async (req, res) => {
  if (req.admin.id === 'admin') return res.json({ id: req.admin.id, username: req.admin.username, role: req.admin.role, is_auto_admin: true, account_photo: '' });
  const { rows } = await pool.query('SELECT id,username,role,admin_request_status,account_photo FROM users WHERE id=$1', [req.admin.id]);
  res.json(rows[0] || null);
}));
app.post('/api/account/admin-request', authenticate, asyncRoute(async (req, res) => {
  if (req.admin.id === 'admin') return res.status(403).json({ message: 'The auto administrator already has administrator access.' });
  const armyNumber = String(req.body?.armyNumber || '').trim();
  if (!armyNumber || armyNumber.length > 64) return res.status(400).json({ message: 'Enter a valid Army number (up to 64 characters).' });
  const { rows: accounts } = await pool.query('SELECT role,admin_request_status FROM users WHERE id=$1', [req.admin.id]);
  const account = accounts[0];
  if (!account) return res.status(404).json({ message: 'Account not found.' });
  if (account.role === 'admin') return res.status(403).json({ message: 'This account already has user-admin access.' });
  if (account.admin_request_status === 'pending') return res.status(409).json({ message: 'Your user-admin request is already pending.' });
  try {
    await pool.query("UPDATE users SET army_number=$1,admin_request_status='pending' WHERE id=$2", [armyNumber, req.admin.id]);
    res.status(201).json({ ok: true });
  } catch (error) { if (error.code === '23505') return res.status(400).json({ message: 'That Army number is already attached to another request.' }); throw error; }
}));
app.patch('/api/account/profile/photo', authenticate, asyncRoute(async (req, res) => {
  if (req.admin.id === 'admin') return res.json({ ok: true });
  await pool.query('UPDATE users SET account_photo=$1 WHERE id=$2', [String(req.body?.accountPhoto || '').slice(0, 40000000), req.admin.id]);
  res.json({ ok: true });
}));
app.patch('/api/account/password', authenticate, asyncRoute(async (req, res) => {
  const newPassword = String(req.body?.newPassword || '');
  if (newPassword.length < 6) return res.status(400).json({ message: 'Password must be at least 6 characters.' });
  if (req.admin.id === 'admin') return res.status(400).json({ message: 'Change the environment administrator password in configuration.' });
  const { rows } = await pool.query('SELECT password_hash FROM users WHERE id=$1', [req.admin.id]);
  if (!rows[0] || !(await bcrypt.compare(String(req.body?.currentPassword || ''), rows[0].password_hash))) return res.status(400).json({ message: 'Current password is incorrect.' });
  await pool.query('UPDATE users SET password_hash=$1 WHERE id=$2', [await bcrypt.hash(newPassword, 10), req.admin.id]);
  res.json({ ok: true });
}));
app.get('/api/admin/accounts', authenticate, requireAutoAdmin, asyncRoute(async (req, res) => {
  const { rows } = await pool.query("SELECT id,username,role,army_number,admin_request_status,account_photo,created_at FROM users ORDER BY CASE WHEN admin_request_status='pending' THEN 0 ELSE 1 END, created_at DESC");
  res.json(rows);
}));
app.patch('/api/admin/accounts/:id/promote', authenticate, requireAutoAdmin, asyncRoute(async (req, res) => {
  const { rowCount } = await pool.query("UPDATE users SET role='admin',admin_request_status='approved' WHERE id=$1 AND admin_request_status='pending'", [req.params.id]);
  if (!rowCount) return res.status(404).json({ message: 'No pending user-admin request found.' });
  res.json({ ok: true });
}));
app.patch('/api/admin/accounts/:id/demote', authenticate, requireAutoAdmin, asyncRoute(async (req, res) => {
  const { rowCount } = await pool.query("UPDATE users SET role='user' WHERE id=$1", [req.params.id]);
  if (!rowCount) return res.status(404).json({ message: 'Account not found.' });
  res.json({ ok: true });
}));
app.patch('/api/admin/accounts/:id/reject', authenticate, requireAutoAdmin, asyncRoute(async (req, res) => {
  const { rowCount } = await pool.query("UPDATE users SET admin_request_status='rejected' WHERE id=$1 AND admin_request_status='pending'", [req.params.id]);
  if (!rowCount) return res.status(404).json({ message: 'No pending user-admin request found.' });
  res.json({ ok: true });
}));
app.delete('/api/admin/accounts/:id/delete', authenticate, requireAutoAdmin, asyncRoute(async (req, res) => {
  await pool.query('DELETE FROM users WHERE id=$1', [req.params.id]);
  res.status(204).end();
}));
app.get('/api/crimes/search', asyncRoute(async (req, res) => {
  const { number, stateCode, townshipCode, type } = req.query;
  const state = String(stateCode ?? '').trim();
  const township = String(townshipCode ?? '').trim();
  const nrcType = String(type ?? '').trim();
  if (!/^\d{6}$/.test(String(number))
    || (state && !/^\d{1,2}$/.test(state))
    || (township && /[\/()]/.test(township))
    || (nrcType && !/^[NEP]$/i.test(nrcType))) {
    return res.status(400).json({ message: 'NRC နံပါတ် ပုံစံမမှန်ပါ။' });
  }
  const { rows } = await pool.query('SELECT id, name, nrc_state_code, nrc_township_code, nrc_reference_id, nrc_type, nrc_number, date_of_birth, gender, crime_date, crime_section, crime_detail, crime_detail_text, crime_pdf_name, crime_pdf_data, crime_photo_name, crime_photo_data, father_name, address, created_at FROM crime_records WHERE nrc_number=$1 AND ($2::INTEGER IS NULL OR nrc_state_code=$2) AND ($3::TEXT IS NULL OR UPPER(nrc_township_code)=UPPER($3) OR EXISTS (SELECT 1 FROM nrc_reference WHERE nrc_reference.id=crime_records.nrc_reference_id AND UPPER(nrc_reference.township_code_en)=UPPER($3))) AND ($4::TEXT IS NULL OR UPPER(nrc_type)=UPPER($4)) ORDER BY crime_date DESC', [number, state ? Number(state) : null, township || null, nrcType || null]);
  res.json(rows);
}));
app.post('/api/crimes/face-search', asyncRoute(async (req, res) => {
  const signature = String(req.body?.signature || '');
  const name = String(req.body?.name || '').trim().toLowerCase();
  const query = parseSignature(signature);
  if (!query) return res.status(400).json({ message: 'Unable to read the face photo.' });
  const { rows } = await pool.query('SELECT id, name, nrc_state_code, nrc_township_code, nrc_type, nrc_number, date_of_birth, gender, crime_date, crime_section, crime_detail, crime_detail_text, crime_pdf_name, crime_pdf_data, crime_photo_name, crime_photo_data, face_signature, father_name, address, created_at FROM crime_records WHERE face_signature LIKE \'v2:%\' AND ($1 = \'\' OR LOWER(name) LIKE $2)', [name, `%${name}%`]);
  const matches = rows
    .map((row) => ({ row, distance: faceDistance(query, parseSignature(row.face_signature)) }))
    .filter((item) => item.distance <= FACE_MATCH_THRESHOLD)
    .sort((x, y) => x.distance - y.distance)
    .map(({ row, distance }) => { const { face_signature, ...rest } = row; return { ...rest, match_distance: Number(distance.toFixed(3)) }; });
  res.json(matches);
}));
app.get('/api/admin/crimes', authenticate, requireAdmin, asyncRoute(async (req, res) => {
  const { rows } = await pool.query('SELECT * FROM crime_records ORDER BY created_at DESC');
  res.json(rows);
}));
app.post('/api/admin/crimes', authenticate, requireAdmin, asyncRoute(async (req, res) => {
  const { rows: references } = await pool.query('SELECT id, state_code, township_code_mm FROM nrc_reference WHERE id=$1', [req.body.nrcReferenceId]);
  const reference = references[0];
  const values = nrcParams(req.body, reference || {});
  if (!values[0] || !reference || !['N','E','P'].includes(values[4]) || !/^\d{6}$/.test(values[5]) || !values[8] || !values[9] || !values[10]) return res.status(400).json({ message: 'လိုအပ်သော အချက်အလက်များကို ဖြည့်ပါ။' });
  const status = req.admin.id === 'admin' ? 'approved' : 'pending';
  const ownerId = req.admin.id === 'admin' ? null : req.admin.id;
  const { rows } = await pool.query('INSERT INTO crime_records (name,nrc_state_code,nrc_township_code,nrc_reference_id,nrc_type,nrc_number,date_of_birth,gender,crime_date,crime_section,crime_detail,crime_detail_text,crime_pdf_name,crime_pdf_data,crime_photo_name,crime_photo_data,face_signature,father_name,address,owner_id,approval_status) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21) RETURNING *', [...values, ownerId, status]); res.status(201).json(rows[0]);
}));
app.patch('/api/admin/crimes/:id/approval', authenticate, requireAdmin, asyncRoute(async (req, res) => {
  if (req.admin.id !== 'admin') return res.status(403).json({ message: 'Only the auto administrator can approve records.' });
  const status = String(req.body?.status || 'approved');
  if (!['approved','rejected','pending'].includes(status)) return res.status(400).json({ message: 'Invalid approval status.' });
  const { rowCount } = await pool.query('UPDATE crime_records SET approval_status=$1,updated_at=NOW() WHERE id=$2', [status, req.params.id]);
  if (!rowCount) return res.status(404).json({ message: 'Record not found.' });
  res.json({ ok: true });
}));
app.patch('/api/admin/crimes/:id', authenticate, requireAdmin, asyncRoute(async (req, res) => {
  const { rows } = await pool.query('SELECT owner_id FROM crime_records WHERE id=$1', [req.params.id]);
  if (!rows[0] || (req.admin.id !== 'admin' && String(rows[0].owner_id) !== String(req.admin.id))) return res.status(403).json({ message: 'You can only repair your own records.' });
  const { rows: references } = await pool.query('SELECT id,state_code,township_code_mm FROM nrc_reference WHERE id=$1', [req.body.nrcReferenceId]);
  const reference = references[0];
  if (!reference) return res.status(400).json({ message: 'Required information is missing.' });
  const { rows: updated } = await pool.query('UPDATE crime_records SET name=$1,nrc_state_code=$2,nrc_township_code=$3,nrc_reference_id=$4,nrc_type=$5,nrc_number=$6,date_of_birth=$7,gender=$8,crime_date=$9,crime_section=$10,crime_detail=$11,crime_detail_text=$12,crime_pdf_name=$13,crime_pdf_data=$14,crime_photo_name=$15,crime_photo_data=$16,face_signature=$17,father_name=$18,address=$19,approval_status=$20,updated_at=NOW() WHERE id=$21 RETURNING *', [
    req.body.name?.trim(), reference.state_code, reference.township_code_mm, reference.id, req.body.nrcType, req.body.nrcNumber,
    req.body.dateOfBirth || null, req.body.gender || null, req.body.crimeDate, req.body.crimeSection?.trim(), req.body.crimeDetail?.trim(),
    '', req.body.crimePdfName || null, req.body.crimePdfData || null, req.body.crimePhotoName || null,
    req.body.crimePhotoData || null, req.body.faceSignature || null, req.body.fatherName?.trim() || null, req.body.address?.trim() || null,
    req.admin.id === 'admin' ? 'approved' : 'pending', req.params.id
  ]);
  res.json(updated[0]);
}));
app.delete('/api/admin/crimes/:id', authenticate, requireAdmin, asyncRoute(async (req, res) => {
  const { rows } = await pool.query('SELECT owner_id FROM crime_records WHERE id=$1', [req.params.id]);
  if (!rows[0]) return res.status(404).json({ message: 'Record not found.' });
  if (req.admin.id !== 'admin' && String(rows[0].owner_id) !== String(req.admin.id)) {
    return res.status(403).json({ message: 'You can only delete your own records.' });
  }
  await pool.query('DELETE FROM crime_records WHERE id=$1', [req.params.id]);
  res.status(204).end();
}));
app.use((error, req, res, next) => { console.error(error); res.status(500).json({ message: 'ဆာဗာအတွင်း အမှားတစ်ခု ဖြစ်ပွားပါသည်။' }); });
app.listen(process.env.PORT || 4000, () => console.log(`Crime Track API listening on ${process.env.PORT || 4000}`));
