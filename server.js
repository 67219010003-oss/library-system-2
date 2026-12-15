require('dotenv').config();
const express = require('express');
const path = require('path');
const { Pool } = require('pg');

const LOAN_DAYS = 14;        // ยืมได้กี่วัน
const MAX_LOANS = 3;         // ยืมพร้อมกันได้สูงสุดกี่เล่ม
const FINE_PER_DAY = 5;      // ค่าปรับวันละกี่บาท

const pool = new Pool({
  host: process.env.DB_HOST,
  port: process.env.DB_PORT,
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD,
  database: process.env.DB_NAME,
});

pool.on('error', (e) => console.error('DB error:', e.message));

const app = express();
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

const wrap = (fn) => (req, res) =>
  fn(req, res).catch((err) => {
    console.error(err.message || err);
    const code = err.code || (err.errors && err.errors[0] && err.errors[0].code);
    if (code === 'ECONNREFUSED')
      return res.status(503).json({ db_down: true,
        error: 'เชื่อมต่อฐานข้อมูลไม่ได้ กรุณาเปิด Docker Desktop แล้วรัน docker compose up -d' });
    if (err.code === '23505') return res.status(409).json({ error: 'ข้อมูลซ้ำในระบบ (ISBN หรืออีเมล)' });
    res.status(500).json({ error: 'เกิดข้อผิดพลาดในเซิร์ฟเวอร์' });
  });

// ---------- หมวดหมู่ดิวอี้ ----------
app.get('/api/ddc', wrap(async (req, res) => {
  const { rows } = await pool.query(
    `SELECT c.*, COUNT(b.id)::int AS book_count
     FROM ddc_categories c LEFT JOIN books b ON b.ddc_class = c.code
     GROUP BY c.code ORDER BY c.code`);
  res.json(rows);
}));

// ตรวจและจัดรูปแบบหมวดดิวอี้ คืนค่า { ddc_class, ddc_number } หรือ { error }
function parseDdc({ ddc_class, ddc_number }) {
  ddc_class = ddc_class || null;
  ddc_number = (ddc_number || '').trim() || null;
  if (ddc_class && !/^[0-9]00$/.test(ddc_class)) return { error: 'หมวดดิวอี้ไม่ถูกต้อง (ต้องเป็น 000-900)' };
  if (ddc_number && !/^\d{3}(\.\d+)?$/.test(ddc_number)) return { error: 'เลขหมู่ต้องเป็นรูปแบบ 005 หรือ 005.133' };
  if (ddc_number && !ddc_class) ddc_class = ddc_number[0] + '00';
  if (ddc_number && ddc_number[0] !== ddc_class[0]) return { error: 'เลขหมู่ไม่ตรงกับหมวดที่เลือก' };
  return { ddc_class, ddc_number };
}

// ---------- หนังสือ ----------
app.get('/api/books', wrap(async (req, res) => {
  const q = `%${req.query.q || ''}%`;
  const ddc = req.query.ddc || null;
  const { rows } = await pool.query(
    `SELECT b.*, c.name_th AS ddc_name
     FROM books b LEFT JOIN ddc_categories c ON c.code = b.ddc_class
     WHERE (b.title ILIKE $1 OR b.author ILIKE $1)
       AND ($2::text IS NULL OR b.ddc_class = $2)
     ORDER BY b.ddc_class NULLS LAST, b.ddc_number NULLS LAST, b.id`, [q, ddc]);
  res.json(rows);
}));

app.post('/api/books', wrap(async (req, res) => {
  const { title, author, isbn, copies } = req.body;
  if (!title || !author) return res.status(400).json({ error: 'กรุณาใส่ชื่อหนังสือและผู้แต่ง' });
  const d = parseDdc(req.body);
  if (d.error) return res.status(400).json({ error: d.error });
  const n = Math.max(1, parseInt(copies) || 1);
  const { rows } = await pool.query(
    `INSERT INTO books (title, author, isbn, ddc_class, ddc_number, total_copies, available_copies)
     VALUES ($1,$2,$3,$4,$5,$6,$6) RETURNING *`,
    [title, author, isbn || null, d.ddc_class, d.ddc_number, n]);
  res.status(201).json(rows[0]);
}));

// จัดหมวดดิวอี้ให้หนังสือที่มีอยู่แล้ว
app.patch('/api/books/:id/ddc', wrap(async (req, res) => {
  const d = parseDdc(req.body);
  if (d.error) return res.status(400).json({ error: d.error });
  const { rows } = await pool.query(
    'UPDATE books SET ddc_class=$2, ddc_number=$3 WHERE id=$1 RETURNING *',
    [req.params.id, d.ddc_class, d.ddc_number]);
  if (!rows.length) return res.status(404).json({ error: 'ไม่พบหนังสือ' });
  res.json(rows[0]);
}));

app.delete('/api/books/:id', wrap(async (req, res) => {
  const used = await pool.query('SELECT 1 FROM loans WHERE book_id=$1 LIMIT 1', [req.params.id]);
  if (used.rowCount) return res.status(400).json({ error: 'ลบไม่ได้ เพราะมีประวัติการยืมแล้ว' });
  await pool.query('DELETE FROM books WHERE id=$1', [req.params.id]);
  res.json({ ok: true });
}));

// ---------- สมาชิก ----------
app.get('/api/members', wrap(async (req, res) => {
  const { rows } = await pool.query('SELECT * FROM members ORDER BY id');
  res.json(rows);
}));

app.post('/api/members', wrap(async (req, res) => {
  const { name, email } = req.body;
  if (!name) return res.status(400).json({ error: 'กรุณาใส่ชื่อสมาชิก' });
  const { rows } = await pool.query(
    'INSERT INTO members (name, email) VALUES ($1,$2) RETURNING *', [name, email || null]);
  res.status(201).json(rows[0]);
}));

// ---------- ยืม ----------
app.post('/api/borrow', wrap(async (req, res) => {
  const { book_id, member_id } = req.body;
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const active = await client.query(
      'SELECT COUNT(*)::int AS n FROM loans WHERE member_id=$1 AND returned_at IS NULL', [member_id]);
    if (active.rows[0].n >= MAX_LOANS) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: `สมาชิกยืมครบ ${MAX_LOANS} เล่มแล้ว` });
    }

    const upd = await client.query(
      `UPDATE books SET available_copies = available_copies - 1
       WHERE id=$1 AND available_copies > 0 RETURNING id`, [book_id]);
    if (!upd.rowCount) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'หนังสือเล่มนี้ไม่มีเหลือให้ยืม' });
    }

    const loan = await client.query(
      `INSERT INTO loans (book_id, member_id, due_date)
       VALUES ($1,$2, NOW() + ($3 || ' days')::interval) RETURNING *`,
      [book_id, member_id, LOAN_DAYS]);
    await client.query('COMMIT');
    res.status(201).json(loan.rows[0]);
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();
  }
}));

// ---------- คืน ----------
app.post('/api/return', wrap(async (req, res) => {
  const { loan_id } = req.body;
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const found = await client.query(
      'SELECT * FROM loans WHERE id=$1 AND returned_at IS NULL FOR UPDATE', [loan_id]);
    if (!found.rowCount) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'ไม่พบรายการยืมที่ยังไม่คืน' });
    }
    const loan = found.rows[0];
    const lateDays = Math.max(0, Math.ceil((Date.now() - new Date(loan.due_date)) / 86400000));
    const fine = lateDays * FINE_PER_DAY;

    const upd = await client.query(
      'UPDATE loans SET returned_at=NOW(), fine=$2 WHERE id=$1 RETURNING *', [loan_id, fine]);
    await client.query(
      'UPDATE books SET available_copies = available_copies + 1 WHERE id=$1', [loan.book_id]);
    await client.query('COMMIT');
    res.json({ ...upd.rows[0], late_days: lateDays });
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();
  }
}));

// ---------- รายการยืม ----------
app.get('/api/loans', wrap(async (req, res) => {
  const onlyActive = req.query.status === 'active';
  const { rows } = await pool.query(
    `SELECT l.*, b.title, b.ddc_class, b.ddc_number, m.name AS member_name,
            (l.returned_at IS NULL AND l.due_date < NOW()) AS overdue
     FROM loans l
     JOIN books b ON b.id = l.book_id
     JOIN members m ON m.id = l.member_id
     ${onlyActive ? 'WHERE l.returned_at IS NULL' : ''}
     ORDER BY l.id DESC`);
  res.json(rows);
}));

// ---------- สถิติ ----------
app.get('/api/stats', wrap(async (req, res) => {
  const { rows } = await pool.query(`SELECT
    (SELECT COUNT(*)::int FROM books) AS titles,
    (SELECT COALESCE(SUM(available_copies),0)::int FROM books) AS available,
    (SELECT COUNT(*)::int FROM loans WHERE returned_at IS NULL) AS on_loan,
    (SELECT COUNT(*)::int FROM loans WHERE returned_at IS NULL AND due_date < NOW()) AS overdue,
    (SELECT COUNT(*)::int FROM members) AS members`);
  res.json(rows[0]);
}));

const port = process.env.PORT || 3000;
app.listen(port, () => console.log(`Library system running at http://localhost:${port}`));
