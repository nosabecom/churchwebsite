# Church Main Giving Architecture (BreezeChMS & Future Stripe Sync)

## Current Setup: BreezeChMS Online Giving

RCCG Cornerstone Assembly’s `/give` page (`apps/churchmain/src/pages/give.astro`) uses **BreezeChMS** as the active online giving platform and system of record for donor history and Canadian CRA charitable donation receipts.

### Active Giving Channels

| Channel | Destination | Notes |
| --- | --- | --- |
| **Online Giving (BreezeChMS)** | `https://rccgcornerstonesk.breezechms.com/give/online` | Embedded on `/give` via `breeze-giving-embed.astro` as a direct, titled `<iframe>` of `https://rccgcornerstonesk.breezechms.com/give/online?iframe=true...`. Breeze’s `give.js` is not used, so no third-party script runs in Cornerstone’s origin. Direct portal links stay visible for donors whose browser blocks the embedded form. |
| **Interac e-Transfer** | `rccg.cornerstonesk@gmail.com` | Copyable email on `/give`. Donors are prompted to include their full name and fund designation in the transfer message for CRA tax receipt recording. |
| **Text to Give** | `306-992-1760` (`sms:3069921760`) | Managed through BreezeChMS giving so gifts link straight to donor profiles for tax receipts. |
| **In Person** | Sundays · 9:00 AM · 70–3904 Millar Avenue, Saskatoon, SK S7P 0B1 | Includes Google Maps link on `/give`. |

### Configuration & Environment Override

- Default URLs live in `apps/churchmain/src/data/church-links.ts` (`CHURCH_LINKS.giving`).
- An optional `PUBLIC_BREEZE_GIVING_URL` environment variable can override the Breeze portal URL per environment. `apps/churchmain/src/components/give/breeze-giving-embed.astro` accepts an override only when it:
  - uses `https:` with no username, password, port, query string, or hash;
  - has a single valid (RFC-1123) subdomain of `breezechms.com`, excluding Breeze’s reserved `www` and `app`; and
  - points to exactly `/give/online` (a trailing slash is allowed).
- A valid override is rebuilt as `https://<subdomain>.breezechms.com/give/online`, and both the iframe and the portal links use that one URL. An invalid override logs a build-time warning and falls back to Cornerstone’s default Breeze giving URL.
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

### Recurring Gifts & Tax Statements

The public `/give/online` page has no donor sign-in or statement download. To cancel a recurring gift, donors use the link in their Breeze gift receipt email. For recurring changes or a tax statement, they contact the church team (`/contact` or `connect@rccgcornerstonesk.ca`).

---

## Future Phase 2: Stripe Checkout + BreezeChMS Tax-Receipt Sync

When Cornerstone is ready to move online card/bank processing directly to **Stripe** (for example, to take advantage of **Stripe Nonprofit pricing** at `2.2% + $0.30 CAD` on Visa/Mastercard and Canadian Pre-Authorized Debits / ACSS Debit) while keeping **BreezeChMS** as the unified system of record for CRA charitable tax receipts:

1. **Hybrid Astro + Vercel API Routes (`@astrojs/vercel`):**
   - Keep all pages statically pre-rendered (`output: "static"`).
   - Add server endpoints (`export const prerender = false`):
     - `POST /api/give/checkout` — validates CAD amount, frequency (`one_time`, `weekly`, `biweekly`, `monthly`), fund selection, optional processing-fee coverage gross-up, and memo, then creates a hosted **Stripe Checkout Session** (`currency: "cad"`, `billing_address_collection: "required"`). Set `customer_creation: "always"` **only** for one-time gifts (`mode: "payment"`). Stripe rejects it in `mode: "subscription"`, where Checkout always creates a Customer anyway.
       - **Bank debits:** Stripe Checkout supports Canadian ACSS Debit in `payment` and `setup` modes only, so hosted Checkout bank debits apply to one-time gifts. Recurring ACSS Debit would require a `setup`-mode session to save the bank account, plus a Subscription created by our server.
     - `POST /api/give/webhook` — verifies `Stripe-Signature` on the raw request body and handles:
       - `checkout.session.completed` — one-time gifts (`mode === "payment"`), synced **only** when `session.payment_status === "paid"`. Canadian ACSS Debit settles days later, so this event can arrive while the gift is still unpaid.
       - `checkout.session.async_payment_succeeded` — sync the delayed one-time gift now that it has settled.
       - `checkout.session.async_payment_failed` — never sync; let the donor know the gift did not go through.
       - `invoice.paid` — recurring initial payments and renewals. Subscription Checkout Sessions are ignored above so the first payment is not counted twice.
       - `charge.refunded` / `charge.dispute.created` — correct or flag the matching Breeze contribution so a reversed gift never ends up on a CRA charitable receipt.
2. **Automated BreezeChMS Contribution Sync:**
   - Inside `POST /api/give/webhook`, map Stripe metadata (`fund_slug` → the Breeze Fund IDs listed above) and call BreezeChMS’s Giving API (`/api/giving/add`) with server-only `BREEZE_API_KEY`:
     - Match or create the Breeze person record by donor email + legal name + mailing address collected by Stripe Checkout.
     - Log the CAD contribution with the Stripe PaymentIntent / Invoice ID in the note field for staff reference only. Breeze does **not** enforce uniqueness on that field, so it cannot prevent duplicates.
   - Prevent duplicates with a durable idempotency ledger (a small database table with a unique constraint) that the webhook writes to **before** calling Breeze:
     - Use one key per gift: the PaymentIntent ID for one-time gifts, the Invoice ID for recurring gifts.
     - Claim the key with an atomic insert. If it already exists, another delivery owns that gift, so do not call `/api/giving/add` again.
     - Mark the entry as synced, with the Breeze contribution ID, once Breeze confirms.
     - If Breeze times out or the response is unclear, mark the entry as uncertain and check Breeze for the Stripe ID before retrying. Never retry blindly, because the first call may have succeeded. Treat entries stuck unsynced (for example, after a crash mid-request) the same way so no gift is lost.
   - BreezeChMS continues issuing one consolidated annual CRA charitable donation receipt per donor across Stripe, Interac e-Transfer, Text-to-Give, and In-Person giving.
3. **Donor Self-Service Portal:**
   - Link donors to Stripe’s built-in hosted Customer Portal login page (`billing.stripe.com/p/login/...`) for managing recurring schedules and payment methods with email OTP verification.
   - **Limitation:** this no-code email login opens only the most recently created Customer that matches the email and has an active subscription. If a returning donor sets up separate recurring gifts without reusing their existing Customer record, the older recurring gifts become unreachable through self-service.
   - Phase 2 should either reuse a verified Stripe Customer ID for returning donors, or document the single-active-Customer limitation and have staff look up and consolidate a donor’s recurring gifts in Stripe on request.
4. **Stripe Nonprofit Setup Prerequisites:**
   - Register Stripe Canada (CAD) under RCCG Cornerstone Assembly’s legal charity details, apply via Stripe Nonprofit Support with the CRA charity registration number (`######### RR 0001`), and verify the full Checkout + Breeze webhook flow in Stripe Test Mode on Vercel Preview before switching Production to Live Mode.
