# Automated Sermon Ingestion & Speaker Attribution

RCCG Cornerstone Assembly's messages library (`/messages`, `/messages/[slug]`, `/messages/archive`, and the homepage message rail) is backed by **Sanity Studio** and populated automatically from full church livestreams uploaded to YouTube (`UCSvlSXrjnM1qrsmel8StUWQ` / `@cornerstonesk`).

## Source-of-Truth Guardrails

Consistent with [`docs/sanity-foundation.md`](./sanity-foundation.md):

- **YouTube** hosts all video playback. Sanity stores only the `youtubeId` plus `sermonStartSeconds` / `sermonEndSeconds` so embedded players jump straight to the message.
- **Sanity** owns public editorial sermon records, `sermonSeries`, and public **People & Speakers** (`person`) profiles (public display name, honorific, role, portrait, aliases, and non-PII voice embeddings). Never copy Breeze ChMS member records, private emails, phone numbers, or attendance into Sanity.

## Operational Ownership ("Who Does What")

| Owner | Responsibility |
| :--- | :--- |
| **GitHub Actions (`sermon-ingest.yml`)** | Runs daily (plus Sunday afternoons) for **$0/month** on public GitHub runners. Discovers new Sunday, Mid-week, Power Night, and special service recordings, slices the sermon out of the full livestream, transcribes & attributes speakers/contributors, and creates a **Sanity Draft** (`drafts.sermon-yt-<youtubeId>`). Never auto-publishes. |
| **Media / Comms Reviewer** | Receives an Email (with an **Edit this in Sanity** button) and/or direct WhatsApp Cloud API alert. Opens **Church Main → Sermons — Needs review** in Sanity Studio, checks the detected speaker, contributors, title, series, and `sermonStartSeconds` (~1 minute), sets review status to `Approved` if desired, and clicks **Publish**. |
| **Sanity Blueprint (`route-site-deploy`)** | Automatically triggers a Church Main Vercel static rebuild whenever a `sermon`, `sermonSeries`, or Church Main `person` document is published, updated, or unpublished. |

## How the Pipeline Works (Single-Key Gemini + Zero-SPOF)

1. **Discovery (RSS + Full-Channel Backfill)**: Reads the YouTube channel RSS feed daily (~2 seconds, exits immediately when no new upload exists), and supports `--backfill` across `/streams` and `/videos` to process past services beyond YouTube RSS's 15-video limit.
2. **Free Sermon Slicing (Pass 1)**: Downloads YouTube's free auto-captions (`json3`/`vtt`) and uses `GEMINI_FAST_MODEL` (`gemini-3.8-flash`) to separate worship, announcements, offering, preacher introduction, and the actual sermon (`sermonStartSeconds` → `sermonEndSeconds`).
3. **High-Quality Sermon Transcription**: Cuts **only** the intro + sermon segment into 15-minute 32kbps Opus chunks (< 5 MB each) and transcribes them via **Gemini Audio** (`GEMINI_AUDIO_MODEL`, default `gemini-3.8-flash`)—running the entire pipeline on a single `GEMINI_API_KEY` (with optional `groq` Whisper or `deepgram` adapters if ever needed). If YouTube blocks audio downloads in CI, the pipeline falls back gracefully to captions with a clear Studio warning.
4. **Multi-Signal Speaker & Contributor Attribution + Self-Learning Speaker Memory ("Who is Who")**:
   - **Local CPU ONNX voice matching ($0)**: Runs `sherpa-onnx` WeSpeaker embeddings directly inside GitHub Actions on 30-second speech slices from the sermon and contributor windows, computing cosine similarity against enrolled `person.voiceEmbedding` vectors in Sanity.
   - **Transcript intro & YouTube metadata cues**: Matches spoken introductions and video titles against `person.name`, `person.aliases`, and `person.learnedAliases`, using each speaker's `speakingCues` and `recentTopics` memory to assist recognition even in caption-only fallback mode. Unrecognized guests are flagged in `automation.suggestedGuestSpeaker` with `reviewStatus: "needs_speaker"`.
   - **Auto-learning speaker memory**: Every ingested draft caches a non-PII `automation.detectedVoiceEmbedding`. Once a reviewer confirms/publishes a sermon in Sanity Studio, the next run automatically blends that confirmed sermon's voice embedding (weighted running mean), learned aliases, speaking cues, and recent topics into the speaker's `person` profile—so newly added ministers are recognized automatically on their next sermon with zero re-downloads!
5. **High-Craft Grounded Editorial Extraction**: Uses `GEMINI_EDITORIAL_MODEL` (`gemini-4-neon`, automatically falling back to `gemini-3.8-flash` if unavailable) with anti-slop pastoral writing guidelines to extract title, summary, **programmatically verified verbatim pull-quote**, primary scripture, key scriptures with timestamps, key points, series match, and timestamped transcript segments strictly from the isolated sermon transcript.
6. **Human Override Safety**: Drafts use deterministic IDs (`drafts.sermon-yt-<youtubeId>`). Existing published/draft docs are skipped by default, and setting `automation.lockFromAutomation = true` (or `reviewStatus = "approved"`) prevents even `--force` re-runs from overwriting manual edits.

## One-Time Setup

### 1. Populate People & Speakers + Enroll Voices
1. In Sanity Studio (`pnpm dev:studio` or hosted Studio), open **People & Speakers → All people**.
2. Create public profiles for regular preachers and service leads (e.g. Pastor Reuben Adeleye, Pastor Toyin Adeleye, resident ministers, worship leads).
3. On each regular speaker's **Speaker attribution** tab:
   - Add spoken/written `aliases` (e.g. `"Pst. Reuben"`, `"Pastor Adeleye"`).
   - Add 2–3 clean 25–45 second `voiceReferenceClips` (`youtubeId`, `startSeconds`, `endSeconds`) where only that person is speaking.
4. Publish the `person` records, then run **Actions → Enroll speaker voice profiles** (or locally: `pnpm sermons:enroll-voices`).

### 2. Configure GitHub Repository Variables & Secrets

**Repository Variables** (`Settings → Secrets and variables → Actions → Variables`):
- `SANITY_PROJECT_ID` (already set)
- `YOUTUBE_CHANNEL_ID` (defaults to `UCSvlSXrjnM1qrsmel8StUWQ`)
- `SANITY_STUDIO_URL` (your deployed Sanity Studio URL so alerts deep-link straight to the draft)
- `SERMON_INGEST_DATASET` (`production` once ready; defaults to `production` on scheduled runs)
- `SERMON_ALERT_EMAIL_FROM` (e.g. `Cornerstone Media <alerts@rccgcornerstonesk.ca>`)
- `SERMON_ALERT_REPLY_TO` (defaults to `nosa@rccgcornerstonesk.ca` so reviewer replies land in a real inbox)
- `WHATSAPP_TEMPLATE_NAME` (optional approved Meta Utility Template name, e.g. `sermon_review_ready`, required for proactive alerts outside Meta's 24-hour session window — body variables: `{{1}}` Title, `{{2}}` Service & Date, `{{3}}` Speaker & Confidence, `{{4}}` Studio Review Link)
- `WHATSAPP_TEMPLATE_LANG` (defaults to `en_US`)

**Repository Secrets** (`Settings → Secrets and variables → Actions → Secrets`):
- **Recommended (1Password centralized):** Store **`OP_SERVICE_ACCOUNT_TOKEN`** (a read-only Service Account scoped strictly to the `Cornerstone Website` vault; see [`docs/secrets-1password.md`](./secrets-1password.md) and `.env.1password`). When set, GitHub Actions loads Sanity, Gemini, Nightmail, and optional WhatsApp secrets directly from 1Password instead of duplicating them in GitHub.
- **Direct fallback secrets (used when `OP_SERVICE_ACCOUNT_TOKEN` is unset):**
  - `SANITY_API_WRITE_TOKEN` (Sanity Editor/Write token—never expose to Astro/Vercel frontend builds)
  - `GEMINI_API_KEY` (Google AI Studio key linked to your Gemini developer credits — powers audio transcription, slicing, and editorial writing!)
  - Optional backup ASR/LLM: `GROQ_API_KEY` (free key from [console.groq.com](https://console.groq.com)) or `DEEPGRAM_API_KEY`
  - Optional email alerts: `NIGHTMAIL_API_KEY` (recommended: [nightmail.dev](https://nightmail.dev) `POST /v1/emails/send`, optional `NIGHTMAIL_API_URL` repo variable for self-hosted instances) or `RESEND_API_KEY` (free 3,000 emails/month from [resend.com](https://resend.com)), plus `SERMON_ALERT_EMAIL_TO` (comma-separated reviewer email addresses)
  - Optional: `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_ALERT_RECIPIENTS` (Meta WhatsApp Cloud API direct reviewer alerts)
  - Optional: `SERMON_REVIEW_WEBHOOK_URL` (Discord/Slack/n8n/Make webhook)
  - Optional: `YOUTUBE_COOKIES_B64` (base64-encoded Netscape cookies if YouTube rate-limits CI downloads)

### 3. Re-deploy the Sanity Blueprint
Because `sermon`, `sermonSeries`, and `person` were added to `functions/route-site-deploy/routing.ts`, re-deploy the Blueprint for `development` first and `production` after verification following [`docs/newsletter-deployments.md`](./newsletter-deployments.md).

## Manual Backfills & Local Runs

The exact same pipeline runs locally on any machine (useful for fast backfills or if YouTube throttles a CI IP):

```sh
# Dry-run a single Sunday livestream against development without writing to Sanity
pnpm sermons:ingest:video -- --url "https://www.youtube.com/watch?v=<VIDEO_ID>" --dry-run

# Create a draft in Sanity for a specific video
pnpm sermons:ingest:video -- --url "https://www.youtube.com/watch?v=<VIDEO_ID>"

# Backfill up to 50 historical services across /streams and /videos
pnpm sermons:ingest -- --backfill --limit 50

# Refresh ONNX voice embeddings after adding a new minister
pnpm sermons:enroll-voices
```
