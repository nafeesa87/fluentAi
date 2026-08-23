require('dotenv').config();
const express = require('express');
const cors = require('cors');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const swaggerJsdoc = require('swagger-jsdoc');
const swaggerUi = require('swagger-ui-express');

const app = express();
const PORT = process.env.PORT || 3000;

// CORE: FluentAI ka asli AI automation ab n8n workflow ke andar hai.
// Ye webhook URL n8n workflow (n8n/fluentai-core-workflow.json) import
// karne ke baad milta hai. Wahi variety/randomization logic handle
// karta hai taake har generation different aaye.
const N8N_WEBHOOK_URL = process.env.N8N_WEBHOOK_URL;

// Fallback: agar n8n abhi setup nahi hua to seedha Groq call ho jaye
// (development ke liye), lekin production me n8n use karna hai.
const API_KEY = process.env.GROQ_API_KEY;
const MODEL = process.env.GROQ_MODEL || 'openai/gpt-oss-120b';

app.set('trust proxy', 1);
app.use(cors());
app.use(express.json({ limit: '2mb' }));
app.use(express.static(path.join(__dirname, 'public')));

/* =========================================================================
   SWAGGER API DOCS
   ========================================================================= */
const swaggerSpec = swaggerJsdoc({
  definition: {
    openapi: '3.0.0',
    info: {
      title: 'FluentAI API',
      version: '1.0.0',
      description: 'AI English-coaching platform — auth, AI chat (via n8n/Groq), and progress tracking.',
    },
    servers: [{ url: '/' }],
    components: {
      securitySchemes: {
        cookieAuth: { type: 'apiKey', in: 'cookie', name: 'fluentai_session' },
      },
    },
  },
  apis: [__filename],
});
app.use('/api/docs', swaggerUi.serve, swaggerUi.setup(swaggerSpec));

/* =========================================================================
   AUTHENTICATION + PROGRESS TRACKING
   ========================================================================= */

const DATA_DIR = path.join(__dirname, 'data');
const DB_PATH = path.join(DATA_DIR, 'db.json');
if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
if (!fs.existsSync(DB_PATH)) fs.writeFileSync(DB_PATH, JSON.stringify({ users: [], progress: [] }, null, 2));

function loadDB() {
  try { return JSON.parse(fs.readFileSync(DB_PATH, 'utf8')); }
  catch (e) { return { users: [], progress: [] }; }
}
function saveDB(db) {
  fs.writeFileSync(DB_PATH, JSON.stringify(db, null, 2));
}

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return { salt, hash };
}
function verifyPassword(password, salt, hash) {
  const check = crypto.scryptSync(password, salt, 64).toString('hex');
  return crypto.timingSafeEqual(Buffer.from(check, 'hex'), Buffer.from(hash, 'hex'));
}

const sessions = new Map(); // token -> { userId, createdAt }
const SESSION_COOKIE = 'fluentai_session';
const SESSION_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000; // 30 days

function parseCookies(req) {
  const header = req.headers.cookie;
  const out = {};
  if (!header) return out;
  header.split(';').forEach(part => {
    const idx = part.indexOf('=');
    if (idx === -1) return;
    const key = part.slice(0, idx).trim();
    const val = decodeURIComponent(part.slice(idx + 1).trim());
    out[key] = val;
  });
  return out;
}
function setSessionCookie(res, token) {
  const maxAgeSec = Math.floor(SESSION_MAX_AGE_MS / 1000);
  const isProd = process.env.NODE_ENV === 'production' || process.env.RAILWAY_ENVIRONMENT;
  const secureFlag = isProd ? '; Secure' : '';
  res.setHeader('Set-Cookie', `${SESSION_COOKIE}=${token}; HttpOnly; Path=/; Max-Age=${maxAgeSec}; SameSite=Lax${secureFlag}`);
}
function clearSessionCookie(res) {
  res.setHeader('Set-Cookie', `${SESSION_COOKIE}=; HttpOnly; Path=/; Max-Age=0; SameSite=Lax`);
}
function getUserIdFromReq(req) {
  const cookies = parseCookies(req);
  const token = cookies[SESSION_COOKIE];
  if (!token) return null;
  const entry = sessions.get(token);
  if (!entry) return null;
  return entry.userId;
}
function requireAuth(req, res, next) {
  const userId = getUserIdFromReq(req);
  if (!userId) return res.status(401).json({ error: 'Not logged in.' });
  req.userId = userId;
  next();
}

function publicUser(u) {
  return { id: u.id, name: u.name, email: u.email };
}

/**
 * @swagger
 * /api/auth/signup:
 *   post:
 *     summary: Create a new account and start a session
 *     tags: [Auth]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [name, email, password]
 *             properties:
 *               name: { type: string, example: "Nafeesa Khan" }
 *               email: { type: string, example: "nafeesa@example.com" }
 *               password: { type: string, example: "password123" }
 *     responses:
 *       200: { description: Account created, session cookie set }
 *       400: { description: Missing/invalid fields }
 *       409: { description: Email already registered }
 */
app.post('/api/auth/signup', (req, res) => {
  const { name, email, password } = req.body || {};
  if (!name || !email || !password) {
    return res.status(400).json({ error: 'Name, email and password are all required.' });
  }
  if (password.length < 6) {
    return res.status(400).json({ error: 'Password must be at least 6 characters.' });
  }
  const cleanEmail = String(email).trim().toLowerCase();
  const db = loadDB();
  if (db.users.find(u => u.email === cleanEmail)) {
    return res.status(409).json({ error: 'An account with this email already exists.' });
  }
  const { salt, hash } = hashPassword(password);
  const user = {
    id: 'u_' + crypto.randomBytes(8).toString('hex'),
    name: String(name).trim().slice(0, 60),
    email: cleanEmail,
    passwordSalt: salt,
    passwordHash: hash,
    createdAt: new Date().toISOString()
  };
  db.users.push(user);
  saveDB(db);

  const token = crypto.randomBytes(24).toString('hex');
  sessions.set(token, { userId: user.id, createdAt: Date.now() });
  setSessionCookie(res, token);
  res.json({ user: publicUser(user) });
});

/**
 * @swagger
 * /api/auth/login:
 *   post:
 *     summary: Log in with email + password
 *     tags: [Auth]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [email, password]
 *             properties:
 *               email: { type: string, example: "nafeesa@example.com" }
 *               password: { type: string, example: "password123" }
 *     responses:
 *       200: { description: Logged in, session cookie set }
 *       401: { description: Incorrect email or password }
 */
app.post('/api/auth/login', (req, res) => {
  const { email, password } = req.body || {};
  if (!email || !password) return res.status(400).json({ error: 'Email and password are required.' });
  const cleanEmail = String(email).trim().toLowerCase();
  const db = loadDB();
  const user = db.users.find(u => u.email === cleanEmail);
  if (!user || !verifyPassword(password, user.passwordSalt, user.passwordHash)) {
    return res.status(401).json({ error: 'Incorrect email or password.' });
  }
  const token = crypto.randomBytes(24).toString('hex');
  sessions.set(token, { userId: user.id, createdAt: Date.now() });
  setSessionCookie(res, token);
  res.json({ user: publicUser(user) });
});

/**
 * @swagger
 * /api/auth/logout:
 *   post:
 *     summary: End the current session
 *     tags: [Auth]
 *     responses:
 *       200: { description: Logged out }
 */
app.post('/api/auth/logout', (req, res) => {
  const cookies = parseCookies(req);
  const token = cookies[SESSION_COOKIE];
  if (token) sessions.delete(token);
  clearSessionCookie(res);
  res.json({ ok: true });
});

/**
 * @swagger
 * /api/auth/me:
 *   get:
 *     summary: Get the currently logged-in user (if any)
 *     tags: [Auth]
 *     security: [{ cookieAuth: [] }]
 *     responses:
 *       200: { description: "Returns the current user, or null if not logged in" }
 */
app.get('/api/auth/me', (req, res) => {
  const userId = getUserIdFromReq(req);
  if (!userId) return res.json({ user: null });
  const db = loadDB();
  const user = db.users.find(u => u.id === userId);
  if (!user) return res.json({ user: null });
  res.json({ user: publicUser(user) });
});

/**
 * @swagger
 * /api/progress:
 *   post:
 *     summary: Save a practice result
 *     tags: [Progress]
 *     security: [{ cookieAuth: [] }]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [type, score]
 *             properties:
 *               type: { type: string, enum: [essay, quiz, reading_speed, reading_comprehension, confidence] }
 *               score: { type: number, example: 82 }
 *               meta: { type: object, example: { topic: "Tenses" } }
 *     responses:
 *       200: { description: Entry saved }
 *       401: { description: Not logged in }
 */
app.post('/api/progress', requireAuth, (req, res) => {
  const { type, score, meta } = req.body || {};
  const allowedTypes = ['essay', 'quiz', 'reading_speed', 'reading_comprehension', 'confidence'];
  if (!allowedTypes.includes(type) || typeof score !== 'number' || isNaN(score)) {
    return res.status(400).json({ error: 'Invalid progress entry.' });
  }
  const db = loadDB();
  db.progress.push({
    id: 'p_' + crypto.randomBytes(8).toString('hex'),
    userId: req.userId,
    type,
    score,
    meta: meta && typeof meta === 'object' ? meta : {},
    createdAt: new Date().toISOString()
  });
  saveDB(db);
  res.json({ ok: true });
});

/**
 * @swagger
 * /api/progress:
 *   get:
 *     summary: Get the logged-in user's practice history
 *     tags: [Progress]
 *     security: [{ cookieAuth: [] }]
 *     responses:
 *       200: { description: "Returns the list of progress entries" }
 *       401: { description: Not logged in }
 */
app.get('/api/progress', requireAuth, (req, res) => {
  const db = loadDB();
  const entries = db.progress.filter(p => p.userId === req.userId).sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
  res.json({ entries });
});

const RATE_LIMIT_WINDOW_MS = 60 * 1000;
const RATE_LIMIT_MAX = 20;
const rateLimitMap = new Map();

function rateLimiter(req, res, next) {
  const ip = req.headers['x-forwarded-for'] || req.socket.remoteAddress || 'unknown';
  const now = Date.now();
  const entry = rateLimitMap.get(ip) || { count: 0, windowStart: now };

  if (now - entry.windowStart > RATE_LIMIT_WINDOW_MS) {
    entry.count = 0;
    entry.windowStart = now;
  }
  entry.count += 1;
  rateLimitMap.set(ip, entry);

  if (entry.count > RATE_LIMIT_MAX) {
    return res.status(429).json({ error: 'Too many requests. Please wait a bit and try again.' });
  }
  next();
}

setInterval(() => {
  const now = Date.now();
  for (const [ip, entry] of rateLimitMap.entries()) {
    if (now - entry.windowStart > RATE_LIMIT_WINDOW_MS * 2) rateLimitMap.delete(ip);
  }
}, 5 * 60 * 1000);

/**
 * @swagger
 * /api/health:
 *   get:
 *     summary: Health check — shows whether n8n or direct-Groq mode is active
 *     tags: [Health]
 *     responses:
 *       200: { description: Server status }
 */
app.get('/api/health', (req, res) => {
  res.json({
    ok: true,
    mode: N8N_WEBHOOK_URL ? 'n8n (core)' : 'direct-groq (fallback)',
    hasN8nWebhook: Boolean(N8N_WEBHOOK_URL),
    hasApiKey: Boolean(API_KEY),
    model: MODEL
  });
});

/**
 * @swagger
 * /api/chat:
 *   post:
 *     summary: Send a prompt to the AI (via n8n workflow, or direct Groq fallback)
 *     tags: [Chat]
 *     security: [{ cookieAuth: [] }]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [prompt]
 *             properties:
 *               prompt: { type: string, example: "Explain the present perfect tense." }
 *               system: { type: string, example: "You are a helpful English tutor." }
 *               maxTokens: { type: integer, example: 800 }
 *               avoid: { type: array, items: { type: string } }
 *     responses:
 *       200: { description: "Returns the AI's text response" }
 *       401: { description: Not logged in }
 *       429: { description: Rate limit exceeded }
 */
app.post('/api/chat', requireAuth, rateLimiter, async (req, res) => {
  const { prompt, system, maxTokens, avoid, nonce } = req.body || {};
  if (!prompt) {
    return res.status(400).json({ error: 'Missing "prompt" in request body.' });
  }

  if (prompt.length > 6000) {
    return res.status(400).json({ error: 'Prompt is too long (max 6000 characters).' });
  }
  if (system && system.length > 2000) {
    return res.status(400).json({ error: 'System instruction is too long.' });
  }
  const safeMaxTokens = Math.min(Number(maxTokens) || 1000, 1500);

  if (N8N_WEBHOOK_URL) {
    try {
      const n8nRes = await fetch(N8N_WEBHOOK_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prompt, system, maxTokens: safeMaxTokens, avoid, nonce })
      });
      const data = await n8nRes.json();
      if (!n8nRes.ok) {
        return res.status(n8nRes.status).json({ error: data?.error || 'n8n workflow error' });
      }
      if (data?.error) {
        return res.status(502).json({ error: data.error });
      }
      return res.json({ text: data?.text || '' });
    } catch (err) {
      console.error('n8n webhook call failed:', err.message);
      if (!API_KEY) {
        return res.status(502).json({ error: 'Could not reach n8n workflow, and no fallback GROQ_API_KEY is set.' });
      }
    }
  }

  if (!API_KEY) {
    return res.status(500).json({
      error: 'Neither N8N_WEBHOOK_URL nor GROQ_API_KEY is set. Add one to your .env file and restart the server.'
    });
  }

  try {
    const messages = [];
    if (system) messages.push({ role: 'system', content: system });
    messages.push({ role: 'user', content: prompt });

    const response = await fetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${API_KEY}`
      },
      body: JSON.stringify({
        model: MODEL,
        max_tokens: safeMaxTokens,
        temperature: 0.9,
        frequency_penalty: 0.5,
        presence_penalty: 0.5,
        messages
      })
    });

    const data = await response.json();

    if (!response.ok) {
      return res.status(response.status).json({ error: data?.error?.message || 'Groq API error' });
    }

    const text = data?.choices?.[0]?.message?.content || '';
    res.json({ text });
  } catch (err) {
    console.error('API error:', err);
    res.status(500).json({ error: 'Server error calling Groq API.' });
  }
});

app.listen(PORT, () => {
  console.log(`FluentAI server running at http://localhost:${PORT}`);
  console.log(`Mode: ${N8N_WEBHOOK_URL ? 'n8n workflow (core)' : 'direct Groq fallback'}`);
});