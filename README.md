# ReviewSpark 🌟
### Google review booster — Twilio SMS + open-rate tracking + 5-star landing page

---

## 🚀 Quick Start (5 minutes)

### 1. Install dependencies
```bash
npm install
```

### 2. Configure environment
```bash
cp .env.example .env
```
Open `.env` and fill in:
- `TWILIO_ACCOUNT_SID` — from console.twilio.com → Account Info
- `TWILIO_AUTH_TOKEN`  — from console.twilio.com → Account Info
- `TWILIO_FROM_NUMBER` — your Twilio phone number (e.g. +15550000000)
- `GOOGLE_REVIEW_LINK` — your Google review URL
- `BASE_URL`           — your public domain (e.g. https://reviewspark.yoursite.com)
- `BUSINESS_NAME`      — your business name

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

---

## 📱 How It Works

```
Business sends SMS →  Customer receives link →  Customer clicks  →  5-star rating page
                                                      ↓
                                              Open tracked! (timestamp logged)
                                                      ↓
                                    5 stars → redirect to Google Review
                                    1-4 stars → internal feedback captured
```

---

## 🔗 API Endpoints

| Method | Path | Description |
|--------|------|-------------|
| `POST` | `/api/send-sms` | Send SMS review request via Twilio |
| `GET`  | `/api/track/:id` | Track open + redirect to landing page |
| `GET`  | `/review/:id` | 5-star review landing page |
| `POST` | `/api/review/:id` | Submit rating (5★ → Google, <5★ → internal) |
| `GET`  | `/api/customers` | List all customers + status |
| `GET`  | `/api/stats` | Dashboard metrics (open rate, conversion, etc.) |
| `POST` | `/api/twilio/test` | Validate Twilio credentials |
| `POST` | `/api/webhook/twilio` | Twilio delivery status callback |

---

## 🏗️ Deploying to Production

### Railway (recommended — free tier available)
```bash
railway init
railway up
```
Set your env vars in the Railway dashboard.

### Render
Push to GitHub → connect repo on render.com → add env vars → deploy.

### Fly.io
```bash
fly launch
fly secrets set TWILIO_ACCOUNT_SID=AC... TWILIO_AUTH_TOKEN=...
fly deploy
```

---

## 💾 Database (optional upgrade)

The server uses in-memory storage by default (data resets on restart).
To persist data, replace the `customers` and `messages` arrays with a DB:

**Supabase (Postgres) — recommended:**
```bash
npm install @supabase/supabase-js
```
Then swap `customers.push(...)` with `supabase.from('customers').insert(...)`.

**SQLite (local file):**
```bash
npm install better-sqlite3
```

---

## 📊 Open Rate Tracking

Every SMS link goes through `/api/track/:trackId` before hitting the review page.
This logs the `openedAt` timestamp on the customer record.

The dashboard shows:
- **Open rate** = customers who clicked ÷ SMS sent
- **Conversion rate** = reviews left ÷ SMS sent
- **Per-customer timeline** in the Customers table

---

## ⚙️ Twilio Setup (step by step)

1. Sign up at twilio.com (free trial — no credit card needed)
2. Go to **Console → Account Info** — copy SID + Auth Token
3. Go to **Phone Numbers → Buy a Number** — get an SMS-capable number
4. Paste all 3 into the **Twilio Setup** tab in the dashboard
5. Click **Test & save** — done!

> **Trial account note:** Twilio trial accounts can only send to verified numbers.
> Go to console.twilio.com → Verified Caller IDs to add test numbers.
> Upgrade to a paid account ($15/mo) to send to any number.

---

## 🛡️ Legal / Compliance

- Every SMS includes "Reply STOP to opt out" for CAN-SPAM/TCPA compliance
- Only send to customers who gave you their number voluntarily
- Keep records of consent
