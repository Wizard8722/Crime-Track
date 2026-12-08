import { isValidSignature, faceDistance, FACE_MATCH_THRESHOLD } from './faceMatch.js';
// Offline database layer (IndexedDB).
// In the Android APK this database lives inside the app's private storage on
// the device, so every search / create / delete works with no internet.

const DB_NAME = 'crime_track';
const DB_VERSION = 5;

const DEFAULT_USERNAME = import.meta.env.VITE_ADMIN_USERNAME || 'admin';
const DEFAULT_PASSWORD = import.meta.env.VITE_ADMIN_PASSWORD || 'Admin@123';
const LEGACY_DEFAULT_PASSWORD = 'admin123';

let dbPromise = null;

const toPromise = (request) => new Promise((resolve, reject) => {
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});

export const openDb = () => {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = (event) => {
      const db = request.result;
      if (!db.objectStoreNames.contains('crime_records')) {
        const records = db.createObjectStore('crime_records', { keyPath: 'id', autoIncrement: true });
        records.createIndex('by_nrc', ['nrc_reference_id', 'nrc_type', 'nrc_number']);
      }
      if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta', { keyPath: 'key' });
      if (!db.objectStoreNames.contains('accounts')) {
        const accounts = db.createObjectStore('accounts', { keyPath: 'id' });
        accounts.createIndex('by_username', 'username', { unique: true });
      }
      const accounts = request.transaction.objectStore('accounts');
      if (!accounts.indexNames.contains('by_army_number')) accounts.createIndex('by_army_number', 'army_number_key', { unique: true });
      if (event.oldVersion < 5) {
        const cursorRequest = accounts.openCursor();
        cursorRequest.onsuccess = () => {
          const cursor = cursorRequest.result;
          if (!cursor) return;
          const account = cursor.value;
          if (account.approval_status === 'pending') {
            delete account.approval_status;
            delete account.army_number;
            delete account.army_number_key;
            cursor.update(account);
          }
          cursor.continue();
        };
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error('IndexedDB is blocked by another tab.'));
  });
  return dbPromise;
};

const toHex = (buffer) => Array.from(new Uint8Array(buffer)).map((byte) => byte.toString(16).padStart(2, '0')).join('');

const digest = async (value) => {
  const bytes = new TextEncoder().encode(value);
  if (globalThis.crypto?.subtle) return `sha256:${toHex(await crypto.subtle.digest('SHA-256', bytes))}`;
  let hash = 5381;
  for (const byte of bytes) hash = ((hash << 5) + hash + byte) >>> 0;
  return `djb2:${hash}`;
};

const hashPassword = (password, salt) => digest(`${salt}:${password}`);

const randomSalt = () => {
  const bytes = new Uint8Array(16);
  if (globalThis.crypto?.getRandomValues) crypto.getRandomValues(bytes);
  else for (let index = 0; index < bytes.length; index += 1) bytes[index] = Math.floor(Math.random() * 256);
  return toHex(bytes);
};

const getMeta = (db, key) => toPromise(db.transaction('meta', 'readonly').objectStore('meta').get(key));

const ensureAdmin = async (db) => {
  const existingAdmin = await getMeta(db, 'admin');
  if (existingAdmin) {
    const usesLegacyPassword = existingAdmin.username === DEFAULT_USERNAME
      && (await hashPassword(LEGACY_DEFAULT_PASSWORD, existingAdmin.salt)) === existingAdmin.hash;
    if (!usesLegacyPassword) return;
  }
  const salt = randomSalt();
  const store = db.transaction('meta', 'readwrite').objectStore('meta');
  await toPromise(store.put({ key: 'admin', username: DEFAULT_USERNAME, salt, hash: await hashPassword(DEFAULT_PASSWORD, salt) }));
};

export const verifyAdmin = async (username, password) => {
  const db = await openDb();
  await ensureAdmin(db);
  const admin = await getMeta(db, 'admin');
  if (String(username ?? '') !== admin.username) return false;
  return (await hashPassword(String(password ?? ''), admin.salt)) === admin.hash;
};

const normalizeUsername = (username) => String(username ?? '').trim().replace(/\s+/g, ' ').toLowerCase();

export const createAccount = async (username, password) => {
  const cleanUsername = normalizeUsername(username);
  if (!/^(?=.{3,64}$)[\p{L}\p{N}._ -]+$/u.test(cleanUsername) || String(password ?? '').length < 6) return { error: 'Use a username of 3–64 letters, numbers, spaces, dots, underscores or hyphens and a password of at least 6 characters.' };
  const db = await openDb();
  const salt = randomSalt();
  const account = { id: `user:${cleanUsername}`, username: cleanUsername, role: 'user', admin_request_status: null, account_photo: '', salt, hash: await hashPassword(String(password), salt), created_at: new Date().toISOString() };
  try {
    await toPromise(db.transaction('accounts', 'readwrite').objectStore('accounts').add(account));
  } catch (error) {
    if (error?.name === 'ConstraintError') return { error: 'That username is already registered on this device.' };
    throw error;
  }
  return { account: { id: account.id, username: account.username, role: account.role } };
};

export const signInAccount = async (username, password) => {
  const db = await openDb();
  const account = await toPromise(db.transaction('accounts', 'readonly').objectStore('accounts').index('by_username').get(normalizeUsername(username)));
  if (!account || (await hashPassword(String(password ?? ''), account.salt)) !== account.hash) return null;
  return { id: account.id, username: account.username, role: account.role || 'user', admin_request_status: account.admin_request_status || null };
};

export const getAccount = async (accountId) => {
  const db = await openDb();
  const account = await toPromise(db.transaction('accounts', 'readonly').objectStore('accounts').get(accountId));
  return account ? { id: account.id, username: account.username, role: account.role || 'user', admin_request_status: account.admin_request_status || null, account_photo: account.account_photo || '', created_at: account.created_at } : null;
};

export const listAccounts = async () => {
  const db = await openDb();
  const accounts = await toPromise(db.transaction('accounts', 'readonly').objectStore('accounts').getAll());
  return accounts.map(({ id, username, role, army_number, admin_request_status, account_photo, created_at }) => ({ id, username, role: role || 'user', army_number: army_number || '', admin_request_status: admin_request_status || null, account_photo: account_photo || '', created_at }));
};

export const requestAdminAccess = async (accountId, armyNumber) => {
  const cleanArmyNumber = String(armyNumber ?? '').trim();
  if (!cleanArmyNumber || cleanArmyNumber.length > 64) return { error: 'Enter a valid Army number (up to 64 characters).' };
  const db = await openDb();
  const store = db.transaction('accounts', 'readwrite').objectStore('accounts');
  const account = await toPromise(store.get(accountId));
  if (!account || account.role === 'admin') return { error: 'Only a normal user account can request user-admin access.' };
  if (account.admin_request_status === 'pending') return { error: 'Your user-admin request is already pending.' };
  try {
    await toPromise(store.put({ ...account, army_number: cleanArmyNumber, army_number_key: cleanArmyNumber.toUpperCase(), admin_request_status: 'pending' }));
  } catch (error) {
    if (error?.name === 'ConstraintError') return { error: 'That Army number is already attached to another request.' };
    throw error;
  }
  return { ok: true };
};

export const updateAccountPhoto = async (accountId, accountPhoto) => {
  const db = await openDb();
  const store = db.transaction('accounts', 'readwrite').objectStore('accounts');
  const account = await toPromise(store.get(accountId));
  if (!account) return false;
  await toPromise(store.put({ ...account, account_photo: accountPhoto }));
  return true;
};

export const setAccountRole = async (accountId, role) => {
  if (!['user', 'admin'].includes(role)) return false;
  const db = await openDb();
  const store = db.transaction('accounts', 'readwrite').objectStore('accounts');
  const account = await toPromise(store.get(accountId));
  if (!account) return false;
  if (role === 'admin' && account.admin_request_status !== 'pending') return false;
  await toPromise(store.put({ ...account, role, admin_request_status: role === 'admin' ? 'approved' : account.admin_request_status }));
  return true;
};

export const rejectAdminRequest = async (accountId) => {
  const db = await openDb();
  const store = db.transaction('accounts', 'readwrite').objectStore('accounts');
  const account = await toPromise(store.get(accountId));
  if (!account || account.admin_request_status !== 'pending') return false;
  await toPromise(store.put({ ...account, admin_request_status: 'rejected' }));
  return true;
};

export const deleteAccount = async (accountId) => {
  const db = await openDb();
  await toPromise(db.transaction('accounts', 'readwrite').objectStore('accounts').delete(accountId));
  return true;
};

export const changeAccountPassword = async (accountId, currentPassword, newPassword) => {
  if (String(newPassword ?? '').length < 6) return { error: 'Password must be at least 6 characters.' };
  const db = await openDb();
  const store = db.transaction('accounts', 'readwrite').objectStore('accounts');
  const account = await toPromise(store.get(accountId));
  if (!account || (await hashPassword(String(currentPassword ?? ''), account.salt)) !== account.hash) return { error: 'Current password is incorrect.' };
  const salt = randomSalt();
  await toPromise(store.put({ ...account, salt, hash: await hashPassword(String(newPassword), salt) }));
  return { ok: true };
};

export const changeAdminPassword = async (username, currentPassword, newPassword) => {
  if (String(newPassword ?? '').length < 6) return { error: 'Password must be at least 6 characters.' };
  const db = await openDb();
  await ensureAdmin(db);
  const meta = db.transaction('meta', 'readwrite').objectStore('meta');
  const admin = await getMeta(db, 'admin');
  if (admin.username !== username || (await hashPassword(String(currentPassword ?? ''), admin.salt)) !== admin.hash) return { error: 'Current password is incorrect.' };
  const salt = randomSalt();
  await toPromise(meta.put({ ...admin, salt, hash: await hashPassword(String(newPassword), salt) }));
  return { ok: true };
};

export const searchRecords = async ({ number, stateCode, townshipCodes, type }) => {
  const db = await openDb();
  const store = db.transaction('crime_records', 'readonly').objectStore('crime_records');
  const rows = await toPromise(store.getAll());
  return rows
    .filter((row) => String(row.nrc_number) === String(number)
      && (stateCode === undefined || Number(row.nrc_state_code) === stateCode)
      && (type === undefined || String(row.nrc_type).toUpperCase() === type)
      && (townshipCodes === undefined || townshipCodes.includes(String(row.nrc_township_code))))
    .sort((a, b) => String(b.crime_date).localeCompare(String(a.crime_date)));
};

export const searchRecordsByFace = async ({ signature, name = '' }) => {
  if (!isValidSignature(signature)) return [];
  const db = await openDb();
  const rows = await toPromise(db.transaction('crime_records', 'readonly').objectStore('crime_records').getAll());
  const queryName = name.trim().toLowerCase();
  return rows
    .filter((row) => row.face_signature && (!queryName || String(row.name || '').toLowerCase().includes(queryName)))
    .map((row) => ({ row, distance: faceDistance(signature, row.face_signature) }))
    .filter((item) => item.distance <= FACE_MATCH_THRESHOLD)
    .sort((a, b) => a.distance - b.distance || String(b.row.crime_date).localeCompare(String(a.row.crime_date)))
    .map((item) => ({ ...item.row, face_signature: undefined, match_distance: Number(item.distance.toFixed(3)) }));
};

export const allRecords = async (accountId = null) => {
  const db = await openDb();
  const store = db.transaction('crime_records', 'readonly').objectStore('crime_records');
  const rows = await toPromise(store.getAll());
  const ownedRows = accountId ? rows.filter((row) => row.owner_id === accountId) : rows;
  return ownedRows.sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
};

export const insertRecord = async (record, ownerId = null) => {
  const db = await openDb();
  const store = db.transaction('crime_records', 'readwrite').objectStore('crime_records');
  const id = await toPromise(store.add({ ...record, owner_id: ownerId, approval_status: record.owner_id === 'local-admin' || ownerId === null ? 'approved' : (record.approval_status || 'pending') }));
  return { ...record, id };
};

export const removeRecord = async (id, ownerId = null) => {
  const db = await openDb();
  const store = db.transaction('crime_records', 'readwrite').objectStore('crime_records');
  const row = await toPromise(store.get(Number(id)));
  if (!row || (ownerId && row.owner_id !== ownerId)) return false;
  await toPromise(store.delete(Number(id)));
  return true;
};

export const updateRecord = async (id, record, ownerId) => {
  const db = await openDb();
  const store = db.transaction('crime_records', 'readwrite').objectStore('crime_records');
  const row = await toPromise(store.get(Number(id)));
  if (!row || row.owner_id !== ownerId) return false;
  await toPromise(store.put({ ...row, ...record, owner_id: ownerId, updated_at: new Date().toISOString(), approval_status: 'pending' }));
  return true;
};

export const setRecordApproval = async (id, status) => {
  if (!['approved', 'rejected', 'pending'].includes(status)) return false;
  const db = await openDb();
  const store = db.transaction('crime_records', 'readwrite').objectStore('crime_records');
  const row = await toPromise(store.get(Number(id)));
  if (!row) return false;
  await toPromise(store.put({ ...row, approval_status: status, updated_at: new Date().toISOString() }));
  return true;
};
