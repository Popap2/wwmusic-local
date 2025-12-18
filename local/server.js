const express = require('express');
const sqlite3 = require('sqlite3').verbose();
const path = require('path');
const fs = require('fs');
const multer = require('multer');
const bcrypt = require('bcrypt');

const app = express();
const PORT = process.env.PORT || 3000;

// ====== КОНФИГ ВЛАДЕЛЬЦА / ЛЁГКАЯ ЗАЩИТА ======
const OWNER_EMAILS = ['zilajrik7@gmail.com', 'ilove@you.com']; // Владельцы с админ-правами
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'dev-admin-password';

function isOwner(email) {
  return OWNER_EMAILS.includes(email?.toLowerCase());
}

// чтобы читать JSON из fetch
app.use(express.json());

// Папка для загруженных аудио-файлов
const uploadsDir = path.join(__dirname, 'uploads');
if (!fs.existsSync(uploadsDir)) {
  fs.mkdirSync(uploadsDir, { recursive: true });
}

// Настройка Multer для загрузки файлов
const storage = multer.diskStorage({
  destination: function (req, file, cb) {
    cb(null, uploadsDir);
  },
  filename: function (req, file, cb) {
    const ext = path.extname(file.originalname) || '.mp3';
    const base = path.basename(file.originalname, ext).replace(/[^a-zA-Z0-9_\-]/g, '_');
    cb(null, Date.now() + '_' + base + ext);
  },
});
const upload = multer({ storage });

// раздаём статику и загруженные треки
app.use(express.static(__dirname));
app.use('/uploads', express.static(uploadsDir));

// ====== БД SQLite ======
const db = new sqlite3.Database(path.join(__dirname, 'music.db'));

// Промис-обёртка для SQLite
function dbRun(sql, params = []) {
  return new Promise((resolve, reject) => {
    db.run(sql, params, function(err) {
      if (err) reject(err);
      else resolve({ lastID: this.lastID, changes: this.changes });
    });
  });
}

function dbGet(sql, params = []) {
  return new Promise((resolve, reject) => {
    db.get(sql, params, (err, row) => {
      if (err) reject(err);
      else resolve(row);
    });
  });
}

function dbAll(sql, params = []) {
  return new Promise((resolve, reject) => {
    db.all(sql, params, (err, rows) => {
      if (err) reject(err);
      else resolve(rows);
    });
  });
}

// Инициализация БД
db.serialize(() => {
  db.run(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      email TEXT UNIQUE NOT NULL,
      password TEXT NOT NULL,
      likes TEXT DEFAULT '[]',
      playlists TEXT DEFAULT '[]'
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS tracks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL,
      artist TEXT,
      url TEXT NOT NULL
    )
  `);
});

// ====== ВСПОМОГАТЕЛЬНАЯ ПРОВЕРКА ВЛАДЕЛЬЦА ======
function requireOwner(req, res, next) {
  const adminPassword = req.body.adminPassword || (req.headers['x-admin-password'] || '');
  if (!adminPassword || adminPassword !== ADMIN_PASSWORD) {
    return res.status(403).json({ error: 'Нет прав. Неверный admin-пароль.' });
  }
  next();
}

// ====== API АККАУНТЫ (SQLite) ======
app.post('/api/register', async (req, res) => {
  const { email, password } = req.body;
  if (!email || !password) return res.status(400).json({ error: 'email и пароль обязательны' });

  try {
    const lowered = email.toLowerCase();
    const saltRounds = 10;
    const hashedPassword = await bcrypt.hash(password, saltRounds);
    
    const result = await dbRun(
      'INSERT INTO users (email, password, likes, playlists) VALUES (?,?,?,?)',
      [lowered, hashedPassword, '[]', '[]']
    );
    res.json({
      id: result.lastID,
      email: lowered,
      likes: [],
      playlists: []
    });
  } catch (err) {
    if (err.code === 'SQLITE_CONSTRAINT') {
      return res.status(409).json({ error: 'Пользователь уже существует' });
    }
    console.error('DB error (POST /api/register):', err);
    res.status(500).json({ error: 'Ошибка БД: ' + err.message });
  }
});

app.post('/api/login', async (req, res) => {
  const { email, password } = req.body;
  try {
    const lowered = email.toLowerCase();
    const user = await dbGet(
      'SELECT id, email, password, likes, playlists FROM users WHERE email = ?',
      [lowered]
    );
    if (!user) {
      return res.status(401).json({ error: 'Неверный email или пароль' });
    }
    
    const passwordMatch = await bcrypt.compare(password, user.password);
    if (!passwordMatch) {
      return res.status(401).json({ error: 'Неверный email или пароль' });
    }
    
    res.json({
      id: user.id,
      email: user.email,
      likes: JSON.parse(user.likes || '[]'),
      playlists: JSON.parse(user.playlists || '[]')
    });
  } catch (err) {
    console.error('DB error (POST /api/login):', err);
    res.status(500).json({ error: 'Ошибка БД: ' + err.message });
  }
});

app.get('/api/user/:id', async (req, res) => {
  const userId = parseInt(req.params.id, 10);
  if (!userId) return res.status(400).json({ error: 'id обязателен' });

  try {
    const user = await dbGet(
      'SELECT id, email, likes, playlists FROM users WHERE id = ?',
      [userId]
    );
    if (!user) {
      return res.status(404).json({ error: 'Пользователь не найден' });
    }
    res.json({
      id: user.id,
      email: user.email,
      likes: JSON.parse(user.likes || '[]'),
      playlists: JSON.parse(user.playlists || '[]')
    });
  } catch (err) {
    console.error('DB error (GET /api/user/:id):', err);
    res.status(500).json({ error: 'Ошибка БД: ' + err.message });
  }
});

app.put('/api/user/:id/likes', async (req, res) => {
  const userId = parseInt(req.params.id, 10);
  const { likes } = req.body;
  if (!userId) return res.status(400).json({ error: 'id обязателен' });
  if (!Array.isArray(likes)) return res.status(400).json({ error: 'likes должен быть массивом' });

  try {
    await dbRun(
      'UPDATE users SET likes = ? WHERE id = ?',
      [JSON.stringify(likes), userId]
    );
    res.json({ success: true, likes });
  } catch (err) {
    console.error('DB error (PUT /api/user/:id/likes):', err);
    res.status(500).json({ error: 'Ошибка БД: ' + err.message });
  }
});

app.put('/api/user/:id/playlists', async (req, res) => {
  const userId = parseInt(req.params.id, 10);
  const { playlists } = req.body;
  if (!userId) return res.status(400).json({ error: 'id обязателен' });
  if (!Array.isArray(playlists)) return res.status(400).json({ error: 'playlists должен быть массивом' });

  try {
    await dbRun(
      'UPDATE users SET playlists = ? WHERE id = ?',
      [JSON.stringify(playlists), userId]
    );
    res.json({ success: true, playlists });
  } catch (err) {
    console.error('DB error (PUT /api/user/:id/playlists):', err);
    res.status(500).json({ error: 'Ошибка БД: ' + err.message });
  }
});

// ====== API ТРЕКИ (SQLite) ======

app.get('/api/tracks', async (req, res) => {
  try {
    const rows = await dbAll('SELECT id, title, artist, url FROM tracks ORDER BY id DESC');
    res.json(rows);
  } catch (err) {
    console.error('DB error (GET /api/tracks):', err);
    res.status(500).json({ error: 'Ошибка БД: ' + err.message });
  }
});

app.post('/api/tracks', requireOwner, async (req, res) => {
  const { title, artist, url } = req.body;
  if (!title || !url) return res.status(400).json({ error: 'title и url обязательны' });

  try {
    const result = await dbRun(
      'INSERT INTO tracks (title, artist, url) VALUES (?,?,?)',
      [title, artist || null, url]
    );
    res.json({ id: result.lastID, title, artist, url });
  } catch (err) {
    console.error('DB error (POST /api/tracks):', err);
    res.status(500).json({ error: 'Ошибка БД: ' + err.message });
  }
});

app.post('/api/tracks/upload', upload.single('file'), async (req, res) => {
  const adminPassword = req.body.adminPassword;
  if (!adminPassword || adminPassword !== ADMIN_PASSWORD) {
    if (req.file) {
      try {
        fs.unlinkSync(req.file.path);
      } catch (e) {}
    }
    return res.status(403).json({ error: 'Нет прав. Неверный admin-пароль.' });
  }

  const title = (req.body.title || '').trim();
  const artist = (req.body.artist || '').trim();

  if (!title) {
    return res.status(400).json({ error: 'title обязателен' });
  }
  if (!req.file) {
    return res.status(400).json({ error: 'Нужен audio-файл (поле file)' });
  }

  const relativeUrl = '/uploads/' + req.file.filename;

  try {
    const result = await dbRun(
      'INSERT INTO tracks (title, artist, url) VALUES (?,?,?)',
      [title, artist || null, relativeUrl]
    );
    res.json({ id: result.lastID, title, artist, url: relativeUrl });
  } catch (err) {
    console.error('DB error (POST /api/tracks/upload):', err);
    return res.status(500).json({ error: 'Ошибка БД: ' + err.message });
  }
});

app.put('/api/tracks/:id', requireOwner, async (req, res) => {
  const trackId = parseInt(req.params.id, 10);
  const { title, artist } = req.body;

  if (!trackId || !title) {
    return res.status(400).json({ error: 'id и title обязательны' });
  }

  try {
    const result = await dbRun(
      'UPDATE tracks SET title = ?, artist = ? WHERE id = ?',
      [title, artist || null, trackId]
    );
    if (result.changes === 0) {
      return res.status(404).json({ error: 'Трек не найден' });
    }
    res.json({ id: trackId, title, artist });
  } catch (err) {
    console.error('DB error (PUT /api/tracks/:id):', err);
    return res.status(500).json({ error: 'Ошибка БД: ' + err.message });
  }
});

app.delete('/api/tracks/:id', requireOwner, async (req, res) => {
  const trackId = parseInt(req.params.id, 10);
  if (!trackId) return res.status(400).json({ error: 'id обязателен' });

  try {
    const row = await dbGet('SELECT url FROM tracks WHERE id = ?', [trackId]);
    if (!row) return res.status(404).json({ error: 'Трек не найден' });

    const result = await dbRun('DELETE FROM tracks WHERE id = ?', [trackId]);
    if (result.changes === 0) {
      return res.status(404).json({ error: 'Трек не найден' });
    }

    if (row.url && row.url.indexOf('/uploads/') === 0) {
      const filePath = path.join(__dirname, row.url.replace('/uploads/', 'uploads/'));
      fs.unlink(filePath, () => {});
    }

    res.json({ success: true });
  } catch (err) {
    console.error('DB error (DELETE /api/tracks/:id):', err);
    return res.status(500).json({ error: 'Ошибка БД при удалении: ' + err.message });
  }
});

// главная страница
app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'Музыка 3.html'));
});

app.listen(PORT, () => {
  console.log('Server running on http://localhost:' + PORT);
});


