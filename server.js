// متابعة التغذية — تطبيق متابعة عملاء التغذية للصيدلي محمد ماهر
// Node.js + Express + SQLite (node:sqlite) + bcryptjs
// حساب واحد لمحمد فقط. كل الباسوردات مشفرة على الخادم.
// لا توجد أي باسورد في كود الواجهة إطلاقًا.
const express = require('express');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const PORT = process.env.PORT || 3000;
const IS_VERCEL = !!process.env.VERCEL;
const DATA_DIR = process.env.DATA_DIR || (IS_VERCEL ? path.join('/tmp', 'nutrition-data') : path.join(__dirname, 'data'));
const DB_PATH = process.env.DB_PATH || path.join(DATA_DIR, 'nutrition.db');
fs.mkdirSync(DATA_DIR, { recursive: true });

// Vercel Blob persistence (serverless only): the Blob store is connected to
// the Vercel project, which sets BLOB_READ_WRITE_TOKEN automatically.
const BLOB_PATHNAME = 'nutrition-db/nutrition.db.enc';
const BLOB_TOKEN = process.env.BLOB_READ_WRITE_TOKEN || '';
const blobEnabled = IS_VERCEL && !!BLOB_TOKEN;

let db = null;

// ---------- Schema ----------
const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL,
  name TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS clients (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  phone TEXT NOT NULL DEFAULT '',
  age INTEGER,
  sex TEXT NOT NULL DEFAULT 'male',
  height_cm REAL,
  weight_kg REAL,
  target_weight_kg REAL,
  waist_cm REAL,
  conditions TEXT NOT NULL DEFAULT '[]',
  medications TEXT NOT NULL DEFAULT '',
  allergies TEXT NOT NULL DEFAULT '',
  goal TEXT NOT NULL DEFAULT 'lose',
  activity TEXT NOT NULL DEFAULT 'low',
  diet_id TEXT NOT NULL DEFAULT '',
  calories REAL,
  notes TEXT NOT NULL DEFAULT '',
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS checkins (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  client_id INTEGER NOT NULL,
  date TEXT NOT NULL,
  weight_kg REAL NOT NULL,
  waist_cm REAL,
  adherence REAL NOT NULL DEFAULT 0,
  sleep_hours REAL,
  notes TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS plans (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  client_id INTEGER NOT NULL,
  version INTEGER NOT NULL,
  diet_id TEXT NOT NULL DEFAULT '',
  calories REAL,
  note TEXT NOT NULL DEFAULT '',
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT,
  action TEXT NOT NULL,
  details TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
`;

function reopenDb() {
  if (db) { try { db.close(); } catch (e) { /* ignore */ } db = null; }
  db = new DatabaseSync(DB_PATH);
  db.exec(SCHEMA);
  seed();
}

db = new DatabaseSync(DB_PATH);
db.exec(SCHEMA);

// ---------- Seed (first run only) ----------
function seed() {
  try {
    const count = db.prepare('SELECT COUNT(*) c FROM users').get().c;
    if (count > 0) return;
    db.prepare('INSERT OR IGNORE INTO users (username, password_hash, role, name) VALUES (?, ?, ?, ?)')
      .run('mohamed', bcrypt.hashSync('nutrition@2026', 10), 'admin', 'الصيدلي محمد ماهر');
    console.log('Seeded account: mohamed / nutrition@2026 — غيّر الباسورد من الإعدادات بعد أول دخول.');
  } catch (e) { console.error('seed skipped:', e.message); }
}
seed();

function audit(username, action, details) {
  try { db.prepare('INSERT INTO audit_log (username, action, details) VALUES (?, ?, ?)').run(username || '', action, details || ''); } catch (e) { /* ignore */ }
}

// ---------- Vercel Blob persistence (serverless only) ----------
// Same pattern as PharmacyTarget: encrypted AES-256-GCM snapshot in a private
// Blob store, reloaded when a newer snapshot exists, uploaded after every
// mutation. Without a Blob token the app simply uses the local SQLite file.
let blobLib = null;
async function getBlob() { if (!blobLib) blobLib = await import('@vercel/blob'); return blobLib; }
function blobKey() {
  return crypto.createHash('sha256')
    .update(String(process.env.BLOB_ENCRYPTION_KEY || process.env.SESSION_SECRET || 'change-me-in-production'))
    .digest();
}
function encryptBuf(buf) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', blobKey(), iv);
  return Buffer.concat([iv, Buffer.concat([c.update(buf), c.final()]), c.getAuthTag()]);
}
function decryptBuf(buf) {
  const iv = buf.subarray(0, 12);
  const tag = buf.subarray(buf.length - 16);
  const d = crypto.createDecipheriv('aes-256-gcm', blobKey(), iv);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(buf.subarray(12, buf.length - 16)), d.final()]);
}
let blobChain = Promise.resolve();
let lastBlobCheck = 0;
let lastBlobUploadedAt = 0;
function queueBlob(fn) { const p = blobChain.then(fn, fn); blobChain = p.catch(() => {}); return p; }
async function syncFromBlob({ force = false } = {}) {
  if (!blobEnabled) return false;
  return queueBlob(async () => {
    const now = Date.now();
    if (!force && now - lastBlobCheck < 5000) return false;
    lastBlobCheck = now;
    const { list } = await getBlob();
    const { blobs } = await list({ prefix: BLOB_PATHNAME, token: BLOB_TOKEN });
    const blob = blobs && blobs[0];
    if (!blob) return false;
    const uploadedAt = new Date(blob.uploadedAt).getTime();
    if (!force && uploadedAt <= lastBlobUploadedAt) return false;
    let res = await fetch(blob.url, { headers: { Authorization: `Bearer ${BLOB_TOKEN}` } });
    if (!res.ok) res = await fetch(blob.url);
    if (!res.ok) throw new Error(`blob download failed: ${res.status}`);
    const plain = decryptBuf(Buffer.from(await res.arrayBuffer()));
    const tmp = DB_PATH + '.download';
    fs.writeFileSync(tmp, plain);
    if (db) { try { db.close(); } catch (e) { /* ignore */ } db = null; }
    fs.renameSync(tmp, DB_PATH);
    db = new DatabaseSync(DB_PATH);
    db.exec(SCHEMA);
    seed();
    lastBlobUploadedAt = uploadedAt;
    return true;
  });
}
async function persistToBlob() {
  if (!blobEnabled) return false;
  return queueBlob(async () => {
    try { db.exec('PRAGMA wal_checkpoint(TRUNCATE)'); } catch (e) { /* ignore */ }
    const { put } = await getBlob();
    const blob = await put(BLOB_PATHNAME, encryptBuf(fs.readFileSync(DB_PATH)),
      { access: 'private', addRandomSuffix: false, allowOverwrite: true, token: BLOB_TOKEN });
    lastBlobUploadedAt = new Date(blob.uploadedAt).getTime();
    lastBlobCheck = Date.now();
    return true;
  });
}

// ---------- Diet library ----------
// المرجع الطبي المختصر لكل نظام — نفس محتوى ملف الدراسة (21 نظامًا في الـ PDF)،
// والأنظمة الـ 15 دي هي اللي بيتم الترشيح منها تلقائيًا.
const DIETS = [
  { id: 'mediterranean', name: 'حمية البحر المتوسط', principle: 'خضار وفاكهة وحبوب كاملة وبقوليات وزيت زيتون وسمك، ولحوم حمراء قليلة جدًا.', allowed: 'خضار، فاكهة، بقوليات، حبوب كاملة، زيت زيتون، سمك، مكسرات، زبادي.', forbidden: 'لحوم مصنعة، سكريات، دهون مشبعة بكثرة، أكل سريع.', forWhom: 'صحة القلب والكوليسترول، نزول وزن مستدام، الوقاية من السكري.', avoid: 'لا موانع تقريبًا — الأنسب لمعظم الناس.' , menus: {"breakfast":[{"k":70,"n":"مسلوق","q":2,"u":"بيضة"},{"k":150,"n":"عيش بلدي","q":0.5,"u":"رغيف"},{"k":25,"n":"جبن قريش","q":2,"u":"ملعقة كبيرة"},{"k":40,"n":"زيت زيتون","q":1,"u":"ملعقة صغيرة"},{"k":50,"n":"سلطة خضار","q":1,"u":"طبق"},{"k":60,"n":"برتقال","q":1,"u":"حبة"}],"dinner":[{"k":180,"n":"سمك مشوي (150 جم)","q":1,"u":"قطعة"},{"k":130,"n":"بطاطس مشوية","q":1,"u":"حبة"},{"k":50,"n":"سلطة خضار","q":1,"u":"طبق"},{"k":150,"n":"عيش بلدي","q":0.5,"u":"رغيف"},{"k":100,"n":"زبادي","q":1,"u":"كوب"}],"lunch":[{"k":165,"n":"صدر فراخ مشوي (150 جم)","q":1,"u":"قطعة"},{"k":200,"n":"رز مسلوق","q":1,"u":"كوب"},{"k":60,"n":"خضار سوتيه","q":1,"u":"كوب"},{"k":50,"n":"سلطة خضار","q":1,"u":"طبق"},{"k":120,"n":"زيت زيتون","q":1,"u":"ملعقة كبيرة"}],"snack":[{"k":90,"n":"مكسرات مشكلة","q":1,"u":"ملعقة كبيرة"},{"k":80,"n":"تفاح","q":1,"u":"حبة"}]}, tip: "اشرب كوب ماء قبل كل وجبة، وخلّي زيت الزيتون بديل الدهون في أكلك."},
  { id: 'dash', name: 'DASH (للضغط)', principle: 'تقليل الصوديوم وزيادة البوتاسيوم والمغنيسيوم والكالسيوم من الأكل الطبيعي.', allowed: 'خضار، فاكهة، حبوب كاملة، ألبان قليلة الدسم، بقوليات، مكسرات.', forbidden: 'ملح زائد، أكل مصنع ومعلب، لحوم مصنعة، مشروبات سكرية.', forWhom: 'ارتفاع ضغط الدم، صحة القلب والكلى.', avoid: 'مرضى الكلى المتقدم يحتاجون تعديل البوتاسيوم مع الطبيب.' , menus: {"breakfast":[{"k":200,"n":"شوفان باللبن قليل الدسم","q":1,"u":"كوب"},{"k":105,"n":"موز","q":1,"u":"حبة"},{"k":70,"n":"مسلوق","q":1,"u":"بيضة"},{"k":70,"n":"عيش توست أسمر","q":1,"u":"شريحة"}],"dinner":[{"k":180,"n":"سمك مشوي (150 جم)","q":1,"u":"قطعة"},{"k":130,"n":"بطاطس مشوية","q":1,"u":"حبة"},{"k":50,"n":"سلطة خضار","q":1,"u":"طبق"},{"k":100,"n":"زبادي قليل الدسم","q":1,"u":"كوب"},{"k":70,"n":"عيش توست أسمر","q":1,"u":"شريحة"}],"lunch":[{"k":165,"n":"صدر فراخ مشوي (150 جم)","q":1,"u":"قطعة"},{"k":200,"n":"رز مسلوق","q":1,"u":"كوب"},{"k":60,"n":"خضار سوتيه","q":1,"u":"كوب"},{"k":50,"n":"سلطة خضار","q":1,"u":"طبق"},{"k":110,"n":"لبن رايب قليل الدسم","q":1,"u":"كوب"},{"k":40,"n":"زيت زيتون","q":1,"u":"ملعقة صغيرة"}],"snack":[{"k":90,"n":"مكسرات مشكلة غير مملحة","q":1,"u":"ملعقة كبيرة"},{"k":60,"n":"برتقال","q":1,"u":"حبة"},{"k":15,"n":"خيار","q":1,"u":"حبة"}]}, tip: "من غير ملح على الأكل — استخدم ليمون وكمون وثوم بدل الملح."},
  { id: 'keto', name: 'الكيتو', principle: 'كربوهيدرات أقل من 50 جم يوميًا، دهون عالية، بروتين معتدل — الجسم يحرق الدهون (كيتوزيس).', allowed: 'لحوم، سمك، بيض، زبدة وزيوت، خضار ورقية، أفوكادو، مكسرات.', forbidden: 'خبز وأرز ومكرونة وسكر وفاكهة (عدا التوت بكميات صغيرة) وبقوليات.', forWhom: 'نزول وزن سريع قصير المدى، صرع مقاوم للأدوية (تحت إشراف طبي).', avoid: 'الحمل والرضاعة، أمراض الكبد والبنكرياس، سكري نوع أول، تاريخ حصوات كلى — لازم إشراف طبي.' , menus: {"breakfast":[{"k":95,"n":"أومليت بالجبن والزبدة","q":2,"u":"بيضة"},{"k":120,"n":"أفوكادو","q":1,"u":"نصف حبة"},{"k":110,"n":"جبن شيدر","q":1,"u":"شريحة"},{"k":35,"n":"زبدة","q":1,"u":"ملعقة صغيرة"}],"dinner":[{"k":220,"n":"سمك مشوي بالزبدة (150 جم)","q":1,"u":"قطعة"},{"k":100,"n":"خضار ورقية بالزيت","q":1,"u":"كوب"},{"k":70,"n":"مسلوق","q":1,"u":"بيضة"},{"k":120,"n":"أفوكادو","q":1,"u":"نصف حبة"}],"lunch":[{"k":200,"n":"صدر فراخ مشوي بالزبدة (150 جم)","q":1,"u":"قطعة"},{"k":120,"n":"خضار سوتيه بالزبدة","q":1,"u":"كوب"},{"k":120,"n":"سلطة خضار بزيت الزيتون","q":1,"u":"طبق"},{"k":80,"n":"جبن موزاريلا","q":2,"u":"شريحة"}],"snack":[{"k":90,"n":"مكسرات مشكلة","q":2,"u":"ملعقة كبيرة"}]}, tip: "اشرب ماء كتير وحافظ على الملح الطبيعي في أكلك — والكيتو محتاج متابعة مع الطبيب."},
  { id: 'lowcarb', name: 'قليل الكربوهيدرات', principle: 'تقليل الكربوهيدرات لـ 50–130 جم يوميًا مع بروتين وخضار كافيين، من غير الدخول في كيتوزيس.', allowed: 'بروتين، خضار غير نشوي، دهون صحية، فاكهة باعتدال.', forbidden: 'خبز وأرز ومكرونة وسكر وعصائر بكميات كبيرة.', forWhom: 'نزول وزن، سكري نوع ثاني ومقاومة إنسولين.', avoid: 'مرضى الكلى — راجع البروتين مع الطبيب؛ الحوامل.' , menus: {"breakfast":[{"k":70,"n":"مسلوق","q":2,"u":"بيضة"},{"k":25,"n":"جبن قريش","q":2,"u":"ملعقة كبيرة"},{"k":30,"n":"خيار وطماطم","q":1,"u":"طبق"},{"k":120,"n":"أفوكادو","q":1,"u":"نصف حبة"},{"k":7,"n":"زيتون","q":5,"u":"حبة"},{"k":100,"n":"زبادي","q":1,"u":"كوب"}],"dinner":[{"k":150,"n":"تونة مصفاة","q":1,"u":"علبة صغيرة"},{"k":50,"n":"سلطة خضار","q":1,"u":"طبق"},{"k":70,"n":"مسلوق","q":1,"u":"بيضة"},{"k":25,"n":"جبن قريش","q":2,"u":"ملعقة كبيرة"},{"k":60,"n":"خضار سوتيه","q":1,"u":"كوب"},{"k":40,"n":"زيت زيتون","q":1,"u":"ملعقة صغيرة"},{"k":130,"n":"بطاطس مشوية","q":1,"u":"حبة"}],"lunch":[{"k":165,"n":"صدر فراخ مشوي (150 جم)","q":1,"u":"قطعة"},{"k":60,"n":"خضار سوتيه","q":1,"u":"كوب"},{"k":50,"n":"سلطة خضار","q":1,"u":"طبق"},{"k":200,"n":"رز مسلوق","q":0.5,"u":"كوب"},{"k":120,"n":"زيت زيتون","q":1,"u":"ملعقة كبيرة"},{"k":70,"n":"شوربة خضار","q":1,"u":"كوب"}],"snack":[{"k":90,"n":"مكسرات مشكلة","q":1,"u":"ملعقة كبيرة"},{"k":100,"n":"زبادي","q":1,"u":"كوب"}]}, tip: "قلل العيش والرز تدريجيًا، وخلّي البروتين والخضار أساس كل وجبة."},
  { id: 'if168', name: 'الصيام المتقطع 16:8', principle: 'صيام 16 ساعة (منها النوم) وأكل في نافذة 8 ساعات، من غير نظام أكل محدد داخل النافذة.', allowed: 'أي أكل متوازن داخل نافذة الأكل؛ ماء وشاي وقهوة بدون سكر وقت الصيام.', forbidden: 'أكل خارج النافذة، سعرات سائلة وقت الصيام.', forWhom: 'نزول وزن، تحسين حساسية الإنسولين، ناس مش بتحب تحسب سعرات.', avoid: 'الحمل والرضاعة، سكري نوع أول، تاريخ اضطرابات أكل، كبار السن الهشّين.' , menus: {"breakfast":[],"dinner":[{"k":165,"n":"صدر فراخ مشوي (150 جم)","q":1,"u":"قطعة"},{"k":200,"n":"رز مسلوق","q":1,"u":"كوب"},{"k":60,"n":"خضار سوتيه","q":1,"u":"كوب"},{"k":50,"n":"سلطة خضار","q":1,"u":"طبق"},{"k":120,"n":"زيت زيتون","q":1,"u":"ملعقة كبيرة"},{"k":100,"n":"زبادي","q":1,"u":"كوب"},{"k":130,"n":"بطاطس مشوية","q":1,"u":"حبة"}],"lunch":[{"k":70,"n":"مسلوق","q":2,"u":"بيضة"},{"k":45,"n":"فول بزيت الزيتون","q":4,"u":"ملعقة كبيرة"},{"k":150,"n":"عيش بلدي","q":1,"u":"رغيف"},{"k":25,"n":"جبن قريش","q":2,"u":"ملعقة كبيرة"},{"k":50,"n":"سلطة خضار","q":1,"u":"طبق"},{"k":40,"n":"زيت زيتون","q":1,"u":"ملعقة صغيرة"},{"k":80,"n":"تفاح","q":1,"u":"حبة"}],"snack":[{"k":90,"n":"مكسرات مشكلة","q":1,"u":"ملعقة كبيرة"},{"k":105,"n":"موز","q":1,"u":"حبة"},{"k":110,"n":"لبن رايب قليل الدسم","q":0.5,"u":"كوب"}]}, tip: "صيام 16 ساعة — ماء وشاي وقهوة بدون سكر فقط"},
  { id: 'if52', name: 'صيام 5:2', principle: 'أكل طبيعي 5 أيام، ويومان في الأسبوع سعرات 500–600 فقط.', allowed: 'أكل متوازن في الأيام العادية؛ خضار وبروتين قليل في يومي الصيام.', forbidden: 'الإفراط في الأكل في الأيام العادية يعوّض الصيام.', forWhom: 'نزول وزن لمن يفضل المرونة الأسبوعية.', avoid: 'نفس موانع الصيام المتقطع؛ غير مناسب لمن يعمل مجهود بدني شاق يوميًا.' , menus: {"breakfast":[{"k":70,"n":"مسلوق","q":2,"u":"بيضة"},{"k":150,"n":"عيش بلدي","q":0.5,"u":"رغيف"},{"k":25,"n":"جبن قريش","q":2,"u":"ملعقة كبيرة"},{"k":40,"n":"زيت زيتون","q":1,"u":"ملعقة صغيرة"},{"k":50,"n":"سلطة خضار","q":1,"u":"طبق"},{"k":60,"n":"برتقال","q":1,"u":"حبة"}],"dinner":[{"k":180,"n":"سمك مشوي (150 جم)","q":1,"u":"قطعة"},{"k":130,"n":"بطاطس مشوية","q":1,"u":"حبة"},{"k":50,"n":"سلطة خضار","q":1,"u":"طبق"},{"k":150,"n":"عيش بلدي","q":0.5,"u":"رغيف"},{"k":100,"n":"زبادي","q":1,"u":"كوب"}],"fasting":[{"k":70,"n":"مسلوق","q":1,"u":"بيضة"},{"k":70,"n":"شوربة خضار","q":2,"u":"كوب"},{"k":60,"n":"خضار سوتيه","q":2,"u":"كوب"},{"k":50,"n":"سلطة خضار","q":1,"u":"طبق"},{"k":100,"n":"زبادي","q":1,"u":"كوب"},{"k":15,"n":"خيار","q":1,"u":"حبة"},{"k":80,"n":"تفاح","q":0.5,"u":"حبة"}],"lunch":[{"k":165,"n":"صدر فراخ مشوي (150 جم)","q":1,"u":"قطعة"},{"k":200,"n":"رز مسلوق","q":1,"u":"كوب"},{"k":60,"n":"خضار سوتيه","q":1,"u":"كوب"},{"k":50,"n":"سلطة خضار","q":1,"u":"طبق"},{"k":120,"n":"زيت زيتون","q":1,"u":"ملعقة كبيرة"}],"snack":[{"k":90,"n":"مكسرات مشكلة","q":1,"u":"ملعقة كبيرة"},{"k":80,"n":"تفاح","q":1,"u":"حبة"}]}, tip: "يوما الصيام: 500–600 سعرة بس — شوربة وخضار وبروتين خفيف، وماء كتير."},
  { id: 'highprotein', name: 'عالي البروتين', principle: 'بروتين 1.6–2.2 جم لكل كجم من وزن الجسم يوميًا مع عجز سعرات بسيط — يحافظ على العضلات ويشبع.', allowed: 'بيض، صدور فراخ، سمك، زبادي يوناني، بقوليات، بروتين مصل اللبن.', forbidden: 'الإفراط في البروتين بدون خضار وألياف.', forWhom: 'زيادة وزن عضلي، نزول وزن مع الحفاظ على العضلات، رياضيين.', avoid: 'أمراض الكلى والكبد — البروتين العالي خطر عليهم.' , menus: {"breakfast":[{"k":70,"n":"مسلوق","q":3,"u":"بيضة"},{"k":25,"n":"جبن قريش","q":3,"u":"ملعقة كبيرة"},{"k":120,"n":"زبادي يوناني","q":1,"u":"كوب"},{"k":70,"n":"عيش توست أسمر","q":0.5,"u":"شريحة"}],"dinner":[{"k":180,"n":"سمك مشوي (150 جم)","q":1,"u":"قطعة"},{"k":150,"n":"تونة مصفاة","q":0.5,"u":"علبة صغيرة"},{"k":130,"n":"بطاطس مشوية","q":1,"u":"حبة"},{"k":50,"n":"سلطة خضار","q":1,"u":"طبق"},{"k":100,"n":"زبادي","q":1,"u":"كوب"}],"lunch":[{"k":220,"n":"صدر فراخ مشوي (200 جم)","q":1,"u":"قطعة"},{"k":200,"n":"عدس مسلوق","q":0.5,"u":"كوب"},{"k":60,"n":"خضار سوتيه","q":1,"u":"كوب"},{"k":50,"n":"سلطة خضار","q":1,"u":"طبق"},{"k":120,"n":"زيت زيتون","q":1,"u":"ملعقة كبيرة"},{"k":70,"n":"مسلوق","q":1,"u":"بيضة"}],"snack":[{"k":120,"n":"زبادي يوناني","q":1,"u":"كوب"},{"k":90,"n":"مكسرات مشكلة","q":0.5,"u":"ملعقة كبيرة"}]}, tip: "بروتين في كل وجبة — واشرب ماء كتير عشان الكلى."},
  { id: 'mind', name: 'MIND (صحة الدماغ)', principle: 'مزيج البحر المتوسط وDASH مع تركيز على التوت والخضار الورقية والمكسرات.', allowed: 'خضار ورقية، توت، مكسرات، زيت زيتون، سمك، حبوب كاملة، بقوليات.', forbidden: 'زبدة وجبن بكثرة، لحوم حمراء، مقليات، حلويات.', forWhom: 'صحة الدماغ والوقاية من التدهور المعرفي، كبار السن.', avoid: 'لا موانع — نظام آمن ومتوازن.' , menus: {"breakfast":[{"k":200,"n":"شوفان باللبن","q":1,"u":"كوب"},{"k":50,"n":"فراولة","q":1,"u":"كوب"},{"k":70,"n":"مسلوق","q":1,"u":"بيضة"},{"k":90,"n":"عين جمل","q":1,"u":"ملعقة كبيرة"},{"k":20,"n":"عسل","q":1,"u":"ملعقة صغيرة"}],"dinner":[{"k":165,"n":"صدر فراخ مشوي (150 جم)","q":1,"u":"قطعة"},{"k":60,"n":"خضار سوتيه","q":1,"u":"كوب"},{"k":130,"n":"بطاطس مشوية","q":1,"u":"حبة"},{"k":50,"n":"سلطة خضار","q":1,"u":"طبق"},{"k":100,"n":"زبادي","q":1,"u":"كوب"}],"lunch":[{"k":180,"n":"سمك مشوي (150 جم)","q":1,"u":"قطعة"},{"k":215,"n":"رز بني مسلوق","q":1,"u":"كوب"},{"k":40,"n":"خضار ورقية (سبانخ/جرجير)","q":1,"u":"كوب"},{"k":50,"n":"سلطة خضار","q":1,"u":"طبق"},{"k":120,"n":"زيت زيتون","q":1,"u":"ملعقة كبيرة"}],"snack":[{"k":90,"n":"مكسرات مشكلة","q":1,"u":"ملعقة كبيرة"},{"k":50,"n":"فراولة","q":1,"u":"كوب"},{"k":60,"n":"برتقال","q":0.5,"u":"حبة"}]}, tip: "التوت والخضار الورقية والمكسرات كل يوم — دي أساس صحة الدماغ."},
  { id: 'glutenfree', name: 'خالي الجلوتين', principle: 'منع القمح والشعير والجاودار وكل منتجاتهم نهائيًا.', allowed: 'أرز، ذرة، بطاطس، خضار، فواكه، لحوم وأسماك طبيعية، دقيق أرز/ذرة.', forbidden: 'خبز ومكرونة ومعجنات وبسكوت وأي منتج فيه قمح أو شعير.', forWhom: 'مرضى السيلياك وحساسية الجلوتين فقط — تشخيص طبي.', avoid: 'مش نظام تخسيس؛ من غير تشخيص بيحرم من ألياف ومعادن مهمة.' , menus: {"breakfast":[{"k":70,"n":"مسلوق","q":2,"u":"بيضة"},{"k":140,"n":"عيش أرز","q":1,"u":"رغيف"},{"k":25,"n":"جبن قريش","q":2,"u":"ملعقة كبيرة"},{"k":40,"n":"زيت زيتون","q":1,"u":"ملعقة صغيرة"},{"k":30,"n":"خيار وطماطم","q":1,"u":"طبق"},{"k":60,"n":"برتقال","q":1,"u":"حبة"}],"dinner":[{"k":180,"n":"سمك مشوي (150 جم)","q":1,"u":"قطعة"},{"k":130,"n":"بطاطس مشوية","q":1,"u":"حبة"},{"k":50,"n":"سلطة خضار","q":1,"u":"طبق"},{"k":140,"n":"عيش ذرة","q":0.5,"u":"رغيف"},{"k":100,"n":"زبادي","q":1,"u":"كوب"}],"lunch":[{"k":165,"n":"صدر فراخ مشوي (150 جم)","q":1,"u":"قطعة"},{"k":200,"n":"رز مسلوق","q":1,"u":"كوب"},{"k":60,"n":"خضار سوتيه","q":1,"u":"كوب"},{"k":50,"n":"سلطة خضار","q":1,"u":"طبق"},{"k":120,"n":"زيت زيتون","q":1,"u":"ملعقة كبيرة"}],"snack":[{"k":90,"n":"مكسرات مشكلة","q":1,"u":"ملعقة كبيرة"},{"k":80,"n":"تفاح","q":1,"u":"حبة"}]}, tip: "اقرأ الملصق قبل أي منتج — الجلوتين بيستخبى في الصوصات واللحوم المصنعة."},
  { id: 'fodmap', name: 'قليل FODMAP', principle: 'تقليل سكريات قصيرة السلسلة بتتخمر في القولون (FODMAP) لتهدئة القولون العصبي — 3 مراحل: إقصاء ثم إعادة إدخال ثم تثبيت.', allowed: 'أرز، شوفان، جزر، خيار، خس، موز، برتقال، فراخ، سمك، بيض.', forbidden: 'بصل وثوم وبقوليات وقمح وتفاح وكمثرى وحليب بكميات كبيرة ومحليات صناعية (سوربيتول).', forWhom: 'القولون العصبي (IBS) — بتحسن الأعراض عند 70% من المرضى.', avoid: 'نظام مؤقت 4–6 أسابيع ثم إعادة إدخال تدريجية — مش نظام دائم.' , menus: {"breakfast":[{"k":70,"n":"مسلوق","q":2,"u":"بيضة"},{"k":140,"n":"عيش أرز","q":1,"u":"رغيف"},{"k":25,"n":"جبن قريش","q":2,"u":"ملعقة كبيرة"},{"k":15,"n":"خيار","q":1,"u":"حبة"},{"k":105,"n":"موز","q":1,"u":"حبة"}],"dinner":[{"k":180,"n":"سمك مشوي (150 جم)","q":1,"u":"قطعة"},{"k":130,"n":"بطاطس مشوية","q":1,"u":"حبة"},{"k":40,"n":"خيار وخس","q":1,"u":"طبق"},{"k":200,"n":"رز مسلوق","q":0.5,"u":"كوب"},{"k":100,"n":"زبادي لاكتوز فري","q":1,"u":"كوب"}],"lunch":[{"k":165,"n":"صدر فراخ مشوي (150 جم)","q":1,"u":"قطعة"},{"k":200,"n":"رز مسلوق","q":1,"u":"كوب"},{"k":55,"n":"جزر مسلوق","q":1,"u":"كوب"},{"k":40,"n":"خيار وخس","q":1,"u":"طبق"},{"k":120,"n":"زيت زيتون","q":1,"u":"ملعقة كبيرة"},{"k":130,"n":"بطاطس مشوية","q":0.5,"u":"حبة"}],"snack":[{"k":90,"n":"مكسرات مشكلة (من غير كاجو)","q":1,"u":"ملعقة كبيرة"},{"k":60,"n":"برتقال","q":1,"u":"حبة"},{"k":50,"n":"فراولة","q":0.5,"u":"كوب"}]}, tip: "من غير بصل وثوم وبقوليات — وجرّب إدخال الأكلات الممنوعة واحدة واحدة بعد 4–6 أسابيع."},
  { id: 'plate', name: 'طريقة الطبق للسكري', principle: 'نصف الطبق خضار غير نشوي، ربع بروتين، ربع كربوهيدرات معقدة — من غير حساب سعرات.', allowed: 'خضار، بروتين قليل الدهن، حبوب كاملة، بقوليات باعتدال.', forbidden: 'سكريات، عصائر، خبز أبيض بكميات كبيرة، أكل مقلي.', forWhom: 'سكري نوع ثاني — أسهل طريقة عملية للتحكم في السكر بعد الأكل.', avoid: 'مرضى السكري على إنسولين يحتاجون حساب كربوهيدرات أدق مع الطبيب.' , menus: {"breakfast":[{"k":70,"n":"مسلوق","q":2,"u":"بيضة"},{"k":150,"n":"عيش بلدي","q":0.5,"u":"رغيف"},{"k":25,"n":"جبن قريش","q":2,"u":"ملعقة كبيرة"},{"k":30,"n":"خيار وطماطم","q":1,"u":"طبق"},{"k":40,"n":"زيت زيتون","q":1,"u":"ملعقة صغيرة"},{"k":60,"n":"برتقال","q":1,"u":"حبة"},{"k":100,"n":"زبادي","q":0.5,"u":"كوب"}],"dinner":[{"k":180,"n":"سمك مشوي (150 جم)","q":1,"u":"قطعة"},{"k":60,"n":"خضار سوتيه","q":2,"u":"كوب"},{"k":130,"n":"بطاطس مشوية","q":0.5,"u":"حبة"},{"k":50,"n":"سلطة خضار","q":1,"u":"طبق"},{"k":100,"n":"زبادي","q":1,"u":"كوب"}],"lunch":[{"k":165,"n":"صدر فراخ مشوي (150 جم)","q":1,"u":"قطعة"},{"k":200,"n":"رز مسلوق","q":0.5,"u":"كوب"},{"k":60,"n":"خضار سوتيه","q":2,"u":"كوب"},{"k":50,"n":"سلطة خضار","q":1,"u":"طبق"},{"k":120,"n":"زيت زيتون","q":1,"u":"ملعقة كبيرة"},{"k":70,"n":"شوربة خضار","q":1,"u":"كوب"}],"snack":[{"k":90,"n":"مكسرات مشكلة","q":1,"u":"ملعقة كبيرة"},{"k":15,"n":"خيار","q":1,"u":"حبة"},{"k":25,"n":"جبن قريش","q":2,"u":"ملعقة كبيرة"}]}, tip: "نصف الطبق خضار، ربع بروتين، ربع نشويات — وقيس السكر بعد الأكل بساعتين."},
  { id: 'renal', name: 'حمية الكلى', principle: 'بروتين محدود ومحسوب، صوديوم وبوتاسيوم وفوسفور منخفضين حسب تحاليل المريض.', allowed: 'حسب التحاليل: خضار قليل البوتاسيوم، أرز أبيض، بروتين بكميات محسوبة.', forbidden: 'ملح، موز وبرتقال وطماطم وبطاطس بكميات كبيرة، أجبان ومكسرات، مشروبات غازية داكنة.', forWhom: 'مرضى الكلى المزمن — لازم خطة فردية من طبيب الكلى وأخصائي تغذية.', avoid: 'ممنوع تطبيقها من غير تحاليل حديثة ومتابعة طبية — دي حمية علاجية مش اختيارية.' , menus: {"breakfast":[{"k":70,"n":"مسلوق","q":1,"u":"بيضة"},{"k":150,"n":"عيش بلدي","q":1.5,"u":"رغيف"},{"k":25,"n":"جبن قريش","q":1,"u":"ملعقة كبيرة"},{"k":15,"n":"خيار","q":1,"u":"حبة"},{"k":80,"n":"تفاح","q":1,"u":"حبة"},{"k":40,"n":"زيت زيتون","q":1,"u":"ملعقة صغيرة"}],"dinner":[{"k":70,"n":"مسلوق","q":1,"u":"بيضة"},{"k":150,"n":"عيش بلدي","q":1,"u":"رغيف"},{"k":25,"n":"جبن قريش","q":1,"u":"ملعقة كبيرة"},{"k":50,"n":"خضار سوتيه","q":1,"u":"كوب"},{"k":80,"n":"تفاح","q":1,"u":"حبة"},{"k":40,"n":"زيت زيتون","q":1,"u":"ملعقة صغيرة"},{"k":200,"n":"رز مسلوق","q":0.5,"u":"كوب"}],"lunch":[{"k":110,"n":"صدر فراخ مشوي صغير (100 جم)","q":1,"u":"قطعة"},{"k":200,"n":"رز أبيض مسلوق","q":1.5,"u":"كوب"},{"k":50,"n":"خضار سوتيه قليل البوتاسيوم (كوسة/خيار)","q":1,"u":"كوب"},{"k":40,"n":"سلطة خيار وخس","q":1,"u":"طبق"},{"k":120,"n":"زيت زيتون","q":1,"u":"ملعقة كبيرة"}],"snack":[{"k":80,"n":"تفاح","q":1,"u":"حبة"},{"k":150,"n":"عيش بلدي","q":0.5,"u":"رغيف"},{"k":50,"n":"مربى فراولة","q":0.5,"u":"ملعقة كبيرة"}]}, tip: "الكميات دي استرشادية — البروتين والبوتاسيوم لازم يتظبطوا على تحاليلك مع طبيب الكلى."},
  { id: 'lowsodium', name: 'منخفض الصوديوم', principle: 'صوديوم أقل من 2 جم يوميًا (ملح أقل من 5 جم) — أكل طازج وبدون معلبات.', allowed: 'أكل طازج، أعشاب وتوابل بدل الملح، خضار وفاكهة.', forbidden: 'ملح الطعام، مخللات، جبن مالحة، معلبات، لحوم مصنعة، صوصات جاهزة.', forWhom: 'ضغط مرتفع، احتباس سوائل، قصور قلب.', avoid: 'مرضى الكلى على مدرات بول يحتاجون توازن صوديوم/بوتاسيوم مع الطبيب.' , menus: {"breakfast":[{"k":70,"n":"مسلوق","q":2,"u":"بيضة"},{"k":150,"n":"عيش بلدي","q":0.5,"u":"رغيف"},{"k":25,"n":"جبن قريش","q":2,"u":"ملعقة كبيرة"},{"k":40,"n":"زيت زيتون","q":1,"u":"ملعقة صغيرة"},{"k":30,"n":"خيار وطماطم","q":1,"u":"طبق"},{"k":60,"n":"برتقال","q":1,"u":"حبة"},{"k":100,"n":"زبادي","q":0.5,"u":"كوب"}],"dinner":[{"k":180,"n":"سمك مشوي (150 جم)","q":1,"u":"قطعة"},{"k":130,"n":"بطاطس مشوية","q":1,"u":"حبة"},{"k":50,"n":"سلطة خضار","q":1,"u":"طبق"},{"k":150,"n":"عيش بلدي","q":0.5,"u":"رغيف"},{"k":100,"n":"زبادي","q":1,"u":"كوب"}],"lunch":[{"k":165,"n":"صدر فراخ مشوي (150 جم)","q":1,"u":"قطعة"},{"k":200,"n":"رز مسلوق","q":1,"u":"كوب"},{"k":60,"n":"خضار سوتيه","q":1,"u":"كوب"},{"k":50,"n":"سلطة خضار","q":1,"u":"طبق"},{"k":120,"n":"زيت زيتون","q":1,"u":"ملعقة كبيرة"}],"snack":[{"k":90,"n":"مكسرات مشكلة غير مملحة","q":1,"u":"ملعقة كبيرة"},{"k":80,"n":"تفاح","q":1,"u":"حبة"}]}, tip: "من غير ملح ومخلل ولحوم مصنعة — الليمون والكمون والثوم بيعوضوا الطعم."},
  { id: 'plantbased', name: 'نباتي (Plant-based)', principle: 'الأساس نباتي: خضار وفاكهة وحبوب وبقوليات، مع لحوم قليلة أو بدونها.', allowed: 'كل الأكل النباتي، بقوليات، مكسرات، بذور، حبوب كاملة.', forbidden: 'لحوم مصنعة وأكل سريع (اللحوم الطازجة قليلة أو معدومة حسب النوع).', forWhom: 'صحة قلب، كوليسترول، نزول وزن، من يفضل الأكل النباتي.', avoid: 'لازم متابعة B12 والحديد والكالسيوم والبروتين الكافي.' , menus: {"breakfast":[{"k":45,"n":"فول بزيت الزيتون","q":5,"u":"ملعقة كبيرة"},{"k":150,"n":"عيش بلدي","q":1,"u":"رغيف"},{"k":30,"n":"خيار وطماطم","q":1,"u":"طبق"},{"k":40,"n":"زيت زيتون","q":1,"u":"ملعقة صغيرة"}],"dinner":[{"k":180,"n":"شوربة عدس","q":1,"u":"كوب"},{"k":130,"n":"بطاطس مشوية","q":1,"u":"حبة"},{"k":60,"n":"خضار سوتيه","q":1,"u":"كوب"},{"k":50,"n":"سلطة خضار","q":1,"u":"طبق"},{"k":150,"n":"عيش بلدي","q":0.5,"u":"رغيف"}],"lunch":[{"k":200,"n":"عدس مسلوق","q":1,"u":"كوب"},{"k":200,"n":"رز مسلوق","q":1,"u":"كوب"},{"k":60,"n":"خضار سوتيه","q":1,"u":"كوب"},{"k":50,"n":"سلطة خضار","q":1,"u":"طبق"},{"k":120,"n":"زيت زيتون","q":1,"u":"ملعقة كبيرة"}],"snack":[{"k":90,"n":"مكسرات مشكلة","q":1,"u":"ملعقة كبيرة"},{"k":105,"n":"موز","q":1,"u":"حبة"}]}, tip: "نوّع البقوليات والحبوب كل يوم، وتابع فيتامين B12 والحديد مع الطبيب."},
  { id: 'volumetrics', name: 'فولوميتركس', principle: 'أكل كميات كبيرة من أكل قليل السعرات (خضار وشوربات وفاكهة) والشبع من الحجم مش من السعرات.', allowed: 'خضار، فاكهة، شوربات، سلطات، بروتين قليل الدهن، حبوب كاملة.', forbidden: 'أكل عالي الكثافة السعرية بكميات كبيرة (مقليات، حلويات، جبن دسمة).', forWhom: 'نزول وزن لمن يشعر بالجوع دائمًا في الأنظمة المقيدة.', avoid: 'لا موانع — آمن وعملي.' , menus: {"breakfast":[{"k":200,"n":"شوفان باللبن","q":1,"u":"كوب"},{"k":50,"n":"فراولة","q":1,"u":"كوب"},{"k":70,"n":"مسلوق","q":1,"u":"بيضة"},{"k":15,"n":"خيار","q":1,"u":"حبة"},{"k":60,"n":"برتقال","q":1,"u":"حبة"},{"k":80,"n":"تفاح","q":0.5,"u":"حبة"}],"dinner":[{"k":180,"n":"سمك مشوي (150 جم)","q":1,"u":"قطعة"},{"k":70,"n":"شوربة خضار","q":1,"u":"كوب"},{"k":60,"n":"خضار سوتيه","q":2,"u":"كوب"},{"k":50,"n":"سلطة خضار","q":1,"u":"طبق"},{"k":130,"n":"بطاطس مشوية","q":0.5,"u":"حبة"}],"lunch":[{"k":70,"n":"شوربة خضار","q":2,"u":"كوب"},{"k":165,"n":"صدر فراخ مشوي (150 جم)","q":1,"u":"قطعة"},{"k":50,"n":"سلطة خضار كبيرة","q":2,"u":"طبق"},{"k":200,"n":"رز مسلوق","q":0.5,"u":"كوب"},{"k":60,"n":"خضار سوتيه","q":1,"u":"كوب"},{"k":120,"n":"زيت زيتون","q":0.5,"u":"ملعقة كبيرة"}],"snack":[{"k":50,"n":"فراولة","q":1,"u":"كوب"},{"k":15,"n":"خيار","q":2,"u":"حبة"},{"k":100,"n":"زبادي","q":1,"u":"كوب"}]}, tip: "ابدأ كل وجبة بطبق شوربة أو سلطة كبير — الشبع من الحجم قبل السعرات."},
];
const dietById = (id) => DIETS.find(d => d.id === id) || null;

// ---------- Engines ----------

// BMI
function bmiOf(weightKg, heightCm) {
  if (!weightKg || !heightCm) return null;
  const h = heightCm / 100;
  return Math.round((weightKg / (h * h)) * 10) / 10;
}

// السعرات المقترحة (Mifflin-St Jeor) — تقدير أولي، يراجعه الصيدلي.
function suggestedCalories(c) {
  if (!c.weight_kg || !c.height_cm || !c.age) return null;
  const bmr = c.sex === 'female'
    ? 10 * c.weight_kg + 6.25 * c.height_cm - 5 * c.age - 161
    : 10 * c.weight_kg + 6.25 * c.height_cm - 5 * c.age + 5;
  const factor = { low: 1.2, moderate: 1.55, high: 1.725 }[c.activity] || 1.2;
  let cal = bmr * factor;
  if (c.goal === 'lose') cal -= 500;
  else if (c.goal === 'gain') cal += 300;
  return Math.round(cal / 50) * 50;
}

const CONDITION_LABELS = {
  diabetes: 'سكري', hypertension: 'ضغط مرتفع', kidney: 'كلى',
  ibs: 'قولون عصبي', heart: 'قلب', cholesterol: 'كوليسترول', celiac: 'سيلياك',
};

function parseConditions(c) {
  try { return Array.isArray(c.conditions) ? c.conditions : JSON.parse(c.conditions || '[]'); }
  catch (e) { return []; }
}

// الترشيح التلقائي — قواعد واضحة مرتبة حسب الأولوية الطبية.
function recommendDiet(c) {
  const conds = new Set(parseConditions(c));
  const bmi = bmiOf(c.weight_kg, c.height_cm);
  const has = (k) => conds.has(k);
  const rec = (dietId, reason, alternatives, warning) => ({
    diet_id: dietId, diet_name: dietById(dietId)?.name || dietId,
    reason, alternatives: (alternatives || []).map(id => ({ id, name: dietById(id)?.name || id })),
    warning: warning || null, bmi, suggested_calories: suggestedCalories(c),
  });
  if (has('kidney')) return rec('renal',
    'مرض الكلى هو الأولوية الطبية الأولى: حمية الكلى تحدد البروتين والصوديوم والبوتاسيوم والفوسفور حسب التحاليل.',
    ['lowsodium', 'dash'],
    'حماية الكلى حمية علاجية — لازم تحاليل حديثة ومراجعة طبيب الكلى قبل تطبيق أي خطة.');
  if (has('diabetes')) return rec('plate',
    'السكري يحتاج تحكم في الكربوهيدرات بعد الأكل: طريقة الطبق أسهل نظام عملي للتحكم في سكر الدم.',
    ['lowcarb', 'mediterranean'],
    bmi && bmi >= 30 ? 'مع سمنة (BMI ' + bmi + ') — قليل الكربوهيدرات بديل قوي لو الطبق لم يعطِ نتيجة بعد 4 أسابيع.' : null);
  if (has('hypertension')) return rec('dash',
    'الضغط المرتفع يستجيب مباشرة لـ DASH: صوديوم قليل وبوتاسيوم ومغنيسيوم من الأكل الطبيعي.',
    ['mediterranean', 'lowsodium']);
  if (has('ibs')) return rec('fodmap',
    'القولون العصبي يتحسن مع قليل FODMAP عند أغلب المرضى — نظام مؤقت 4–6 أسابيع ثم إعادة إدخال تدريجية.',
    ['mediterranean']);
  if (has('heart') || has('cholesterol')) return rec('mediterranean',
    'لصحة القلب والكوليسترول: البحر المتوسط هو الأقوى دليلًا — دهون صحية وألياف وسمك.',
    ['dash', 'mind']);
  if (has('celiac')) return rec('glutenfree',
    'السيلياك تشخيص طبي يستلزم منع الجلوتين نهائيًا — مش نظام تخسيس.',
    ['mediterranean'],
    'لازم تأكيد التشخيص طبيًا؛ النظام خالي الجلوتين يحرم من ألياف ومعادن لو طُبق من غير داعٍ.');
  if (c.goal === 'gain') return rec('highprotein',
    'هدف زيادة الوزن يحتاج فائض سعرات + بروتين كافٍ لبناء العضلات.',
    ['mediterranean']);
  if (c.goal === 'lose') {
    if (bmi && bmi >= 35) return rec('lowcarb',
      'سمنة مفرطة (BMI ' + bmi + '): قليل الكربوهيدرات يعطي نزولًا أسرع ويحسّن مقاومة الإنسولين.',
      ['mediterranean', 'if168']);
    if (bmi && bmi >= 30) return rec('if168',
      'سمنة (BMI ' + bmi + '): الصيام المتقطع 16:8 يسهل عجز السعرات من غير حساب يومي.',
      ['mediterranean', 'lowcarb']);
    return rec('mediterranean',
      'نزول وزن مستدام: البحر المتوسط أسهل نظام للالتزام طويل المدى وأقوى دليل علمي.',
      ['volumetrics', 'lowcarb']);
  }
  return rec('mediterranean',
    'هدف الثبات: البحر المتوسط نظام متوازن يحافظ على الوزن والصحة معًا.',
    ['mind', 'volumetrics']);
}

// محرك التحليل الأسبوعي — يحكم على التقدم من المتابعات ويقترح تعديلًا محددًا بالأرقام.
function analyzeClient(client, checkins) {
  const sorted = [...checkins].sort((a, b) => a.date.localeCompare(b.date));
  const last = sorted[sorted.length - 1];
  const first = sorted[0];
  const base = {
    checkins_count: sorted.length,
    last_weight: last ? last.weight_kg : (client.weight_kg || null),
    last_waist: last && last.waist_cm ? last.waist_cm : (client.waist_cm || null),
    total_change: null, waist_change: null, weekly_rate: null,
    bmi: bmiOf(last ? last.weight_kg : client.weight_kg, client.height_cm),
    verdict: 'no_data', verdict_label: 'لا توجد متابعات بعد — سجّل أول متابعة أسبوعية',
    recommendations: [], suggested_calories: client.calories || suggestedCalories(client),
  };
  if (sorted.length < 2) return base;
  const prev = sorted[sorted.length - 2];
  const days = Math.max(1, Math.round((new Date(last.date) - new Date(prev.date)) / 86400000));
  const weeks = days / 7;
  const rate = Math.round(((last.weight_kg - prev.weight_kg) / weeks) * 100) / 100; // سالب = نزول
  base.weekly_rate = rate;
  base.total_change = Math.round((last.weight_kg - (first.weight_kg ?? client.weight_kg ?? last.weight_kg)) * 10) / 10;
  if (last.waist_cm && first.waist_cm) base.waist_change = Math.round((last.waist_cm - first.waist_cm) * 10) / 10;
  const lastTwo = sorted.slice(-2);
  const adherence = Math.round(lastTwo.reduce((s, x) => s + (Number(x.adherence) || 0), 0) / lastTwo.length);
  base.adherence = adherence;
  const sleepAvg = (() => {
    const s = lastTwo.filter(x => x.sleep_hours != null);
    return s.length ? Math.round((s.reduce((a, x) => a + Number(x.sleep_hours), 0) / s.length) * 10) / 10 : null;
  })();
  base.sleep_avg = sleepAvg;
  const goal = client.goal || 'lose';
  const cur = client.calories || suggestedCalories(client);
  const recs = [];
  const addCal = (delta, text) => recs.push({ type: 'calories', calorie_delta: delta, text, new_calories: cur ? cur + delta : null });
  if (goal === 'lose') {
    if (rate <= -0.3 && rate >= -1) { base.verdict = 'progressing'; base.verdict_label = 'بيتقدم — معدل النزول مثالي (' + Math.abs(rate) + ' كجم/أسبوع)'; }
    else if (rate < -1) {
      base.verdict = 'too_fast'; base.verdict_label = 'بينزل بسرعة زيادة (' + Math.abs(rate) + ' كجم/أسبوع) — خطر فقد عضلات وحصوات';
      addCal(200, 'النزول أسرع من الآمن (أكثر من 1 كجم/أسبوع): زوّد السعرات 200 سعرة يوميًا وراجع البروتين.');
    } else if (rate > 0.2) {
      base.verdict = 'regressing'; base.verdict_label = 'بيتراجع — الوزن بيزيد (' + rate + ' كجم/أسبوع)';
      if (adherence >= 80) addCal(-300, 'الالتزام عالي والوزن بيزيد: قلل السعرات 300 سعرة، وراجع الأدوية والغدة الدرقية لو استمر.');
      else recs.push({ type: 'adherence', text: 'الالتزام ' + adherence + '% فقط — المشكلة في الالتزام مش في السعرات. بسّط الخطة واتفق على هدف أسبوعي واحد واضح.' });
    } else {
      base.verdict = 'plateau'; base.verdict_label = 'ثابت — النزول متوقف (' + Math.abs(rate) + ' كجم/أسبوع)';
      if (adherence >= 80) addCal(-200, 'ثبات رغم التزام ' + adherence + '%: قلل السعرات 200 سعرة يوميًا، أو زوّد المشي 30 دقيقة يوميًا.');
      else recs.push({ type: 'adherence', text: 'الالتزام ' + adherence + '% فقط — المشكلة في الالتزام مش في السعرات. راجع مع العميل أصعب نقطة في الخطة وبسّطها.' });
    }
  } else if (goal === 'gain') {
    if (rate >= 0.2 && rate <= 0.5) { base.verdict = 'progressing'; base.verdict_label = 'بيتقدم — زيادة صحية (' + rate + ' كجم/أسبوع)'; }
    else if (rate > 0.5) { base.verdict = 'too_fast'; base.verdict_label = 'زيادة سريعة (' + rate + ' كجم/أسبوع) — أغلبها دهون'; addCal(-200, 'الزيادة أسرع من المطلوب: قلل السعرات 200 سعرة وركّز على البروتين والتمارين.'); }
    else if (rate < 0) { base.verdict = 'regressing'; base.verdict_label = 'بيتراجع — الوزن بينزل بدل ما يزيد'; addCal(300, 'الوزن بينزل رغم هدف الزيادة: زوّد السعرات 300 سعرة وراجع الشهية والأدوية.'); }
    else { base.verdict = 'plateau'; base.verdict_label = 'ثابت — مفيش زيادة'; addCal(200, 'ثبات رغم هدف الزيادة: زوّد السعرات 200 سعرة وراجع البروتين اليومي.'); }
  } else { // maintain
    if (Math.abs(rate) <= 0.3) { base.verdict = 'progressing'; base.verdict_label = 'بيتقدم — الوزن ثابت في الحدود المطلوبة'; }
    else if (rate < -0.3) { base.verdict = 'regressing'; base.verdict_label = 'الوزن بينزل (' + Math.abs(rate) + ' كجم/أسبوع) رغم هدف الثبات'; addCal(200, 'الوزن بينزل رغم هدف الثبات: زوّد السعرات 200 سعرة.'); }
    else { base.verdict = 'regressing'; base.verdict_label = 'الوزن بيزيد (' + rate + ' كجم/أسبوع) رغم هدف الثبات'; addCal(-200, 'الوزن بيزيد رغم هدف الثبات: قلل السعرات 200 سعرة.'); }
  }
  if (sleepAvg != null && sleepAvg < 6) recs.push({ type: 'sleep', text: 'متوسط النوم ' + sleepAvg + ' ساعات فقط — قلة النوم بتعطّل نزول الوزن وتزود الجوع. هدف: 7–8 ساعات.' });
  if (client.activity === 'low' && (base.verdict === 'plateau' || base.verdict === 'regressing')) recs.push({ type: 'activity', text: 'مستوى النشاط منخفض — أضف مشي 30 دقيقة يوميًا (5 أيام في الأسبوع) قبل تقليل السعرات أكثر.' });
  if (base.waist_change != null && base.waist_change < 0 && base.verdict === 'plateau') recs.push({ type: 'waist', text: 'رغم ثبات الوزن، محيط الخصر قل ' + Math.abs(base.waist_change) + ' سم — ده تحسّن حقيقي (دهون بتتبدل عضلات). وضّح ده للعميل.' });
  base.recommendations = recs;
  return base;
}

function nextFriday(fromDate) {
  const d = fromDate ? new Date(fromDate) : new Date();
  const add = (5 - d.getDay() + 7) % 7; // 5 = Friday; 0 if today is Friday
  d.setDate(d.getDate() + add);
  return d.toISOString().slice(0, 10);
}

// ---------- App ----------
const app = express();
app.set('trust proxy', 1);
app.use(express.json({ limit: '5mb' }));
app.use(express.urlencoded({ extended: true }));

// Stateless signed-cookie sessions (same pattern as PharmacyTarget).
const SESSION_COOKIE = 'nt_session';
function sessionKey() {
  return crypto.createHash('sha256')
    .update(String(process.env.SESSION_SECRET || 'change-me-in-production')).digest();
}
function signSession(user) {
  const payload = Buffer.from(JSON.stringify({ ...user, exp: Date.now() + 7 * 24 * 60 * 60 * 1000 })).toString('base64url');
  const sig = crypto.createHmac('sha256', sessionKey()).update(payload).digest('base64url');
  return `${payload}.${sig}`;
}
function verifySession(value) {
  if (!value) return null;
  const parts = value.split('.');
  if (parts.length !== 2) return null;
  const [payload, sig] = parts;
  const expected = crypto.createHmac('sha256', sessionKey()).update(payload).digest('base64url');
  if (sig.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (data.exp < Date.now()) return null;
    return { id: data.id, username: data.username, role: data.role, name: data.name };
  } catch (e) { return null; }
}
function parseCookies(req) {
  const out = {};
  for (const part of String(req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}
app.use((req, res, next) => {
  const user = verifySession(parseCookies(req)[SESSION_COOKIE]);
  req.session = user ? { user } : {};
  req._setSessionUser = (u) => {
    res.setHeader('Set-Cookie', `${SESSION_COOKIE}=${signSession(u)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${7 * 24 * 60 * 60}${process.env.NODE_ENV === 'production' ? '; Secure' : ''}`);
    req.session = { user: u };
  };
  req._clearSession = () => {
    res.setHeader('Set-Cookie', `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${process.env.NODE_ENV === 'production' ? '; Secure' : ''}`);
    req.session = {};
  };
  next();
});
app.use(express.static(path.join(__dirname, 'public')));

// Blob sync: reload a newer snapshot before any API call; persist after mutations.
// Force-sync on every API call (not just mutations): on Vercel a request can land
// on a different instance than the one that wrote, so a read must never trust a
// stale in-memory snapshot (a client added seconds ago must be visible at once).
app.use('/api', async (req, res, next) => {
  if (!blobEnabled) return next();
  try {
    const mutating = ['POST', 'PUT', 'DELETE', 'PATCH'].includes(req.method);
    await syncFromBlob({ force: true });
    if (mutating) {
      const origJson = res.json.bind(res);
      const origSend = res.send.bind(res);
      let done = false;
      const persistOnce = async () => {
        if (done) return;
        done = true;
        try { await persistToBlob(); } catch (e) { console.error('blob persist failed', e); }
      };
      res.json = async function (body) { if (res.statusCode < 400) await persistOnce(); return origJson(body); };
      res.send = async function (body) { if (res.statusCode < 400) await persistOnce(); return origSend(body); };
    }
  } catch (e) { console.error('blob sync failed', e); }
  next();
});

const requireAuth = (req, res, next) => {
  if (!req.session.user) return res.status(401).json({ error: 'غير مسجل الدخول' });
  next();
};
const me = (req) => req.session.user;

// ---------- Auth ----------
app.post('/api/login', (req, res) => {
  const { username, password } = req.body || {};
  if (!username || !password) return res.status(400).json({ error: 'أدخل اليوزر والباسورد' });
  const user = db.prepare('SELECT * FROM users WHERE username=? AND active=1').get(String(username).trim());
  if (!user || !bcrypt.compareSync(String(password), user.password_hash)) {
    return res.status(401).json({ error: 'بيانات الدخول غير صحيحة' });
  }
  req._setSessionUser({ id: user.id, username: user.username, role: user.role, name: user.name });
  audit(user.username, 'login', 'تسجيل دخول');
  res.json({ ok: true, user: req.session.user });
});
app.post('/api/logout', (req, res) => { req._clearSession(); res.json({ ok: true }); });
app.get('/api/me', requireAuth, (req, res) => res.json({ user: me(req) }));
app.get('/api/health', (req, res) => res.json({ ok: true }));

// تغيير الباسورد الخاص بمحمد (من الإعدادات داخل التطبيق).
app.post('/api/users/change-password', requireAuth, (req, res) => {
  const { currentPassword, newPassword } = req.body || {};
  if (!newPassword || newPassword.length < 6) return res.status(400).json({ error: 'الباسورد الجديد لازم 6 حروف على الأقل' });
  const user = db.prepare('SELECT * FROM users WHERE id=?').get(me(req).id);
  if (!user || !bcrypt.compareSync(String(currentPassword || ''), user.password_hash)) {
    return res.status(401).json({ error: 'الباسورد الحالي غير صحيح' });
  }
  db.prepare('UPDATE users SET password_hash=? WHERE id=?').run(bcrypt.hashSync(String(newPassword), 10), user.id);
  audit(me(req).username, 'change_password', 'تغيير الباسورد');
  res.json({ ok: true });
});

// ---------- Diets library ----------
app.get('/api/diets', requireAuth, (req, res) => res.json(DIETS));
app.get('/api/diets/:id', requireAuth, (req, res) => {
  const d = dietById(req.params.id);
  if (!d) return res.status(404).json({ error: 'النظام غير موجود' });
  res.json(d);
});

// ---------- Clients ----------
function clientRow(c) {
  return { ...c, conditions: parseConditions(c) };
}
function getClient(id) {
  const row = db.prepare('SELECT * FROM clients WHERE id=? AND active=1').get(Number(id));
  return row ? clientRow(row) : null;
}
function clientCheckins(id) {
  return db.prepare('SELECT * FROM checkins WHERE client_id=? ORDER BY date ASC').all(Number(id));
}
function clientPlans(id) {
  return db.prepare('SELECT * FROM plans WHERE client_id=? ORDER BY version DESC').all(Number(id));
}

app.get('/api/clients', requireAuth, (req, res) => {
  const rows = db.prepare('SELECT * FROM clients WHERE active=1 ORDER BY name').all().map(clientRow);
  const out = rows.map(c => {
    const analysis = analyzeClient(c, clientCheckins(c.id));
    return { ...c, bmi: bmiOf(c.weight_kg, c.height_cm), analysis };
  });
  res.json(out);
});

app.post('/api/clients', requireAuth, (req, res) => {
  const b = req.body || {};
  if (!b.name) return res.status(400).json({ error: 'اسم العميل مطلوب' });
  const conds = Array.isArray(b.conditions) ? b.conditions : [];
  const r = db.prepare(`INSERT INTO clients
    (name, phone, age, sex, height_cm, weight_kg, target_weight_kg, waist_cm, conditions, medications, allergies, goal, activity, diet_id, calories, notes)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(String(b.name).trim(), String(b.phone || '').trim(),
      b.age ? Number(b.age) : null, b.sex === 'female' ? 'female' : 'male',
      b.height_cm ? Number(b.height_cm) : null, b.weight_kg ? Number(b.weight_kg) : null,
      b.target_weight_kg ? Number(b.target_weight_kg) : null, b.waist_cm ? Number(b.waist_cm) : null,
      JSON.stringify(conds), String(b.medications || '').trim(), String(b.allergies || '').trim(),
      ['lose', 'maintain', 'gain'].includes(b.goal) ? b.goal : 'lose',
      ['low', 'moderate', 'high'].includes(b.activity) ? b.activity : 'low',
      String(b.diet_id || ''), b.calories ? Number(b.calories) : null, String(b.notes || '').trim());
  const client = getClient(r.lastInsertRowid);
  // أول نسخة من الخطة (v1) من البيانات المدخلة.
  if (client.diet_id || client.calories) {
    db.prepare('INSERT INTO plans (client_id, version, diet_id, calories, note) VALUES (?, 1, ?, ?, ?)')
      .run(client.id, client.diet_id || '', client.calories || null, 'الخطة الأولى');
  }
  audit(me(req).username, 'add_client', `إضافة عميل ${client.name}`);
  res.json({ ok: true, id: client.id, recommendation: recommendDiet(client) });
});

app.get('/api/clients/:id', requireAuth, (req, res) => {
  const client = getClient(req.params.id);
  if (!client) return res.status(404).json({ error: 'العميل غير موجود' });
  const checkins = clientCheckins(client.id);
  res.json({
    client, checkins, plans: clientPlans(client.id),
    bmi: bmiOf(client.weight_kg, client.height_cm),
    recommendation: recommendDiet(client),
    analysis: analyzeClient(client, checkins),
    next_friday: nextFriday(),
  });
});

app.put('/api/clients/:id', requireAuth, (req, res) => {
  const client = getClient(req.params.id);
  if (!client) return res.status(404).json({ error: 'العميل غير موجود' });
  const b = req.body || {};
  const conds = Array.isArray(b.conditions) ? b.conditions : parseConditions(client);
  db.prepare(`UPDATE clients SET name=?, phone=?, age=?, sex=?, height_cm=?, weight_kg=?, target_weight_kg=?,
    waist_cm=?, conditions=?, medications=?, allergies=?, goal=?, activity=?, diet_id=?, calories=?, notes=?, updated_at=datetime('now')
    WHERE id=?`)
    .run(String(b.name ?? client.name).trim(), String(b.phone ?? client.phone).trim(),
      b.age !== undefined ? (b.age ? Number(b.age) : null) : client.age,
      b.sex ? (b.sex === 'female' ? 'female' : 'male') : client.sex,
      b.height_cm !== undefined ? (b.height_cm ? Number(b.height_cm) : null) : client.height_cm,
      b.weight_kg !== undefined ? (b.weight_kg ? Number(b.weight_kg) : null) : client.weight_kg,
      b.target_weight_kg !== undefined ? (b.target_weight_kg ? Number(b.target_weight_kg) : null) : client.target_weight_kg,
      b.waist_cm !== undefined ? (b.waist_cm ? Number(b.waist_cm) : null) : client.waist_cm,
      JSON.stringify(conds), String(b.medications ?? client.medications).trim(),
      String(b.allergies ?? client.allergies).trim(),
      b.goal ? (['lose', 'maintain', 'gain'].includes(b.goal) ? b.goal : client.goal) : client.goal,
      b.activity ? (['low', 'moderate', 'high'].includes(b.activity) ? b.activity : client.activity) : client.activity,
      b.diet_id !== undefined ? String(b.diet_id) : client.diet_id,
      b.calories !== undefined ? (b.calories ? Number(b.calories) : null) : client.calories,
      String(b.notes ?? client.notes).trim(), client.id);
  audit(me(req).username, 'update_client', `تعديل بيانات ${client.name}`);
  const updated = getClient(client.id);
  res.json({ ok: true, client: updated, recommendation: recommendDiet(updated) });
});

app.delete('/api/clients/:id', requireAuth, (req, res) => {
  const client = getClient(req.params.id);
  if (!client) return res.status(404).json({ error: 'العميل غير موجود' });
  db.prepare('UPDATE clients SET active=0 WHERE id=?').run(client.id);
  audit(me(req).username, 'delete_client', `حذف عميل ${client.name}`);
  res.json({ ok: true });
});

// الترشيح التلقائي لعميل محدد (من غير تعديل).
app.get('/api/clients/:id/recommendation', requireAuth, (req, res) => {
  const client = getClient(req.params.id);
  if (!client) return res.status(404).json({ error: 'العميل غير موجود' });
  res.json(recommendDiet(client));
});

// ---------- Checkins (المتابعة الأسبوعية) ----------
app.post('/api/clients/:id/checkins', requireAuth, (req, res) => {
  const client = getClient(req.params.id);
  if (!client) return res.status(404).json({ error: 'العميل غير موجود' });
  const b = req.body || {};
  if (!b.date || !b.weight_kg) return res.status(400).json({ error: 'التاريخ والوزن مطلوبان' });
  const r = db.prepare('INSERT INTO checkins (client_id, date, weight_kg, waist_cm, adherence, sleep_hours, notes) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(client.id, String(b.date), Number(b.weight_kg),
      b.waist_cm ? Number(b.waist_cm) : null,
      b.adherence !== undefined ? Math.max(0, Math.min(100, Number(b.adherence) || 0)) : 0,
      b.sleep_hours ? Number(b.sleep_hours) : null, String(b.notes || '').trim());
  audit(me(req).username, 'add_checkin', `متابعة ${client.name} بتاريخ ${b.date}`);
  res.json({ ok: true, id: r.lastInsertRowid, analysis: analyzeClient(client, clientCheckins(client.id)) });
});

app.delete('/api/checkins/:id', requireAuth, (req, res) => {
  const row = db.prepare('SELECT * FROM checkins WHERE id=?').get(Number(req.params.id));
  if (!row) return res.status(404).json({ error: 'المتابعة غير موجودة' });
  db.prepare('DELETE FROM checkins WHERE id=?').run(row.id);
  res.json({ ok: true });
});

// ---------- Apply adjustment (تطبيق التعديل بضغطة واحدة) ----------
app.post('/api/clients/:id/apply-adjustment', requireAuth, (req, res) => {
  const client = getClient(req.params.id);
  if (!client) return res.status(404).json({ error: 'العميل غير موجود' });
  const b = req.body || {};
  const delta = Number(b.calorie_delta) || 0;
  const dietId = b.diet_id ? String(b.diet_id) : client.diet_id;
  if (dietId && !dietById(dietId)) return res.status(400).json({ error: 'النظام غير موجود' });
  const newCalories = (b.calories !== undefined && b.calories !== null && Number(b.calories) > 0)
    ? Number(b.calories)
    : (client.calories || suggestedCalories(client) || 0) + delta;
  // Never store 0/null calories: a client without weight/height/age has no
  // computable target, and 0 would print as "0 سعرة/يوم" on the diet sheet.
  const finalCalories = newCalories > 0 ? newCalories : (client.calories || null);
  const maxVersion = db.prepare('SELECT COALESCE(MAX(version),0) v FROM plans WHERE client_id=?').get(client.id).v;
  db.prepare('UPDATE plans SET active=0 WHERE client_id=?').run(client.id);
  db.prepare('INSERT INTO plans (client_id, version, diet_id, calories, note) VALUES (?, ?, ?, ?, ?)')
    .run(client.id, maxVersion + 1, dietId, finalCalories,
      String(b.note || '') || (delta !== 0 ? `تعديل السعرات ${delta > 0 ? '+' : ''}${delta} سعرة` : 'تعديل الخطة'));
  db.prepare('UPDATE clients SET diet_id=?, calories=?, updated_at=datetime(\'now\') WHERE id=?')
    .run(dietId, finalCalories, client.id);
  audit(me(req).username, 'apply_adjustment', `تعديل خطة ${client.name}: سعرات ${finalCalories} (${dietId})`);
  const updated = getClient(client.id);
  res.json({ ok: true, client: updated, plans: clientPlans(client.id) });
});

// ---------- Friday board ----------
app.get('/api/friday', requireAuth, (req, res) => {
  const friday = nextFriday();
  const rows = db.prepare('SELECT * FROM clients WHERE active=1 ORDER BY name').all().map(clientRow);
  const today = new Date().toISOString().slice(0, 10);
  const clients = rows.map(c => {
    const checkins = clientCheckins(c.id);
    const last = checkins[checkins.length - 1];
    const daysSince = last ? Math.max(0, Math.round((new Date(today) - new Date(last.date)) / 86400000)) : null;
    const due = !last || daysSince >= 7;
    return {
      id: c.id, name: c.name, phone: c.phone, goal: c.goal,
      diet_id: c.diet_id, diet_name: dietById(c.diet_id)?.name || '—',
      last_checkin: last ? last.date : null, days_since: daysSince, due,
      analysis: analyzeClient(c, checkins),
    };
  });
  res.json({
    next_friday: friday, today,
    total: rows.length, due_count: clients.filter(x => x.due).length,
    progressing: clients.filter(x => x.analysis.verdict === 'progressing').length,
    plateau: clients.filter(x => x.analysis.verdict === 'plateau').length,
    regressing: clients.filter(x => x.analysis.verdict === 'regressing').length,
    clients,
  });
});

// ---------- Backup ----------
app.get('/api/backup', requireAuth, (req, res) => {
  res.setHeader('Content-Type', 'application/octet-stream');
  res.setHeader('Content-Disposition', 'attachment; filename="nutrition-backup.db"');
  res.send(fs.readFileSync(DB_PATH));
});

// ---------- SPA fallback ----------
app.get('*', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

if (require.main === module) {
  app.listen(PORT, () => {
    console.log(`Nutrition Follow-up running on http://localhost:${PORT}`);
    console.log(`Database: ${DB_PATH}`);
    if (blobEnabled) console.log('Blob persistence: enabled (private store, encrypted snapshot)');
  });
}

module.exports = app;
