const express = require('express');
const session = require('express-session');
const http = require('http');
const { Server } = require('socket.io');
const fs = require('fs');
const path = require('path');
const bcrypt = require('bcryptjs');
const multer = require('multer');
const webpush = require('web-push');
const { v4: uuidv4 } = require('uuid');

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: true, credentials: true } });

const PORT = process.env.PORT || 3000;
const SESSION_SECRET = process.env.SESSION_SECRET || 'buddha-chat-dev-secret';
const BASE_URL = process.env.BASE_URL || '';

const ROOT = __dirname;
const DATA_DIR = path.join(ROOT, 'data');
const UPLOAD_DIR = path.join(ROOT, 'uploads');
const DB_FILE = path.join(DATA_DIR, 'db.json');
const VAPID_FILE = path.join(DATA_DIR, 'vapid.json');

fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

function defaultDb() {
  return { users: [], chats: [], messages: [], subscriptions: [] };
}
function loadDb() {
  if (!fs.existsSync(DB_FILE)) {
    const db = defaultDb();
    fs.writeFileSync(DB_FILE, JSON.stringify(db, null, 2), 'utf8');
    return db;
  }
  return JSON.parse(fs.readFileSync(DB_FILE, 'utf8'));
}
function saveDb(db) {
  fs.writeFileSync(DB_FILE, JSON.stringify(db, null, 2), 'utf8');
}
function ensureAdmin() {
  const db = loadDb();
  if (!db.users.find(u => u.username.toLowerCase() === 'buddha')) {
    db.users.push({
      id: uuidv4(),
      username: 'Buddha',
      email: 'admin@buddhachat.local',
      passwordHash: bcrypt.hashSync('61', 10),
      createdAt: Date.now(),
      isAdmin: true
    });
    saveDb(db);
  }
}
function getVapid() {
  if (process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY) {
    return { publicKey: process.env.VAPID_PUBLIC_KEY, privateKey: process.env.VAPID_PRIVATE_KEY };
  }
  if (fs.existsSync(VAPID_FILE)) return JSON.parse(fs.readFileSync(VAPID_FILE, 'utf8'));
  const keys = webpush.generateVAPIDKeys();
  fs.writeFileSync(VAPID_FILE, JSON.stringify(keys, null, 2), 'utf8');
  return keys;
}
ensureAdmin();
const vapid = getVapid();
webpush.setVapidDetails('mailto:buddhachat@example.com', vapid.publicKey, vapid.privateKey);

const upload = multer({ dest: UPLOAD_DIR, limits: { fileSize: 20 * 1024 * 1024 } });

app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true }));
app.set('trust proxy', 1);
app.use(session({
  secret: SESSION_SECRET,
  resave: false,
  saveUninitialized: false,
  cookie: { sameSite: 'lax', httpOnly: true, secure: false, maxAge: 1000 * 60 * 60 * 24 * 30 }
}));
app.use('/uploads', express.static(UPLOAD_DIR));
app.use(express.static(path.join(ROOT, 'public')));

function auth(req, res, next) {
  if (!req.session.userId) return res.status(401).json({ error: 'AUTH_REQUIRED' });
  next();
}
function safeUser(u) { return { id: u.id, username: u.username, email: u.email || '', isAdmin: !!u.isAdmin }; }
function getCurrentUser(req) { const db = loadDb(); return db.users.find(u => u.id === req.session.userId) || null; }
function getChatTitle(chat, meId, db) {
  if (chat.type === 'direct') {
    const otherId = chat.members.find(id => id !== meId);
    const other = db.users.find(u => u.id === otherId);
    return other ? other.username : 'Чат';
  }
  return chat.title || 'Чат';
}
function getOrCreateDirectChat(db, a, b) {
  let chat = db.chats.find(c => c.type === 'direct' && c.members.length === 2 && c.members.includes(a) && c.members.includes(b));
  if (!chat) {
    chat = { id: uuidv4(), type: 'direct', members: [a, b], createdAt: Date.now(), updatedAt: Date.now() };
    db.chats.unshift(chat);
  }
  return chat;
}
function publicMessage(m, meId, db) {
  const sender = db.users.find(u => u.id === m.userId);
  return {
    id: m.id,
    text: m.text,
    createdAt: m.createdAt,
    username: sender ? sender.username : 'Unknown',
    mine: m.userId === meId,
    file: m.file || null
  };
}
async function sendPushToUser(userId, payload) {
  const db = loadDb();
  const list = db.subscriptions.filter(x => x.userId === userId);
  const kept = [];
  for (const entry of list) {
    try {
      await webpush.sendNotification(entry.subscription, JSON.stringify(payload));
      kept.push(entry);
    } catch (e) {
      // drop invalid subscription
    }
  }
  db.subscriptions = db.subscriptions.filter(x => x.userId !== userId).concat(kept);
  saveDb(db);
}

app.get('/api/health', (_, res) => res.json({ ok: true }));
app.get('/api/me', (req, res) => {
  const user = getCurrentUser(req);
  res.json({ ok: !!user, user: user ? safeUser(user) : null });
});
app.get('/api/push/public-key', (_, res) => res.json({ publicKey: vapid.publicKey }));

app.post('/api/register', async (req, res) => {
  const { email = '', username = '', password = '' } = req.body;
  const uname = String(username).trim();
  const pass = String(password);
  if (!uname || !pass) return res.status(400).json({ error: 'Заполни username и пароль' });
  if (uname.length < 3 || uname.length > 24) return res.status(400).json({ error: 'Username: от 3 до 24 символов' });
  if (!/^[a-zA-Z0-9_]+$/.test(uname)) return res.status(400).json({ error: 'Username: только латиница, цифры и _' });
  if (pass.length < 4) return res.status(400).json({ error: 'Пароль слишком короткий' });
  const db = loadDb();
  if (db.users.some(u => u.username.toLowerCase() === uname.toLowerCase())) return res.status(400).json({ error: 'Такой username уже занят' });
  const user = { id: uuidv4(), username: uname, email: String(email).trim(), passwordHash: await bcrypt.hash(pass, 10), createdAt: Date.now(), isAdmin: false };
  db.users.push(user); saveDb(db); req.session.userId = user.id;
  res.json({ ok: true, user: safeUser(user) });
});

app.post('/api/login', async (req, res) => {
  const { username = '', password = '' } = req.body;
  const db = loadDb();
  const user = db.users.find(u => u.username.toLowerCase() === String(username).trim().toLowerCase());
  if (!user) return res.status(400).json({ error: 'Неверный логин или пароль' });
  const ok = await bcrypt.compare(String(password), user.passwordHash);
  if (!ok) return res.status(400).json({ error: 'Неверный логин или пароль' });
  req.session.userId = user.id;
  res.json({ ok: true, user: safeUser(user) });
});

app.post('/api/logout', auth, (req, res) => req.session.destroy(() => res.json({ ok: true })));

app.get('/api/users/search', auth, (req, res) => {
  const q = String(req.query.q || '').trim().toLowerCase();
  const db = loadDb();
  const me = req.session.userId;
  const users = db.users.filter(u => u.id !== me).filter(u => !q || u.username.toLowerCase().startsWith(q)).slice(0, 20).map(safeUser);
  res.json({ ok: true, users });
});

app.post('/api/chats/open', auth, (req, res) => {
  const db = loadDb();
  const target = db.users.find(u => u.username.toLowerCase() === String(req.body.username || '').trim().toLowerCase());
  if (!target) return res.status(404).json({ error: 'Пользователь не найден' });
  if (target.id === req.session.userId) return res.status(400).json({ error: 'Нельзя писать самому себе' });
  const chat = getOrCreateDirectChat(db, req.session.userId, target.id);
  saveDb(db);
  res.json({ ok: true, chatId: chat.id, target: safeUser(target) });
});

app.get('/api/chats', auth, (req, res) => {
  const db = loadDb();
  const myId = req.session.userId;
  const chats = db.chats.filter(c => c.members.includes(myId)).map(c => {
    const last = db.messages.filter(m => m.chatId === c.id).sort((a, b) => b.createdAt - a.createdAt)[0] || null;
    const otherId = c.members.find(id => id !== myId);
    const other = db.users.find(u => u.id === otherId);
    return {
      id: c.id,
      type: c.type,
      title: getChatTitle(c, myId, db),
      peer: other ? safeUser(other) : null,
      updatedAt: last ? last.createdAt : c.updatedAt,
      lastMessage: last ? (last.text || (last.file ? 'Файл' : 'Сообщение')) : ''
    };
  }).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  res.json({ ok: true, chats });
});

app.get('/api/chats/:chatId/messages', auth, (req, res) => {
  const db = loadDb();
  const chat = db.chats.find(c => c.id === req.params.chatId && c.members.includes(req.session.userId));
  if (!chat) return res.status(404).json({ error: 'Чат не найден' });
  const since = Number(req.query.since || 0);
  const messages = db.messages.filter(m => m.chatId === chat.id && m.createdAt > since).sort((a, b) => a.createdAt - b.createdAt).map(m => publicMessage(m, req.session.userId, db));
  res.json({ ok: true, messages });
});

app.post('/api/chats/:chatId/messages', auth, upload.single('file'), async (req, res) => {
  const db = loadDb();
  const chat = db.chats.find(c => c.id === req.params.chatId && c.members.includes(req.session.userId));
  if (!chat) return res.status(404).json({ error: 'Чат не найден' });
  const text = String(req.body.text || '').trim();
  let file = null;
  if (req.file) {
    const ext = path.extname(req.file.originalname || '');
    const name = req.file.filename + ext;
    fs.renameSync(req.file.path, path.join(UPLOAD_DIR, name));
    file = { url: '/uploads/' + name, name: req.file.originalname, type: req.file.mimetype };
  }
  if (!text && !file) return res.status(400).json({ error: 'Пустое сообщение' });
  const msg = { id: uuidv4(), chatId: chat.id, userId: req.session.userId, text, file, createdAt: Date.now() };
  db.messages.push(msg);
  chat.updatedAt = msg.createdAt;
  saveDb(db);
  io.to(chat.id).emit('message:new', { chatId: chat.id, message: publicMessage(msg, req.session.userId, db) });
  const recipientIds = chat.members.filter(id => id !== req.session.userId);
  recipientIds.forEach(id => io.to(`user:${id}`).emit('chat:refresh', { chatId: chat.id }));
  const sender = db.users.find(u => u.id === req.session.userId);
  for (const id of recipientIds) {
    await sendPushToUser(id, {
      title: 'Buddha Chat',
      body: `${sender ? sender.username : 'Кто-то'}: ${text || (file ? 'Файл' : 'Новое сообщение')}`,
      url: BASE_URL || '/',
      icon: '/icons/icon-192.png',
      badge: '/icons/icon-192.png'
    });
  }
  res.json({ ok: true, message: publicMessage(msg, req.session.userId, db) });
});

app.delete('/api/messages/:id', auth, (req, res) => {
  const db = loadDb();
  const msg = db.messages.find(m => m.id === req.params.id);
  if (!msg) return res.status(404).json({ error: 'Сообщение не найдено' });
  const chat = db.chats.find(c => c.id === msg.chatId && c.members.includes(req.session.userId));
  if (!chat || msg.userId !== req.session.userId) return res.status(403).json({ error: 'Нет доступа' });
  db.messages = db.messages.filter(m => m.id !== msg.id);
  saveDb(db);
  io.to(chat.id).emit('message:deleted', { chatId: chat.id, messageId: msg.id });
  res.json({ ok: true });
});

app.post('/api/push/subscribe', auth, (req, res) => {
  const { subscription, device = '' } = req.body;
  if (!subscription || !subscription.endpoint) return res.status(400).json({ error: 'Подписка не передана' });
  const db = loadDb();
  db.subscriptions = db.subscriptions.filter(s => !(s.userId === req.session.userId && s.subscription && s.subscription.endpoint === subscription.endpoint));
  db.subscriptions.push({ userId: req.session.userId, device, createdAt: Date.now(), subscription });
  saveDb(db);
  res.json({ ok: true });
});

app.post('/api/push/test', auth, async (req, res) => {
  await sendPushToUser(req.session.userId, {
    title: 'Buddha Chat',
    body: 'Тестовое push-уведомление',
    url: BASE_URL || '/',
    icon: '/icons/icon-192.png',
    badge: '/icons/icon-192.png'
  });
  res.json({ ok: true });
});

io.on('connection', socket => {
  socket.on('auth:join', ({ userId }) => {
    socket.join(`user:${userId}`);
    const db = loadDb();
    db.chats.filter(c => c.members.includes(userId)).forEach(c => socket.join(c.id));
  });
  socket.on('call:offer', ({ chatId, targetUserId, offer, caller }) => {
    io.to(`user:${targetUserId}`).emit('call:offer', { chatId, offer, caller });
  });
  socket.on('call:answer', ({ targetUserId, answer }) => {
    io.to(`user:${targetUserId}`).emit('call:answer', { answer });
  });
  socket.on('call:ice-candidate', ({ targetUserId, candidate }) => {
    io.to(`user:${targetUserId}`).emit('call:ice-candidate', { candidate });
  });
  socket.on('call:end', ({ targetUserId }) => {
    io.to(`user:${targetUserId}`).emit('call:end');
  });
});

app.get('*', (_, res) => res.sendFile(path.join(ROOT, 'public', 'index.html')));
server.listen(PORT, () => console.log(`Buddha Chat listening on ${PORT}`));
