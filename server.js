/**
 * ReviewSpark Backend — server.js
 *
 * SETUP:
 *   1. npm install
 *   2. Copy .env.example → .env and fill in your values
 *   3. node server.js
 *
 * API surface:
 *   POST /api/auth/signup                    — create account + start 7-day trial
 *   POST /api/auth/login                     — login, returns JWT
 *   POST /api/send-sms                       — send review request via Twilio
 *   GET  /api/track/:trackId                 — click tracking redirect
 *   GET  /review/:trackId                    — review landing page
 *   POST /api/review/:trackId                — submit star rating
 *   POST /api/webhook/twilio                 — Twilio delivery status callback
 *   GET  /api/customers                      — list customers
 *   POST /api/customers                      — add customer
 *   PATCH /api/customers/:id                 — update customer notes
 *   GET  /api/stats                          — dashboard metrics
 *   POST /api/twilio/test                    — test Twilio credentials
 *   POST /api/stripe/create-checkout-session — Stripe checkout
 *   POST /api/stripe/webhook                 — Stripe billing events
 *   GET  /api/users                          — list team members (admin only)
 *   POST /api/users/invite                   — invite staff member (admin only)
 *   POST /api/automations                    — save automation rule
 *   POST /api/webhook/automation/:userId     — external trigger (Zapier/Make)
 *   POST /api/ai/optimize-message            — AI message variations via OpenAI
 */

require('dotenv').config();
const express      = require('express');
const cors         = require('cors');
const { v4: uuid } = require('uuid');
const twilio       = require('twilio');
const path         = require('path');
const bcrypt       = require('bcryptjs');
const jwt          = require('jsonwebtoken');

const app = express();
app.use(cors());

// Stripe webhook needs raw body — must come before express.json()
app.use('/api/stripe/webhook', express.raw({ type: 'application/json' }));

app.use(express.json());
app.use(express.urlencoded({ extended: false }));
app.use(express.static(path.join(__dirname, 'public')));

const JWT_SECRET = process.env.JWT_SECRET || 'reviewspark-dev-secret-change-in-production';
const PORT       = process.env.PORT || 3001;

// ─── In-memory stores ─────────────────────────────────────────────────────────
// In production, replace with Supabase / Postgres
const users       = [];  // { id, name, email, passwordHash, businessName, role, plan, trialStart, createdAt }
const customers   = [];  // { id, userId, name, phone, status, sentAt, openedAt, reviewedAt, trackId, rating, notes, requestCount, lastSentAt }
const messages    = [];  // { id, customerId, twilioSid, status, sentAt }
const automations = [];  // { id, userId, type, active }
const clicks      = [];  // { trackId, clickedAt }

// ─── Auth middleware ──────────────────────────────────────────────────────────

function requireAuth(req, res, next) {
  const header = req.headers['authorization'];
  if (!header || !header.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Authentication required' });
  }
  try {
    req.user = jwt.verify(header.slice(7), JWT_SECRET);
    next();
  } catch {
    res.status(401).json({ error: 'Invalid or expired token' });
  }
}

function requireAdmin(req, res, next) {
  requireAuth(req, res, () => {
    if (req.user.role !== 'admin') {
      return res.status(403).json({ error: 'Admin access required' });
    }
    next();
  });
}

// Optional auth — attaches user if token present, continues either way
function optionalAuth(req, res, next) {
  const header = req.headers['authorization'];
  if (header && header.startsWith('Bearer ')) {
    try { req.user = jwt.verify(header.slice(7), JWT_SECRET); } catch {}
  }
  next();
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function buildSMSBody({ name, businessName, trackId }) {
  const baseUrl   = process.env.BASE_URL || `http://localhost:${PORT}`;
  const reviewUrl = `${baseUrl}/review/${trackId}`;
  const template  = process.env.SMS_TEMPLATE ||
    `Hi {name}! 👋 Thanks for choosing {business}. Your feedback means everything to us.\n\nLeave us a quick Google review here (takes 30 secs!) ⭐ {reviewLink}\n\nReply STOP to opt out.`;

  return template
    .replace('{name}',       name         || 'there')
    .replace('{business}',   businessName || process.env.BUSINESS_NAME || 'us')
    .replace('{reviewLink}', reviewUrl);
}

function makeToken(user) {
  return jwt.sign(
    { id: user.id, email: user.email, name: user.name, role: user.role, plan: user.plan, trialStart: user.trialStart },
    JWT_SECRET,
    { expiresIn: '30d' }
  );
}

function safeUser(u) {
  const { passwordHash, ...safe } = u;
  return safe;
}

// Smart stop: check if we should send to this customer
function canSendTo(customer) {
  if (customer.status === 'reviewed') return { ok: false, reason: 'Already reviewed' };
  if ((customer.requestCount || 0) >= 3) return { ok: false, reason: 'Max attempts reached' };
  if (customer.lastSentAt) {
    const daysSince = (Date.now() - new Date(customer.lastSentAt)) / 86400000;
    if (daysSince < 30) return { ok: false, reason: '30-day cooldown active' };
  }
  return { ok: true };
}

// ─── AUTH ─────────────────────────────────────────────────────────────────────

app.post('/api/auth/signup', async (req, res) => {
  const { name, email, password, businessName } = req.body;
  if (!name || !email || !password) {
    return res.status(400).json({ error: 'name, email, and password are required' });
  }
  if (password.length < 8) {
    return res.status(400).json({ error: 'Password must be at least 8 characters' });
  }
  if (users.find(u => u.email.toLowerCase() === email.toLowerCase())) {
    return res.status(409).json({ error: 'An account with this email already exists' });
  }

  const passwordHash = await bcrypt.hash(password, 12);
  const user = {
    id:           uuid(),
    name,
    email:        email.toLowerCase(),
    passwordHash,
    businessName: businessName || '',
    role:         'admin',
    plan:         'trial',
    trialStart:   new Date().toISOString(),
    createdAt:    new Date().toISOString(),
  };
  users.push(user);

  const token = makeToken(user);
  res.status(201).json({ token, user: safeUser(user) });
});

app.post('/api/auth/login', async (req, res) => {
  const { email, password } = req.body;
  if (!email || !password) {
    return res.status(400).json({ error: 'email and password are required' });
  }

  const user = users.find(u => u.email === email.toLowerCase());
  if (!user) return res.status(401).json({ error: 'Invalid email or password' });

  const valid = await bcrypt.compare(password, user.passwordHash);
  if (!valid) return res.status(401).json({ error: 'Invalid email or password' });

  const token = makeToken(user);
  res.json({ token, user: safeUser(user) });
});

// ─── STRIPE ───────────────────────────────────────────────────────────────────

app.post('/api/stripe/create-checkout-session', optionalAuth, async (req, res) => {
  const { plan, trial } = req.body;

  // Price IDs — set these in your .env after creating products in Stripe dashboard
  const priceIds = {
    starter: process.env.STRIPE_PRICE_STARTER || 'price_starter_placeholder',
    growth:  process.env.STRIPE_PRICE_GROWTH  || 'price_growth_placeholder',
    pro:     process.env.STRIPE_PRICE_PRO     || 'price_pro_placeholder',
  };

  const priceId = priceIds[plan] || priceIds.growth;

  if (!process.env.STRIPE_SECRET_KEY) {
    return res.status(503).json({ error: 'Stripe is not configured. Add STRIPE_SECRET_KEY to your .env file.' });
  }

  try {
    const stripe = require('stripe')(process.env.STRIPE_SECRET_KEY);
    const baseUrl = process.env.BASE_URL || `http://localhost:${PORT}`;

    const sessionParams = {
      mode:                'subscription',
      payment_method_types: ['card'],
      line_items: [{ price: priceId, quantity: 1 }],
      success_url: `${baseUrl}/?checkout=success`,
      cancel_url:  `${baseUrl}/?checkout=cancelled`,
      metadata: {
        userId: req.user ? req.user.id : 'anonymous',
        plan,
      },
    };

    // 7-day free trial
    if (trial) {
      sessionParams.subscription_data = { trial_period_days: 7 };
    }

    // Pre-fill email if logged in
    if (req.user) {
      sessionParams.customer_email = req.user.email;
    }

    const session = await stripe.checkout.sessions.create(sessionParams);
    res.json({ url: session.url });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/stripe/webhook', (req, res) => {
  const sig    = req.headers['stripe-signature'];
  const secret = process.env.STRIPE_WEBHOOK_SECRET;

  if (!process.env.STRIPE_SECRET_KEY) return res.sendStatus(200);

  let event;
  try {
    const stripe = require('stripe')(process.env.STRIPE_SECRET_KEY);
    event = secret
      ? stripe.webhooks.constructEvent(req.body, sig, secret)
      : JSON.parse(req.body.toString());
  } catch (err) {
    return res.status(400).json({ error: `Webhook error: ${err.message}` });
  }

  switch (event.type) {
    case 'checkout.session.completed': {
      const session = event.data.object;
      const userId  = session.metadata?.userId;
      const plan    = session.metadata?.plan || 'growth';
      const user    = users.find(u => u.id === userId);
      if (user) { user.plan = plan; user.stripeCustomerId = session.customer; }
      break;
    }
    case 'customer.subscription.deleted': {
      const sub  = event.data.object;
      const user = users.find(u => u.stripeCustomerId === sub.customer);
      if (user) user.plan = 'cancelled';
      break;
    }
    case 'invoice.payment_failed': {
      const inv  = event.data.object;
      const user = users.find(u => u.stripeCustomerId === inv.customer);
      if (user) user.paymentFailed = true;
      break;
    }
  }

  res.sendStatus(200);
});

// ─── TWILIO TEST ──────────────────────────────────────────────────────────────

app.post('/api/twilio/test', async (req, res) => {
  const { accountSid, authToken, fromNumber } = req.body;
  try {
    const client  = twilio(accountSid, authToken);
    const account = await client.api.accounts(accountSid).fetch();
    res.json({ ok: true, accountName: account.friendlyName, fromNumber });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
});

// ─── SEND SMS ─────────────────────────────────────────────────────────────────

app.post('/api/send-sms', optionalAuth, async (req, res) => {
  const {
    customerName, customerPhone,
    businessName,
    accountSid, authToken, fromNumber,
    customMessage,
  } = req.body;

  if (!customerName || !customerPhone) {
    return res.status(400).json({ error: 'customerName and customerPhone required' });
  }

  const trackId = uuid();
  const baseUrl = process.env.BASE_URL || `http://localhost:${PORT}`;

  // Check smart stop rules for existing customer
  const existing = customers.find(c => c.phone === customerPhone);
  if (existing) {
    const check = canSendTo(existing);
    if (!check.ok) return res.status(429).json({ error: check.reason });
  }

  const body = customMessage || buildSMSBody({
    name:         customerName,
    businessName: businessName || process.env.BUSINESS_NAME,
    trackId,
  });

  const sid   = accountSid || process.env.TWILIO_ACCOUNT_SID;
  const token = authToken  || process.env.TWILIO_AUTH_TOKEN;
  const from  = fromNumber || process.env.TWILIO_FROM_NUMBER;

  try {
    const client = twilio(sid, token);
    const msg = await client.messages.create({
      body,
      from,
      to:             customerPhone,
      statusCallback: `${baseUrl}/api/webhook/twilio`,
    });

    if (existing) {
      // Update existing customer record
      existing.status       = 'sent';
      existing.sentAt       = new Date().toISOString();
      existing.lastSentAt   = existing.sentAt;
      existing.requestCount = (existing.requestCount || 0) + 1;
      existing.trackId      = trackId;
      messages.push({ id: uuid(), customerId: existing.id, twilioSid: msg.sid, status: msg.status, sentAt: existing.sentAt });
      return res.json({ ok: true, customer: existing, twilioSid: msg.sid });
    }

    const customer = {
      id:           uuid(),
      userId:       req.user ? req.user.id : null,
      name:         customerName,
      phone:        customerPhone,
      status:       'sent',
      sentAt:       new Date().toISOString(),
      lastSentAt:   new Date().toISOString(),
      openedAt:     null,
      reviewedAt:   null,
      rating:       null,
      notes:        '',
      requestCount: 1,
      trackId,
    };
    customers.unshift(customer);
    messages.push({ id: uuid(), customerId: customer.id, twilioSid: msg.sid, status: msg.status, sentAt: customer.sentAt });

    res.json({ ok: true, customer, twilioSid: msg.sid });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─── CLICK TRACKING ───────────────────────────────────────────────────────────

app.get('/api/track/:trackId', (req, res) => {
  const { trackId } = req.params;
  const c = customers.find(x => x.trackId === trackId);
  if (c && !c.openedAt) {
    c.openedAt = new Date().toISOString();
    c.status   = 'opened';
  }
  // Record click
  clicks.push({ trackId, clickedAt: new Date().toISOString() });
  res.redirect(`/review/${trackId}`);
});

// ─── REVIEW LANDING PAGE ──────────────────────────────────────────────────────

app.post('/api/review/:trackId', (req, res) => {
  const { rating } = req.body;
  const c = customers.find(x => x.trackId === req.params.trackId);
  if (!c) return res.status(404).json({ error: 'Not found' });

  c.rating     = Number(rating);
  c.reviewedAt = new Date().toISOString();
  c.status     = 'reviewed';

  const googleLink = process.env.GOOGLE_REVIEW_LINK || '#';
  return res.json({
    ok: true,
    redirect: c.rating === 5 ? googleLink : null,
    message:  c.rating < 5 ? 'Thank you for your feedback!' : null,
  });
});

// ─── TWILIO WEBHOOK ───────────────────────────────────────────────────────────

app.post('/api/webhook/twilio', (req, res) => {
  const { MessageSid, MessageStatus } = req.body;
  const msg = messages.find(m => m.twilioSid === MessageSid);
  if (msg) msg.status = MessageStatus;
  res.sendStatus(204);
});

// ─── CUSTOMERS ────────────────────────────────────────────────────────────────

app.get('/api/customers', optionalAuth, (req, res) => {
  const list = req.user
    ? customers.filter(c => c.userId === req.user.id || !c.userId)
    : customers;
  res.json(list);
});

app.post('/api/customers', optionalAuth, (req, res) => {
  const { name, phone } = req.body;
  const c = {
    id: uuid(), userId: req.user ? req.user.id : null,
    name, phone, status: 'pending',
    sentAt: null, lastSentAt: null, openedAt: null, reviewedAt: null,
    rating: null, notes: '', requestCount: 0, trackId: uuid(),
  };
  customers.unshift(c);
  res.json(c);
});

app.patch('/api/customers/:id', optionalAuth, (req, res) => {
  const c = customers.find(x => x.id === req.params.id);
  if (!c) return res.status(404).json({ error: 'Customer not found' });
  if (req.body.notes !== undefined) c.notes = req.body.notes;
  res.json(c);
});

// ─── STATS ────────────────────────────────────────────────────────────────────

app.get('/api/stats', optionalAuth, (req, res) => {
  const list     = req.user ? customers.filter(c => c.userId === req.user.id || !c.userId) : customers;
  const sent     = list.filter(c => ['sent','opened','reviewed'].includes(c.status)).length;
  const opened   = list.filter(c => c.openedAt).length;
  const reviewed = list.filter(c => c.reviewedAt).length;
  const ratings  = list.filter(c => c.rating).map(c => c.rating);
  const avgRating = ratings.length ? (ratings.reduce((a,b) => a+b, 0) / ratings.length).toFixed(1) : null;
  const openRate  = sent ? Math.round((opened / sent) * 100) : 0;
  const convRate  = sent ? Math.round((reviewed / sent) * 100) : 0;

  // Rating distribution [1★, 2★, 3★, 4★, 5★]
  const ratingDist = [1,2,3,4,5].map(r => ratings.filter(x => x === r).length);

  // Recent activity (last 10 events)
  const recent = list
    .filter(c => c.sentAt || c.openedAt || c.reviewedAt)
    .sort((a,b) => {
      const ta = new Date(a.reviewedAt || a.openedAt || a.sentAt);
      const tb = new Date(b.reviewedAt || b.openedAt || b.sentAt);
      return tb - ta;
    })
    .slice(0, 10)
    .map(c => ({
      name:   c.name,
      status: c.status,
      time:   c.reviewedAt || c.openedAt || c.sentAt,
    }));

  res.json({ total: list.length, sent, opened, reviewed, avgRating, openRate, convRate, ratingDist, recent });
});

// ─── USERS / TEAM ─────────────────────────────────────────────────────────────

app.get('/api/users', requireAdmin, (req, res) => {
  // Return all users in the same "account" (simplified: all users for now)
  res.json(users.map(safeUser));
});

app.post('/api/users/invite', requireAdmin, async (req, res) => {
  const { name, email, role } = req.body;
  if (!name || !email) return res.status(400).json({ error: 'name and email required' });

  if (users.find(u => u.email === email.toLowerCase())) {
    return res.status(409).json({ error: 'User with this email already exists' });
  }

  // Create a placeholder account with a temporary password
  const tempPassword = uuid().slice(0, 12);
  const passwordHash = await bcrypt.hash(tempPassword, 12);
  const user = {
    id:           uuid(),
    name,
    email:        email.toLowerCase(),
    passwordHash,
    businessName: '',
    role:         role || 'staff',
    plan:         'staff',
    trialStart:   null,
    createdAt:    new Date().toISOString(),
    invitedBy:    req.user.id,
    tempPassword, // In production, email this to the user
  };
  users.push(user);

  // In production: send an email with the invite link + temp password
  console.log(`[INVITE] ${name} <${email}> invited as ${role}. Temp password: ${tempPassword}`);

  res.status(201).json({ ok: true, user: safeUser(user), tempPassword });
});

// ─── AUTOMATIONS ──────────────────────────────────────────────────────────────

app.post('/api/automations', requireAuth, (req, res) => {
  const { type, active } = req.body;
  const existing = automations.find(a => a.userId === req.user.id && a.type === type);
  if (existing) {
    existing.active = active;
    return res.json(existing);
  }
  const rule = { id: uuid(), userId: req.user.id, type, active };
  automations.push(rule);
  res.json(rule);
});

app.get('/api/automations', requireAuth, (req, res) => {
  res.json(automations.filter(a => a.userId === req.user.id));
});

// External webhook trigger (Zapier, Make, etc.)
app.post('/api/webhook/automation/:userId', async (req, res) => {
  const { userId } = req.params;
  const { customerName, customerPhone, triggerType } = req.body;

  if (!customerName || !customerPhone) {
    return res.status(400).json({ error: 'customerName and customerPhone required' });
  }

  // Check if automation is active for this user
  const rule = automations.find(a => a.userId === userId && a.type === (triggerType || 'appt') && a.active);
  if (!rule) {
    return res.status(200).json({ ok: false, message: 'Automation not active for this trigger type' });
  }

  // Smart stop check
  const existing = customers.find(c => c.phone === customerPhone);
  if (existing) {
    const check = canSendTo(existing);
    if (!check.ok) return res.json({ ok: false, message: check.reason });
  }

  // Build and send SMS using server-side Twilio config
  const trackId = uuid();
  const body    = buildSMSBody({ name: customerName, businessName: process.env.BUSINESS_NAME, trackId });
  const sid     = process.env.TWILIO_ACCOUNT_SID;
  const token   = process.env.TWILIO_AUTH_TOKEN;
  const from    = process.env.TWILIO_FROM_NUMBER;

  if (!sid || !token || !from) {
    return res.status(503).json({ error: 'Twilio not configured on server' });
  }

  try {
    const client = twilio(sid, token);
    const baseUrl = process.env.BASE_URL || `http://localhost:${PORT}`;
    const msg = await client.messages.create({
      body, from, to: customerPhone,
      statusCallback: `${baseUrl}/api/webhook/twilio`,
    });

    const customer = {
      id: uuid(), userId,
      name: customerName, phone: customerPhone,
      status: 'sent', sentAt: new Date().toISOString(), lastSentAt: new Date().toISOString(),
      openedAt: null, reviewedAt: null, rating: null, notes: '', requestCount: 1, trackId,
    };
    customers.unshift(customer);
    messages.push({ id: uuid(), customerId: customer.id, twilioSid: msg.sid, status: msg.status, sentAt: customer.sentAt });

    res.json({ ok: true, customer, twilioSid: msg.sid });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─── AI MESSAGE OPTIMIZER ─────────────────────────────────────────────────────

app.post('/api/ai/optimize-message', optionalAuth, async (req, res) => {
  const { message, openaiKey } = req.body;
  const apiKey = openaiKey || process.env.OPENAI_API_KEY;

  if (!apiKey) {
    return res.status(503).json({ error: 'OpenAI API key not configured. Add it in Settings.' });
  }
  if (!message) {
    return res.status(400).json({ error: 'message is required' });
  }

  try {
    const response = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type':  'application/json',
        'Authorization': `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model: 'gpt-4o-mini',
        messages: [
          {
            role: 'system',
            content: `You are an expert SMS copywriter for local businesses. 
Generate exactly 3 variations of the given review request SMS message.
Each variation should be under 160 characters, include the {reviewLink} placeholder, and have a different tone.
Return ONLY valid JSON in this exact format:
{"variations":[{"tone":"Friendly","text":"..."},{"tone":"Professional","text":"..."},{"tone":"Urgent","text":"..."}]}`,
          },
          {
            role: 'user',
            content: `Original message: "${message}"\n\nGenerate 3 optimized variations.`,
          },
        ],
        temperature: 0.8,
        max_tokens:  600,
      }),
    });

    if (!response.ok) {
      const err = await response.json();
      return res.status(response.status).json({ error: err.error?.message || 'OpenAI error' });
    }

    const data    = await response.json();
    const content = data.choices[0].message.content.trim();

    // Parse JSON from response
    const jsonMatch = content.match(/\{[\s\S]*\}/);
    if (!jsonMatch) throw new Error('Invalid response format from OpenAI');
    const parsed = JSON.parse(jsonMatch[0]);

    res.json(parsed);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ─── SERVE FRONTEND ───────────────────────────────────────────────────────────

// Serve index.html for root (dashboard)
app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'index.html'));
});

// Serve review.html from root (not just /public)
app.get('/review/:trackId', (req, res) => {
  const c = customers.find(x => x.trackId === req.params.trackId);
  if (c && !c.openedAt) { c.openedAt = new Date().toISOString(); c.status = 'opened'; }
  res.sendFile(path.join(__dirname, 'review.html'));
});

// ─── START ────────────────────────────────────────────────────────────────────

app.listen(PORT, () => {
  console.log(`\n🚀 ReviewSpark running on http://localhost:${PORT}`);
  console.log(`   Auth:    JWT (secret: ${JWT_SECRET === 'reviewspark-dev-secret-change-in-production' ? '⚠️  using default — set JWT_SECRET in .env' : '✓ custom'})`);
  console.log(`   Stripe:  ${process.env.STRIPE_SECRET_KEY ? '✓ configured' : '⚠️  not configured (add STRIPE_SECRET_KEY)'}`);
  console.log(`   OpenAI:  ${process.env.OPENAI_API_KEY    ? '✓ configured' : '⚠️  not configured (add OPENAI_API_KEY)'}`);
  console.log(`   Twilio:  ${process.env.TWILIO_ACCOUNT_SID ? '✓ configured' : '⚠️  not configured (add TWILIO_* vars)'}\n`);
});
