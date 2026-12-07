# Centralizing Secrets with 1Password

All shared credentials for `nosabecom/churchwebsite` (Sanity tokens, Gemini API key, Nightmail email alerts, and future WhatsApp Cloud API keys) can live in **one dedicated 1Password vault** so local development and GitHub Actions share a single source of truth.

## Security Guardrail: Dedicated Vault Only

Never grant a CI Service Account access to your personal 1Password vault. Create a dedicated vault (default name: **`Cornerstone Website`**) and scope a **read-only 1Password Service Account** strictly to that single vault.

## 1. Vault & Item Layout

Create a vault named **`Cornerstone Website`** (or set GitHub Variable `OP_VAULT_NAME` if you choose a different name) with these 3 core items:

| 1Password Item | Field Name | Value | Used By |
| :--- | :--- | :--- | :--- |
| **`Sanity`** | `write-token` | Sanity Editor/Write API token | GitHub Actions (`sermon-ingest`, `enroll-voices`), local pipeline |
| **`Sanity`** | `read-token` | Sanity Viewer/Read API token | Local dev against private datasets |
| **`Gemini`** | `api-key` | Google AI Studio `GEMINI_API_KEY` | Sermon slicing, transcription, editorial writing |
| **`Nightmail`** | `api-key` | Nightmail API key (`nm_...`) | Reviewer alert emails from `alerts@rccgcornerstonesk.ca` |
| **`Nightmail`** | `alert-recipients` | Comma-separated reviewer emails (e.g. `nomokaro625@gmail.com`) | Reviewer alert email recipients |

### Optional Future Items (add later whenever ready)

| 1Password Item | Field Name | Value | Used By |
| :--- | :--- | :--- | :--- |
| **`WhatsApp`** | `access-token` | Permanent Meta System User token | Direct WhatsApp alerts (`RCC-81`) |
| **`WhatsApp`** | `phone-number-id` | Meta WhatsApp Phone Number ID | Direct WhatsApp alerts (`RCC-81`) |
| **`WhatsApp`** | `alert-recipients` | Comma-separated international phone numbers | Direct WhatsApp alerts (`RCC-81`) |
| **`Vercel Deploy Hooks`** | `churchmain-development` | Vercel deploy hook URL | Local Blueprint hook sync |
| **`Vercel Deploy Hooks`** | `womanexcel-development` | Vercel deploy hook URL | Local Blueprint hook sync |

> **Tip:** Match the exact item titles and lowercase field labels above so `.env.1password` and GitHub Actions resolve every `op://` reference automatically.

## 2. Create a Scoped 1Password Service Account for GitHub Actions

1. Open [1Password.com](https://my.1password.com) → **Developer → Infrastructure Secrets → Service Accounts** (or **Integrations → GitHub Actions**).
2. Click **Create Service Account** (e.g., `Cornerstone GitHub Actions`).
3. Grant **Read Items** permission **only** on the **`Cornerstone Website`** vault (do not grant write permissions or access to any other vault).
4. Copy the generated `ops_...` token and save it as a single GitHub Actions Secret on `nosabecom/churchwebsite`:
   - Secret name: **`OP_SERVICE_ACCOUNT_TOKEN`**
   - Optional variable (only if your vault isn't named `Cornerstone Website`): **`OP_VAULT_NAME`**

## 3. How GitHub Actions Cutover Works (Zero Downtime)

Both `.github/workflows/sermon-ingest.yml` and `.github/workflows/enroll-voices.yml` run `1password/load-secrets-action` conditionally:

- **When `OP_SERVICE_ACCOUNT_TOKEN` is set:** The workflow pulls `SANITY_API_WRITE_TOKEN`, `GEMINI_API_KEY`, `NIGHTMAIL_API_KEY`, and `SERMON_ALERT_EMAIL_TO` directly from 1Password at runtime (and also pulls `WhatsApp` fields automatically if `WHATSAPP_TEMPLATE_NAME` is configured).
- **When `OP_SERVICE_ACCOUNT_TOKEN` is not set:** Workflows fall back cleanly to the individual GitHub Actions Secrets so nothing breaks before cutover.

Once you run one test `workflow_dispatch` with `OP_SERVICE_ACCOUNT_TOKEN` active and confirm it succeeds, you can delete the old duplicated individual GitHub Secrets (`GEMINI_API_KEY`, `SANITY_API_WRITE_TOKEN`, `NIGHTMAIL_API_KEY`, `SERMON_ALERT_EMAIL_TO`) so **`OP_SERVICE_ACCOUNT_TOKEN` is the only secret GitHub ever stores**.

## 4. Local Development Without Plaintext `.env` Files

Install the [1Password CLI (`op`)](https://developer.1password.com/docs/cli/get-started/) and run any command via `.env.1password`:

```sh
# Dry-run sermon ingestion locally with zero plaintext secrets on disk
op run --env-file=.env.1password -- pnpm sermons:ingest:video -- --url "https://www.youtube.com/watch?v=<VIDEO_ID>" --dry-run

# Enroll speaker ONNX voice profiles locally
op run --env-file=.env.1password -- pnpm sermons:enroll-voices

# Run Church Main dev server
op run --env-file=.env.1password -- pnpm dev:churchmain
```

Secrets are injected strictly into the child process's memory and are never written to disk.
