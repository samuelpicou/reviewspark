# ReviewSpark 🌟
### Production-ready SaaS for Google review generation — $97–$297/month

Turn every customer into a 5-star review. ReviewSpark sends personalized SMS review requests via Twilio, tracks clicks, captures ratings, and routes happy customers straight to Google.

---

## ✨ What's included

| Feature | Details |
|---------|---------|
| **Auth** | Sign up / login with JWT, 7-day free trial |
| **Billing** | Stripe checkout with 7-day trial, 3 plans ($97/$197/$297/mo) |
| **SMS** | Twilio integration, live preview, custom messages |
| **AI Optimizer** | OpenAI GPT-4o-mini generates 3 message variations (Friendly / Professional / Urgent) |
| **Analytics** | Conversion rate, CTR, revenue impact, Chart.js weekly + rating charts |
| **Automations** | Appointment completed, order delivered, invoice paid — Zapier/Make webhook |
| **Team** | Admin + Staff roles, invite members, role-based access control |
| **Customers** | Full history, request count, notes field, smart stop rules |
| **Click tracking** | Every SMS link tracked through `/api/track/:id` |
| **Smart stop** | Stop after review, max 3 attempts, 30-day cooldown |

---

## 🚀 Quick Start

### 1. Install dependencies
```bash
npm install
```

### 2. Configure environment
```bash
cp .env.example .env
```

**Required to send SMS:**
- `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_FROM_NUMBER` — from console.twilio.com
- `GOOGLE_REVIEW_LINK` — your Google review URL
- `BASE_URL` — your public domain (e.g. `https://reviewspark.yoursite.com`)

**Required for billing:**
- `STRIPE_SECRET_KEY` — from dashboard.stripe.com → Developers → API keys
- `STRIPE_PRICE_STARTER`, `STRIPE_PRICE_GROWTH`, `STRIPE_PRICE_PRO` — Price IDs from Stripe products

**Required for AI optimizer:**
- `OPENAI_API_KEY` — from platform.openai.com

**Required for security:**
- `JWT_SECRET` — any long random string (run `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`)

### 3. Start the server
```bash
npm start
# or for auto-reload during development:
npm run dev
```

### 4. Open the dashboard
```
http://localhost:3001
```

Create an account on the login screen — the first user is automatically an admin.

---

## 💳 Stripe Setup

1. Create an account at [stripe.com](https://stripe.com)
2. Go to **Products** → create 3 products:
   - **Starter** — $97/month recurring
   - **Growth** — $197/month recurring
   - **Pro** — $297/month recurring
3. Copy each product's **Price ID** (`price_...`) into your `.env`
4. Go to **Developers → Webhooks** → add endpoint: `https://your-domain.com/api/stripe/webhook`
   - Events to listen for: `checkout.session.completed`, `customer.subscription.deleted`, `invoice.payment_failed`
5. Copy the **Webhook signing secret** (`whsec_...`) into `STRIPE_WEBHOOK_SECRET`

---

## 🔗 Full API Reference

### Auth
| Method | Path | Auth | Description |
|--------|------|------|-------------|
| `POST` | `/api/auth/signup` | — | Create account, returns JWT + user |
| `POST` | `/api/auth/login` | — | Login, returns JWT + user |

### SMS & Customers
| Method | Path | Auth | Description |
|--------|------|------|-------------|
| `POST` | `/api/send-sms` | Optional | Send review request via Twilio |
| `GET`  | `/api/track/:id` | — | Click tracking → redirect to review page |
| `GET`  | `/review/:id` | — | 5-star review landing page |
| `POST` | `/api/review/:id` | — | Submit rating (5★ → Google, <5★ → internal) |
| `GET`  | `/api/customers` | Optional | List customers |
| `POST` | `/api/customers` | Optional | Add customer manually |
| `PATCH`| `/api/customers/:id` | Optional | Update customer notes |
| `GET`  | `/api/stats` | Optional | Dashboard metrics |
| `POST` | `/api/twilio/test` | — | Validate Twilio credentials |
| `POST` | `/api/webhook/twilio` | — | Twilio delivery status callback |

### Billing
| Method | Path | Auth | Description |
|--------|------|------|-------------|
| `POST` | `/api/stripe/create-checkout-session` | Optional | Create Stripe checkout (with optional 7-day trial) |
| `POST` | `/api/stripe/webhook` | — | Stripe billing events |

### Team
| Method | Path | Auth | Description |
|--------|------|------|-------------|
| `GET`  | `/api/users` | Admin | List team members |
| `POST` | `/api/users/invite` | Admin | Invite staff member |

### Automations
| Method | Path | Auth | Description |
|--------|------|------|-------------|
| `POST` | `/api/automations` | Required | Save automation rule |
| `GET`  | `/api/automations` | Required | List automation rules |
| `POST` | `/api/webhook/automation/:userId` | — | External trigger (Zapier/Make) |

### AI
| Method | Path | Auth | Description |
|--------|------|------|-------------|
| `POST` | `/api/ai/optimize-message` | Optional | Generate 3 AI message variations |

---

## 🤖 Automation Webhook (Zapier / Make)

Send a `POST` request to:
```
https://your-domain.com/api/webhook/automation/{YOUR_USER_ID}
```

Body:
```json
{
  "customerName": "Jane Smith",
  "customerPhone": "+15551234567",
  "triggerType": "appt"
}
```

`triggerType` options: `appt` (appointment), `order` (order delivered), `invoice` (invoice paid)

The automation must be enabled in the dashboard for the trigger to fire.

---

## 🏗️ Deploying to Production

### Railway (recommended)
```bash
railway init
railway up
```
Set your env vars in the Railway dashboard under **Variables**.

### Render
Push to GitHub → connect repo on render.com → add env vars → deploy.

### Fly.io
```bash
fly launch
fly secrets set JWT_SECRET=... TWILIO_ACCOUNT_SID=AC... STRIPE_SECRET_KEY=sk_live_...
fly deploy
```

---

## 💾 Database (production upgrade)

The server uses in-memory storage by default — **data resets on restart**. For production, replace the in-memory arrays with a real database.

**Supabase (Postgres) — recommended:**
```bash
npm install @supabase/supabase-js
```
Replace `customers.push(...)` with `supabase.from('customers').insert(...)`.

**SQLite (local file, zero config):**
```bash
npm install better-sqlite3
```

---

## 👥 User Roles

| Permission | Admin | Staff |
|-----------|-------|-------|
| Send SMS | ✓ | ✓ |
| View customers | ✓ | ✓ |
| View analytics | ✓ | ✗ |
| Manage team | ✓ | ✗ |
| Configure billing | ✓ | ✗ |
| Set up automations | ✓ | ✗ |

---

## ⚙️ Twilio Setup

1. Sign up at twilio.com (free trial — no credit card needed)
2. Go to **Console → Account Info** — copy SID + Auth Token
3. Go to **Phone Numbers → Buy a Number** — get an SMS-capable number
4. Paste all 3 into the **Settings** tab in the dashboard
5. Click **Test & save** — done!

> **Trial account note:** Twilio trial accounts can only send to verified numbers.
> Go to console.twilio.com → Verified Caller IDs to add test numbers.
> Upgrade to a paid account ($15/mo) to send to any number.

---

## 🛡️ Legal / Compliance

- Every SMS includes "Reply STOP to opt out" for CAN-SPAM/TCPA compliance
- Only send to customers who gave you their number voluntarily
- Keep records of consent
- Stripe handles all PCI compliance for payment data
