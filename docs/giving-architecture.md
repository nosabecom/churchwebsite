# Church Main Giving Architecture (BreezeChMS & Future Stripe Sync)

## Current Setup: BreezeChMS Online Giving

RCCG Cornerstone Assembly’s `/give` page (`apps/churchmain/src/pages/give.astro`) uses **BreezeChMS** as the active online giving platform and system of record for donor history and Canadian CRA charitable donation receipts.

### Active Giving Channels

| Channel | Destination | Notes |
| --- | --- | --- |
| **Online Giving (BreezeChMS)** | `https://rccgcornerstonesk.breezechms.com/give/online` | Embedded directly on `/give` via `breeze-giving-embed.astro` using Breeze’s auto-resizing `give.js` embed script, plus a direct "Open in new tab" link for donor portal login and recurring management. |
| **Interac e-Transfer** | `rccg.cornerstonesk@gmail.com` | Copyable email on `/give`. Donors are prompted to include their full name and fund designation in the transfer message for CRA tax receipt recording. |
| **Text to Give** | `306-992-1760` (`sms:3069921760`) | Managed through BreezeChMS giving so gifts link straight to donor profiles for tax receipts. |
| **In Person** | Sundays · 9:00 AM · 70–3904 Millar Avenue, Saskatoon, SK S7P 0B1 | Includes Google Maps link on `/give`. |

### Configuration & Environment Override

- Default URLs live in `apps/churchmain/src/data/church-links.ts` (`CHURCH_LINKS.giving`).
- An optional `PUBLIC_BREEZE_GIVING_URL` environment variable can override the Breeze portal URL per environment. `apps/churchmain/src/components/give/breeze-giving-embed.astro` validates that any override uses `https:`, matches `*.breezechms.com`, and points to a `/give/` path before extracting the subdomain and rendering the embed.
- Because `apps/churchmain` stays 100% static Astro, no payment secrets or donor PII touch Astro, Sanity, or Git.

### Active BreezeChMS Fund IDs (Verified from Live Portal)

These funds are managed in BreezeChMS under **Giving → Online Giving** and are automatically loaded by the embedded form:

| Breeze Fund ID | Fund Name |
| --- | --- |
| `1619642` | Offering *(default)* |
| `1619644` | Tithe |
| `1619636` | Thanksgiving |
| `1621130` | Missions |
| `1619638` | Projects |
| `1619634` | First Fruit |
| `1619640` | Seed |
| `1621128` | Vow |

### Canadian CRA Charitable Tax Receipts

BreezeChMS handles official Canadian charitable tax receipt issuance (donor legal name, mailing address, sequential receipt numbers, CRA charity registration number, and consolidated annual statements across online, text-to-give, Interac, and in-person gifts).

---

## Future Phase 2: Stripe Checkout + BreezeChMS Tax-Receipt Sync

When Cornerstone is ready to move online card/bank processing directly to **Stripe** (for example, to take advantage of **Stripe Nonprofit pricing** at `2.2% + $0.30 CAD` on Visa/Mastercard and Canadian Pre-Authorized Debits / ACSS Debit) while keeping **BreezeChMS** as the unified system of record for CRA charitable tax receipts:

1. **Hybrid Astro + Vercel API Routes (`@astrojs/vercel`):**
   - Keep all pages statically pre-rendered (`output: "static"`).
   - Add server endpoints (`export const prerender = false`):
     - `POST /api/give/checkout` — validates CAD amount, frequency (`one_time`, `weekly`, `biweekly`, `monthly`), fund selection, optional processing-fee coverage gross-up, and memo, then creates a hosted **Stripe Checkout Session** (`currency: "cad"`, `billing_address_collection: "required"`, `customer_creation: "always"`).
     - `POST /api/give/webhook` — verifies `Stripe-Signature` on the raw request body and listens to `checkout.session.completed` (one-time gifts where `mode === "payment"`) and `invoice.paid` (recurring initial payments and renewals, avoiding double-counting).
2. **Automated BreezeChMS Contribution Sync:**
   - Inside `POST /api/give/webhook`, map Stripe metadata (`fund_slug` → the Breeze Fund IDs listed above) and call BreezeChMS’s Giving API (`/api/giving/add`) with server-only `BREEZE_API_KEY`:
     - Match or create the Breeze person record by donor email + legal name + mailing address collected by Stripe Checkout.
     - Log the CAD contribution with the Stripe PaymentIntent / Invoice ID stored in the note/reference field for idempotency so retries never duplicate a tax-receipted donation.
   - BreezeChMS continues issuing one consolidated annual CRA charitable donation receipt per donor across Stripe, Interac e-Transfer, Text-to-Give, and In-Person giving.
3. **Donor Self-Service Portal:**
   - Link donors to Stripe’s built-in hosted Customer Portal login page (`billing.stripe.com/p/login/...`) for managing recurring schedules and payment methods with email OTP verification.
4. **Stripe Nonprofit Setup Prerequisites:**
   - Register Stripe Canada (CAD) under RCCG Cornerstone Assembly’s legal charity details, apply via Stripe Nonprofit Support with the CRA charity registration number (`######### RR 0001`), and verify the full Checkout + Breeze webhook flow in Stripe Test Mode on Vercel Preview before switching Production to Live Mode.
