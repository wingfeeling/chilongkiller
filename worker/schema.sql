-- Cloudflare D1 資料表
CREATE TABLE IF NOT EXISTS users (
  uid         TEXT PRIMARY KEY,      -- Firebase 使用者 ID
  email       TEXT,
  nickname    TEXT NOT NULL,
  gender      TEXT,                  -- male / female / other
  height_cm   REAL,
  weight_kg   REAL,
  created_at  INTEGER NOT NULL,      -- 毫秒時間戳
  updated_at  INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS runs (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  uid          TEXT NOT NULL,
  course_id    TEXT NOT NULL,
  success      INTEGER NOT NULL,     -- 1 成功 / 0 失敗
  duration_s   REAL,
  distance_m   REAL,
  crouches     INTEGER,
  jumps        INTEGER,
  reaches      INTEGER,              -- 舉手次數（v7 新增）
  climb_m      REAL,
  calories     REAL,
  hearts_left  INTEGER,
  mode         TEXT,                 -- ar / preview / design
  created_at   INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_runs_uid_time ON runs (uid, created_at);
CREATE INDEX IF NOT EXISTS idx_runs_course ON runs (course_id, success, mode, duration_s);

-- 使用者投稿的運動場關卡（v2 新增）
CREATE TABLE IF NOT EXISTS levels (
  id           TEXT PRIMARY KEY,     -- 投稿編號
  uid          TEXT NOT NULL,        -- 投稿者
  author       TEXT,                 -- 投稿者暱稱
  name         TEXT NOT NULL,        -- 關卡名稱
  status       TEXT NOT NULL,        -- pending 審核中 / approved 已通過 / rejected 未通過
  note         TEXT,                 -- 審核備註
  level_json   TEXT NOT NULL,        -- 關卡內容（ar-park-level v2 JSON，含自訂物件）
  created_at   INTEGER NOT NULL,
  reviewed_at  INTEGER,
  reviewer     TEXT
);
CREATE INDEX IF NOT EXISTS idx_levels_status ON levels (status, created_at);
CREATE INDEX IF NOT EXISTS idx_levels_uid ON levels (uid, created_at);

-- 學校帳號（v7 新增；欄位說明見 worker/src/school.js）
CREATE TABLE IF NOT EXISTS schools ( id TEXT PRIMARY KEY, name TEXT NOT NULL, mgr_account TEXT NOT NULL, mgr_pw TEXT, mgr_tv INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL );
CREATE TABLE IF NOT EXISTS students ( uid TEXT PRIMARY KEY, school_id TEXT NOT NULL, student_no TEXT NOT NULL, name TEXT NOT NULL, pw TEXT, tv INTEGER NOT NULL DEFAULT 0, gender TEXT, height_cm REAL, weight_kg REAL, google_uid TEXT, google_email TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, last_login INTEGER );
CREATE UNIQUE INDEX IF NOT EXISTS idx_students_no ON students (school_id, student_no);
CREATE UNIQUE INDEX IF NOT EXISTS idx_students_google ON students (google_uid);
CREATE TABLE IF NOT EXISTS kv ( k TEXT PRIMARY KEY, v TEXT NOT NULL );
CREATE TABLE IF NOT EXISTS login_fail ( k TEXT PRIMARY KEY, n INTEGER NOT NULL, since INTEGER NOT NULL );

-- 場地 QR（現場觀看）
CREATE TABLE IF NOT EXISTS venues ( id TEXT PRIMARY KEY, name TEXT NOT NULL, qr_count INTEGER NOT NULL, qr_size_cm REAL NOT NULL, qr_height_cm REAL NOT NULL, map_json TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL );
