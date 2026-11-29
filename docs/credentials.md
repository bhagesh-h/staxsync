# Credentials and settings StaxSync needs

StaxSync has no server. The website talks straight to **your** GitHub data repository and **your** Google Drive, so it needs a few things only you can create. Nothing here is ever committed to this repository.

| # | What | Secret? | Where it goes | Needed for |
|---|---|---|---|---|
| 1 | GitHub repository for your library data (private recommended, public allowed) | no | its name (`owner/name`) goes in the website's Connect form | sync |
| 2 | Fine-grained GitHub token for that one repository | **yes** | typed into the website's Connect form only | sync |
| 3 | Vault passphrase | **yes** | typed into the website; never stored anywhere | unlocking on any device |
| 4 | Google OAuth client ID (Web application; JavaScript origins only) | no | the website's Connect form | PDFs in Google Drive |
| 5 | Google account added as a test user | no | Google Cloud console | PDFs in Google Drive |
| 6 | GitHub Pages turned on for this repository | no | repository settings | the public website address |
| 7 | Email for Crossref / Unpaywall "polite pool" (optional) | no | website settings, passed to the extension | faster metadata lookups |

Secrets (2, 3) are only ever typed into the website. Do not paste them into chats, issues, commits or files.

---

## 1. Data repository

1. On GitHub: **New repository** → name e.g. `staxsync-library` → **Private** (recommended) → tick **Add a README** (so the `main` branch exists) → Create.
   A **public** repository also works: the website warns you once and asks you to confirm. Anyone can then read your paper list, tags, highlights, comments and notes. PDFs (in your Drive), the token and the passphrase stay private either way.
2. Note the full name, e.g. `your-user/staxsync-library`.

## 2. Fine-grained token (only for the data repository)

GitHub → Settings → Developer settings → **Personal access tokens → Fine-grained tokens → Generate new token**:

- **Token name**: `StaxSync website`
- **Expiration**: up to 1 year (the website warns 14 days before it expires)
- **Repository access**: *Only select repositories* → the data repository from step 1
- **Permissions → Repository permissions**:
  - **Contents**: *Read and write*
  - **Metadata**: *Read-only* (selected automatically)
- Nothing else.

Copy the token (`github_pat_…`) and paste it into the website's **Connect** form. The website checks it against the repository before saving.

## 3. Vault passphrase

The website encrypts `{ repository, token, Google client ID }` with your passphrase (Argon2id → AES-256-GCM). On each device you type the passphrase once (your browser's password manager can fill it in). Use at least 5 random words or 16 characters. If you forget it, create a new token and connect again; nothing in GitHub or Drive is lost.

## 4–5. Google Drive (only needed once PDFs move to Drive)

In the [Google Cloud console](https://console.cloud.google.com/):

1. **Create a project**, e.g. `StaxSync`.
2. **APIs & Services → Library → Google Drive API → Enable.**
3. **Google Auth Platform → Branding / Audience** (OAuth consent screen): User type *External*, publishing status **Testing**, and under **Test users** add your own Google account. In Testing mode no Google verification is needed.
4. **Data access → Add scope** `https://www.googleapis.com/auth/drive.file`. The website can only see files it created itself, never the rest of your Drive.
5. **Clients → Create client → Web application**:
   - **Authorized JavaScript origins**: `https://bhagesh-h.github.io` and `http://localhost:5173`
   - **Authorized redirect URIs**: none needed.
6. Copy the **Client ID** (`…apps.googleusercontent.com`). You don't need the client secret.

How sign-in works: the website uses Google's own sign-in script ("token model", Google's choice for websites without a server). A small Google window opens, you agree once, and the token comes back to the page directly, never through the address bar. Allow pop-ups for the StaxSync site if your browser asks.

Why not "authorization code with PKCE", which Google's console recommends? For web clients Google still requires the client secret when exchanging the code, so it needs a server to keep that secret. StaxSync has no server.

## 6. GitHub Pages

This repository → Settings → **Pages** → Source: **GitHub Actions**. The workflow in `.github/workflows/pages.yml` publishes the website to `https://bhagesh-h.github.io/staxsync/` on every push to `main`.

## 7. Polite-pool email (optional)

Crossref and Unpaywall ask API clients for a contact email. It's used only by the Chrome extension when it looks up metadata, and only sent to those two services.

## Not needed

- **No Google client secret, no GitHub OAuth app, no server, no database.**
- **No credentials in the Chrome extension.** It only finds papers and hands them to the open website tab.
- A Chrome Web Store developer account is only needed to publish the extension; loading it unpacked works without one.
