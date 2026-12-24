# Centralizing Secrets with 1Password Environments

All shared configuration and credentials for `nosabecom/churchwebsite` live in **4 dedicated 1Password Environments** so local development and GitHub Actions share a single source of truth with zero plaintext `.env` files on disk.

## Security Guardrail: Scoped Read-Only Service Account

Never grant a CI Service Account access to your personal 1Password vaults. Scope a **read-only 1Password Service Account** strictly to these 4 Environments and store its token as a single GitHub Actions Secret (`OP_SERVICE_ACCOUNT_TOKEN`).

## 1. 1Password Environments Layout

| Environment Name | Environment ID | Dataset | Contents |
| :--- | :--- | :--- | :--- |
| **`Churchmain Prod`** | `bnca7yansnk3k3czubwqxdweiu` | `production` | Sanity (`qd5xjyx2`), Studio URL, Breeze giving URL, YouTube + Gemini models & `GEMINI_API_KEY`, `SANITY_API_WRITE_TOKEN`, Nightmail (`NIGHTMAIL_API_KEY`, sender/reply-to/recipients) |
| **`Churchmain dev`** | `43wg3st2ejmv634bgixd2ehcdy` | `development` | Same as above pointed at `development`, plus `PUBLIC_NEW_TO_CHURCH_FORM_URL` |
| **`Womanexcel prod`** | `3tjaxbpvjpgieyrkyfbfyjsi3u` | `production` | `PUBLIC_SANITY_PROJECT_ID`, `PUBLIC_SANITY_DATASET=production`, `PUBLIC_SANITY_NEWSLETTERS_ENABLED=true`, `NIGHTMAIL_API_KEY` (contact and newsletter forms) |
| **`womanexcel dev`** | `4yqiglfrnvkorvwt5llwmgwo74` | `development` | `PUBLIC_SANITY_PROJECT_ID`, `PUBLIC_SANITY_DATASET=development`, `PUBLIC_SANITY_NEWSLETTERS_ENABLED=true` |

Concealed secrets (`GEMINI_API_KEY`, `SANITY_API_WRITE_TOKEN`, `NIGHTMAIL_API_KEY`, `SERMON_ALERT_EMAIL_TO`) are marked concealed in 1Password and automatically redacted by `op run` in terminal and CI output.

## 2. How GitHub Actions Uses 1Password Environments

Both `.github/workflows/sermon-ingest.yml` and `.github/workflows/enroll-voices.yml` check whether `OP_SERVICE_ACCOUNT_TOKEN` is set:

- **When `OP_SERVICE_ACCOUNT_TOKEN` is set:** The workflow installs the 1Password CLI (`1password/install-cli-action`) and wraps the pipeline execution in `op run --environment <ENV_ID> -- ...`, automatically picking **`Churchmain Prod`** (`production`) or **`Churchmain dev`** (`development`) to match the selected `SANITY_DATASET`. Optional GitHub Variables `OP_ENVIRONMENT_PROD_ID` and `OP_ENVIRONMENT_DEV_ID` override the default IDs.
- **When `OP_SERVICE_ACCOUNT_TOKEN` is not set:** Workflows fall back cleanly to individual GitHub Actions Secrets.

Once a test `workflow_dispatch` succeeds via 1Password, remove the old duplicated individual GitHub Secrets (`GEMINI_API_KEY`, `SANITY_API_WRITE_TOKEN`, `NIGHTMAIL_API_KEY`, `SERMON_ALERT_EMAIL_TO`) so **`OP_SERVICE_ACCOUNT_TOKEN` is the only secret GitHub ever stores**.

## 3. Local Development Without Plaintext `.env` Files

With the [1Password CLI (`op`)](https://developer.1password.com/docs/cli/get-started/) installed, inject any Environment directly into a command's memory:

```sh
# Church Main local dev server
op run --environment "Churchmain dev" -- pnpm dev:churchmain

# Woman Excel local dev server
op run --environment "womanexcel dev" -- pnpm dev:womanexcel

# Dry-run sermon ingestion locally against development
op run --environment "Churchmain dev" -- pnpm sermons:ingest:video -- --url "https://www.youtube.com/watch?v=<VIDEO_ID>" --dry-run

# Enroll speaker ONNX voice profiles against production
op run --environment "Churchmain Prod" -- pnpm sermons:enroll-voices
```

Secrets are injected strictly into the child process's memory and are never written to disk.
