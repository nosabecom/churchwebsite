# Automated Sermon Ingestion & Speaker Attribution

RCCG Cornerstone Assembly's messages library (`/messages`, `/messages/[slug]`, `/messages/archive`, and the homepage message rail) is backed by **Sanity Studio** and populated automatically from full church livestreams uploaded to YouTube (`UCSvlSXrjnM1qrsmel8StUWQ` / `@cornerstonesk`).

## Source-of-Truth Guardrails

Consistent with [`docs/sanity-foundation.md`](./sanity-foundation.md):

- **YouTube** hosts all video playback. Sanity stores only the `youtubeId` plus `sermonStartSeconds` / `sermonEndSeconds` so embedded players jump straight to the message.
- **Sanity** owns public editorial sermon records, `sermonSeries`, and public **People & Speakers** (`person`) profiles (public display name, honorific, role, portrait, and aliases). Never copy Breeze ChMS member records, private emails, phone numbers, or attendance into Sanity.

## Voiceprint Privacy

A voiceprint (speaker embedding) is a biometric vector that can be used to recognize a person's voice. Treat it as sensitive personal data:

- Voiceprints are stored **only** in private Sanity documents whose IDs contain a dot. Sanity never returns such documents to anonymous queries, whatever the dataset's access setting is. Reading them requires an authenticated project member or API token.
  - `voiceprint.<personId>` (`sermonVoiceprint`): the enrolled profile for one speaker.
  - `voiceprint.sermon-<publishedSermonId>` (`sermonDetectedVoiceprint`): the sample taken from one sermon. It is deleted once a reviewer publishes that sermon and the sample has been learned or found unusable.
- `person` and `sermon` documents are public and must never contain a voice embedding. No website query reads `voiceprint.*`.
- To erase someone's voiceprint, delete `voiceprint.<personId>` **and** clear their `voiceReferenceClips`. Voice learning is opt-in: the pipeline never creates a voiceprint for a person who has neither, including guests, so the erasure is permanent until someone adds reference clips again.

## Operational Ownership ("Who Does What")

| Owner | Responsibility |
| :--- | :--- |
| **GitHub Actions (`sermon-ingest.yml`)** | Runs daily (plus Sunday afternoons) for **$0/month** on public GitHub runners. Discovers new Sunday, Mid-week, Power Night, and special service recordings, slices the sermon out of the full livestream, transcribes & attributes speakers/contributors, and creates a **Sanity Draft** (`drafts.sermon-yt-<youtubeId>`). Never auto-publishes. |
| **Media / Comms Reviewer** | Receives an Email (with an **Edit this in Sanity** button) and/or direct WhatsApp Cloud API alert. Opens **Church Main → Sermons — Needs review** in Sanity Studio, checks the detected speaker, contributors, title, series, and `sermonStartSeconds` (~1 minute), sets review status to `Approved` if desired, and clicks **Publish**. For a recording that should never be published, set review status to `Ignored` and leave the draft in place so it is not ingested again. |
| **Sanity Blueprint (`route-site-deploy`)** | Automatically triggers a Church Main Vercel static rebuild whenever a `sermon` or `sermonSeries` document, or a public field of a Church Main `person`, is published, updated, or unpublished. Automatic speaker-memory updates do not trigger rebuilds. |

## How the Pipeline Works (Single-Key Gemini + Zero-SPOF)

1. **Discovery (RSS + Full-Channel Backfill)**: Reads the YouTube channel RSS feed daily (~2 seconds, exits immediately when no new upload exists), and supports `--backfill` across `/streams` and `/videos` to process past services beyond YouTube RSS's 15-video limit.
2. **Free Sermon Slicing (Pass 1)**: Downloads YouTube's free auto-captions (`json3`/`vtt`) and uses `GEMINI_FAST_MODEL` (`gemini-3.8-flash`) to separate worship, announcements, offering, preacher introduction, and the actual sermon (`sermonStartSeconds` → `sermonEndSeconds`).
3. **High-Quality Sermon Transcription**: Cuts **only** the intro + sermon segment into 15-minute 32kbps Opus chunks (< 5 MB each) and transcribes them via **Gemini Audio** (`GEMINI_AUDIO_MODEL`, default `gemini-3.8-flash`)—running the entire pipeline on a single `GEMINI_API_KEY` (with optional `groq` Whisper or `deepgram` adapters if ever needed). If YouTube blocks audio downloads in CI, the pipeline falls back gracefully to captions with a clear Studio warning.
4. **Multi-Signal Speaker & Contributor Attribution + Self-Learning Speaker Memory ("Who is Who")**:
   - **Local CPU ONNX voice matching ($0)**: Runs `sherpa-onnx` WeSpeaker embeddings directly inside GitHub Actions on 30-second speech slices from the sermon and contributor windows, computing cosine similarity against each speaker's private `voiceprint.<personId>` document. Embeddings made by different models are never compared.
   - **Transcript intro & YouTube metadata cues**: Matches spoken introductions and video titles against `person.name`, `person.aliases`, and `person.learnedAliases`, using each speaker's `speakingCues` and `recentTopics` memory to assist recognition even in caption-only fallback mode. Unrecognized guests are flagged in `automation.suggestedGuestSpeaker` with `reviewStatus: "needs_speaker"`.
   - **Auto-learning speaker memory**: Every ingested draft with usable audio stores a private `voiceprint.sermon-<publishedSermonId>` sample. Once a reviewer publishes the sermon, the next run blends that sample into `voiceprint.<personId>` (weighted running mean, only for speakers with an existing voiceprint or `voiceReferenceClips`) and adds learned aliases, speaking cues, and recent topics to the speaker's `person` profile, with no re-download. The voice sample is discarded instead if the speaker is not enrolled, the reviewer changed `sermonStartSeconds`, or the window was flagged as non-sermon footage.
5. **High-Craft Grounded Editorial Extraction**: Uses `GEMINI_EDITORIAL_MODEL` (`gemini-4-neon`, automatically falling back to `gemini-3.8-flash` if unavailable) with anti-slop pastoral writing guidelines to extract title, summary, **programmatically verified verbatim pull-quote**, primary scripture, key scriptures with timestamps, key points, series match, and timestamped transcript segments strictly from the isolated sermon transcript.
6. **Human Override Safety**: Drafts use deterministic IDs (`drafts.sermon-yt-<youtubeId>`). Existing published/draft docs are skipped by default, `--force` updates the existing document (including manually created ones) while keeping its slug and SEO, and an update is rejected if someone edits the draft at the same moment. If two different sermons already use the same video, the pipeline skips it until the duplicate is removed. Setting `automation.lockFromAutomation = true` (or `reviewStatus = "approved"`) prevents even `--force` re-runs from overwriting manual edits.
7. **Reviewer Alerts**: Each draft records `automation.notificationStatus` (`pending`, `sent`, `failed`, or `skipped`). Scheduled runs retry alerts for drafts from the last 14 days that were never delivered. A run that fails on any video exits with an error, but still alerts reviewers about the drafts it completed.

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
- **Recommended (1Password Environments):** Store **`OP_SERVICE_ACCOUNT_TOKEN`** (a read-only Service Account scoped strictly to the `Churchmain Prod` / `Churchmain dev` 1Password Environments; see [`docs/secrets-1password.md`](./secrets-1password.md)). When set, GitHub Actions runs the pipeline inside `op run --environment` instead of duplicating secrets in GitHub.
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

# Rebuild private voiceprints after adding a new minister (restarts learning from their reference clips)
pnpm sermons:enroll-voices
```
