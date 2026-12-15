# ระบบยืม-คืนหนังสือห้องสมุด

Node.js + Express + PostgreSQL (Docker) พร้อมระบบจัดหมวดหมู่ทศนิยมดิวอี้ (DDC)

## ติดตั้งและรัน
```bash
docker compose up -d     # เปิดฐานข้อมูล PostgreSQL
npm install              # ติดตั้งแพ็กเกจ
cp .env.example .env     # ถ้ายังไม่มีไฟล์ .env
npm start                # เริ่มเซิร์ฟเวอร์ แล้วเปิด http://localhost:3000
```

## อัปเกรดจากเวอร์ชันก่อนหน้า (ที่ยังไม่มี DDC)
```bash
docker exec -i library-db psql -U library -d librarydb < db/migration_001_ddc.sql
```
(หรือเริ่มใหม่ทั้งหมดด้วย `docker compose down -v && docker compose up -d`)

## หมวดทศนิยมดิวอี้
| หมวด | หัวข้อ |
|---|---|
| 000 | คอมพิวเตอร์ ความรู้ทั่วไป และบรรณารักษศาสตร์ |
| 100 | ปรัชญาและจิตวิทยา |
| 200 | ศาสนา |
| 300 | สังคมศาสตร์ |
| 400 | ภาษาศาสตร์ |
| 500 | วิทยาศาสตร์ |
| 600 | เทคโนโลยีและวิทยาศาสตร์ประยุกต์ |
| 700 | ศิลปะและนันทนาการ |
| 800 | วรรณคดี |
| 900 | ภูมิศาสตร์และประวัติศาสตร์ |

## API
| Method | Path | หน้าที่ |
|---|---|---|
| GET | `/api/ddc` | หมวดดิวอี้ทั้งหมดพร้อมจำนวนหนังสือ |
| GET | `/api/books?q=&ddc=400` | ค้นหา/กรองหนังสือตามหมวด |
| POST | `/api/books` | เพิ่มหนังสือ (`ddc_class`, `ddc_number` ไม่บังคับ) |
| PATCH | `/api/books/:id/ddc` | จัดหมวดให้หนังสือเดิม |
| GET/POST | `/api/members` | ดู/เพิ่มสมาชิก |
| POST | `/api/borrow` | ยืม (`book_id`, `member_id`) |
| POST | `/api/return` | คืน (`loan_id`) |
| GET | `/api/loans?status=active` | รายการที่ยังไม่คืน |

## แก้ปัญหาที่พบบ่อย
| อาการ | วิธีแก้ |
|---|---|
| `ECONNREFUSED 127.0.0.1:5432` | ฐานข้อมูลยังไม่เปิด: เปิด Docker Desktop (รอจนขึ้น Engine running) แล้วรัน `docker compose up -d` ในโฟลเดอร์ที่มี `docker-compose.yml` จากนั้นรัน `npm start` ใหม่ |docker compose up -d
| ตรวจว่าฐานข้อมูลรันอยู่ไหม | `docker ps` ต้องเห็น `library-db` |
| พอร์ต 5432 ถูกใช้แล้ว | เปลี่ยน `"5432:5432"` เป็น `"5433:5432"` ใน `docker-compose.yml` และตั้ง `DB_PORT=5433` ใน `.env` |
