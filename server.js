/**
 * ReviewSpark Backend — server.js
 * 
 * SETUP:
 *   1. npm install
 *   2. Copy .env.example → .env and fill in your values
 *   3. node server.js
 * 
 * Exposes:
 *   POST /api/send-sms          — send a review request via Twilio
 *   GET  /api/track/:trackId    — pixel/redirect for open tracking
 *   GET  /review/:trackId       — 5-star review landing page
 *   POST /api/webhook/twilio    — Twilio status callback
 *   GET  /api/customers         — list all customers + stats
 *   POST /api/customers         — add a customer
 *   GET  /api/stats             — dashboard metrics
 *   POST /api/twilio/test       — test Twilio credentials
 */

require('dotenv').config();
const express  = require('express');
const cors     = require('cors');
const { v4: uuid } = require('uuid');
const twilio   = require('twilio');
const path     = require('path');

const app = express();
app.use(cors());
app.use(express.json());
app.use(express.urlencoded({ extended: false }));
app.use(express.static(path.join(__dirname, 'public')));

// ─── In-memory store (replace with a DB like Supabase/Postgres in production) ─
const customers = [];   // { id, name, phone, status, sentAt, openedAt, reviewedAt, trackId, rating }
const messages  = [];   // { id, customerId, twilioSid, status, sentAt }

// ─── Helpers ──────────────────────────────────────────────────────────────────

function getTwilioClient() {
  const sid   = process.env.TWILIO_ACCOUNT_SID;
  const token = process.env.TWILIO_AUTH_TOKEN;
  if (!sid || !token) throw new Error('Twilio credentials not configured');
  return twilio(sid, token);
}

function buildSMSBody({ name, businessName, reviewLink, trackId }) {
  const baseUrl    = process.env.BASE_URL || `http://localhost:${PORT}`;
  const reviewUrl  = `${baseUrl}/review/${trackId}`;
  const template   = process.env.SMS_TEMPLATE ||
    `Hi {name}! 👋 Thanks for choosing {business}. Your feedback means everything to us.\n\nLeave us a quick Google review here (takes 30 secs!) ⭐ {reviewLink}\n\nReply STOP to opt out.`;

  return template
    .replace('{name}',       name        || 'there')
    .replace('{business}',   businessName || process.env.BUSINESS_NAME || 'us')
    .replace('{reviewLink}', reviewUrl);
}

// ─── Routes ───────────────────────────────────────────────────────────────────

// Test Twilio connection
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

// Send SMS review request
app.post('/api/send-sms', async (req, res) => {
  const {
    customerName, customerPhone,
    businessName, reviewLink,
    accountSid, authToken, fromNumber,  // passed from frontend if not in .env
  } = req.body;

  if (!customerName || !customerPhone) {
    return res.status(400).json({ error: 'customerName and customerPhone required' });
  }

  const trackId  = uuid();
  const baseUrl  = process.env.BASE_URL || `http://localhost:${process.env.PORT || 3001}`;
  const body     = buildSMSBody({
    name:         customerName,
    businessName: businessName || process.env.BUSINESS_NAME,
    reviewLink:   reviewLink   || process.env.GOOGLE_REVIEW_LINK,
    trackId,
  });

  const sid   = accountSid   || process.env.TWILIO_ACCOUNT_SID;
  const token = authToken    || process.env.TWILIO_AUTH_TOKEN;
  const from  = fromNumber   || process.env.TWILIO_FROM_NUMBER;

  try {
    const client = twilio(sid, token);
    const msg = await client.messages.create({
      body,
      from,
      to:              customerPhone,
      statusCallback:  `${baseUrl}/api/webhook/twilio`,
    });

    const customer = {
      id:         uuid(),
      name:       customerName,
      phone:      customerPhone,
      status:     'sent',
      sentAt:     new Date().toISOString(),
      openedAt:   null,
      reviewedAt: null,
      rating:     null,
      trackId,
    };
    customers.unshift(customer);
    messages.push({ id: uuid(), customerId: customer.id, twilioSid: msg.sid, status: msg.status, sentAt: customer.sentAt });

    res.json({ ok: true, customer, twilioSid: msg.sid });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Open tracking — redirect to review landing page (counts as "opened")
app.get('/api/track/:trackId', (req, res) => {
  const c = customers.find(x => x.trackId === req.params.trackId);
  if (c && !c.openedAt) {
    c.openedAt = new Date().toISOString();
    c.status   = 'opened';
  }
  res.redirect(`/review/${req.params.trackId}`);
});

// Review landing page — served as HTML
app.get('/review/:trackId', (req, res) => {
  const c = customers.find(x => x.trackId === req.params.trackId);
  if (c && !c.openedAt) { c.openedAt = new Date().toISOString(); c.status = 'opened'; }
  res.sendFile(path.join(__dirname, 'public', 'review.html'));
});

// Customer submits a star rating from the landing page
app.post('/api/review/:trackId', (req, res) => {
  const { rating } = req.body;  // 1–5
  const c = customers.find(x => x.trackId === req.params.trackId);
  if (!c) return res.status(404).json({ error: 'Not found' });

  c.rating     = Number(rating);
  c.reviewedAt = new Date().toISOString();
  c.status     = 'reviewed';

  const googleLink = process.env.GOOGLE_REVIEW_LINK || '#';

  if (c.rating === 5) {
    // Great experience → send them straight to Google
    return res.json({ ok: true, redirect: googleLink });
  } else {
    // Not happy → capture feedback internally
    return res.json({ ok: true, redirect: null, message: 'Thank you for your feedback!' });
  }
});

// Twilio delivery status webhook
app.post('/api/webhook/twilio', (req, res) => {
  const { MessageSid, MessageStatus } = req.body;
  const msg = messages.find(m => m.twilioSid === MessageSid);
  if (msg) msg.status = MessageStatus;
  res.sendStatus(204);
});

// Get customers list
app.get('/api/customers', (_req, res) => res.json(customers));

// Add customer manually (without sending SMS)
app.post('/api/customers', (req, res) => {
  const { name, phone } = req.body;
  const c = { id: uuid(), name, phone, status: 'pending', sentAt: null, openedAt: null, reviewedAt: null, rating: null, trackId: uuid() };
  customers.unshift(c);
  res.json(c);
});

// Dashboard stats
app.get('/api/stats', (_req, res) => {
  const total    = customers.length;
  const sent     = customers.filter(c => ['sent','opened','reviewed'].includes(c.status)).length;
  const opened   = customers.filter(c => c.openedAt).length;
  const reviewed = customers.filter(c => c.reviewedAt).length;
  const ratings  = customers.filter(c => c.rating).map(c => c.rating);
  const avgRating = ratings.length ? (ratings.reduce((a,b) => a+b, 0) / ratings.length).toFixed(1) : null;
  const openRate  = sent ? Math.round((opened / sent) * 100) : 0;
  const convRate  = sent ? Math.round((reviewed / sent) * 100) : 0;

  res.json({ total, sent, opened, reviewed, avgRating, openRate, convRate });
});

// ─── Start ────────────────────────────────────────────────────────────────────
const PORT = process.env.PORT || 3001;
app.listen(PORT, () => console.log(`ReviewSpark running on http://localhost:${PORT}`));
