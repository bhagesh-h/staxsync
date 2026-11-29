import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { useApp } from "../app-context";
import { clearSession, isRemembered, storeSession, storeVault } from "../lib/connection";
import { GitHubClient, GitHubError } from "../lib/github";
import { clearSyncState } from "../lib/sync";
import { openVault, passphraseProblem, REPO_PATTERN, sealVault, vaultToParam, type VaultFile, type VaultSecrets } from "../lib/vault";

interface Props {
  vault: VaultFile | null;
  secrets: VaultSecrets | null;
  onVault: (vault: VaultFile | null) => void;
  onSecrets: (secrets: VaultSecrets | null) => void;
  onClose: () => void;
  /** Rendered in the connected view (sync status and actions). */
  children?: ReactNode;
}

const GOOGLE_CLIENT_PATTERN = /^[A-Za-z0-9-]+\.apps\.googleusercontent\.com$/;

function download(name: string, text: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: "application/json" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function unlockLink(vault: VaultFile): string {
  const base = window.location.href.split("#")[0] ?? "";
  return `${base}#/connect?vault=${vaultToParam(vault)}`;
}

/** Connect this website to your GitHub data repository, unlock it on this device, or lock it. */
export function ConnectPanel({ vault, secrets, onVault, onSecrets, onClose, children }: Props) {
  const { announce } = useApp();
  const [mode, setMode] = useState<"setup" | "unlock" | "connected">(secrets ? "connected" : vault ? "unlock" : "setup");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [remember, setRemember] = useState(isRemembered);
  /** A public repository the user was warned about (they confirm with a checkbox). */
  const [publicAsk, setPublicAsk] = useState<string | null>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const returnFocus = useRef<Element | null>(document.activeElement);

  useEffect(() => {
    panelRef.current?.querySelector<HTMLElement>("input:not([type=hidden]):not([hidden]), button")?.focus();
  }, [mode]);

  useEffect(() => {
    const back = returnFocus.current;
    return () => {
      if (back instanceof HTMLElement) back.focus();
    };
  }, []);

  const setup = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const repo = String(form.get("repo") ?? "").trim();
    // Changing settings while connected: an empty token field keeps the current token.
    const githubToken = String(form.get("token") ?? "").trim() || secrets?.githubToken || "";
    const googleClientId = String(form.get("google") ?? "").trim();
    const passphrase = String(form.get("passphrase") ?? "");
    const confirm = String(form.get("confirm") ?? "");
    if (!REPO_PATTERN.test(repo)) return setError("Repository must look like owner/name.");
    if (!githubToken) return setError("Paste the GitHub token.");
    if (googleClientId && !GOOGLE_CLIENT_PATTERN.test(googleClientId)) return setError("The Google client ID ends in .apps.googleusercontent.com.");
    const weak = passphraseProblem(passphrase);
    if (weak) return setError(weak);
    if (passphrase !== confirm) return setError("The two passphrases differ.");
    setError(null);
    try {
      setBusy("Checking the repository…");
      const info = await new GitHubClient({ token: githubToken, repo }).getRepo();
      if (!info.private && form.get("public-ok") !== "yes") {
        setBusy(null);
        setPublicAsk(repo);
        return setError("This repository is public: anyone can read your paper list, tags, highlights, comments and notes. Your PDFs, token and passphrase stay private. Tick the box below to use it anyway.");
      }
      setBusy("Encrypting…");
      const secretsNew: VaultSecrets = { repo, githubToken, ...(googleClientId ? { googleClientId } : {}) };
      const sealed = await sealVault(secretsNew, passphrase);
      storeVault(sealed);
      storeSession(secretsNew, remember);
      onVault(sealed);
      onSecrets(secretsNew);
      setMode("connected");
      announce(`Connected to ${repo}`);
    } catch (err) {
      setError(err instanceof GitHubError ? err.message : "Something went wrong; nothing was saved.");
    } finally {
      setBusy(null);
    }
  };

  const unlock = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!vault) return;
    const passphrase = String(new FormData(e.currentTarget).get("passphrase") ?? "");
    setError(null);
    setBusy("Unlocking…");
    const r = await openVault(vault, passphrase);
    setBusy(null);
    if (!r.ok) return setError(r.reason === "wrong-passphrase" ? "Wrong passphrase." : "This vault is damaged. Set up again.");
    storeVault(vault);
    storeSession(r.secrets, remember);
    onSecrets(r.secrets);
    setMode("connected");
    announce("Unlocked");
  };

  const lock = () => {
    clearSession();
    onSecrets(null);
    setMode("unlock");
    announce("Locked");
  };

  const disconnect = () => {
    if (secrets) clearSyncState(secrets.repo);
    clearSession();
    storeVault(null);
    onSecrets(null);
    onVault(null);
    setMode("setup");
    announce("This device is disconnected");
  };

  const copyLink = () => {
    if (!vault) return;
    void navigator.clipboard?.writeText(unlockLink(vault)).then(
      () => announce("Unlock link copied"),
      () => announce("Copy isn't allowed here"),
    );
  };

  const title = mode === "setup" ? "Connect" : mode === "unlock" ? "Unlock" : "Connected";

  return (
    <>
      <div className="palette-backdrop" onClick={onClose} />
      <div
        ref={panelRef}
        className="floating cite-panel connect-panel"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        data-testid="connect-panel"
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.stopPropagation();
            onClose();
          }
        }}
      >
        <div className="row">
          <strong>{title}</strong>
          <span style={{ flex: 1 }} />
          <button className="btn" type="button" onClick={onClose}>
            Close
          </button>
        </div>

        {mode === "setup" && (
          <form className="connect-form" onSubmit={setup} autoComplete="on">
            <p className="meta">
              Saves your library to a private GitHub repository. The token is encrypted with your passphrase. Setup steps: docs/credentials.md.
            </p>
            <label>
              <span>Repository</span>
              <input className="field" name="repo" placeholder="owner/staxsync-library" autoComplete="username" spellCheck={false} required defaultValue={secrets?.repo} />
            </label>
            <label>
              <span>GitHub token</span>
              <input
                className="field"
                name="token"
                type="password"
                placeholder={secrets ? "Leave empty to keep the current token" : "github_pat_…"}
                autoComplete="off"
                spellCheck={false}
                required={!secrets}
              />
            </label>
            <label>
              <span>Google client ID (optional)</span>
              <input className="field" name="google" placeholder="….apps.googleusercontent.com" autoComplete="off" spellCheck={false} defaultValue={secrets?.googleClientId} />
            </label>
            <label>
              <span>Passphrase</span>
              <input className="field" name="passphrase" type="password" autoComplete="new-password" required />
            </label>
            <label>
              <span>Passphrase again</span>
              <input className="field" name="confirm" type="password" autoComplete="new-password" required />
            </label>
            <RememberBox remember={remember} setRemember={setRemember} />
            {publicAsk && (
              <label className="connect-check">
                <input type="checkbox" name="public-ok" value="yes" />
                <span>Use the public repository {publicAsk}</span>
              </label>
            )}
            <div className="row">
              <button className="btn" type="submit" disabled={busy !== null}>
                Connect
              </button>
              {secrets ? (
                <button className="btn" type="button" onClick={() => setMode("connected")}>
                  Cancel
                </button>
              ) : (
                vault && (
                  <button className="btn" type="button" onClick={() => setMode("unlock")}>
                    Unlock instead
                  </button>
                )
              )}
            </div>
          </form>
        )}

        {mode === "unlock" && (
          <form className="connect-form" onSubmit={unlock}>
            {/* Lets password managers file the passphrase under a recognisable name. */}
            <input type="text" name="username" value="StaxSync" autoComplete="username" readOnly hidden />
            <label>
              <span>Passphrase</span>
              <input className="field" name="passphrase" type="password" autoComplete="current-password" required />
            </label>
            <RememberBox remember={remember} setRemember={setRemember} />
            <div className="row">
              <button className="btn" type="submit" disabled={busy !== null}>
                Unlock
              </button>
              <button className="btn" type="button" onClick={() => setMode("setup")}>
                Set up again
              </button>
            </div>
          </form>
        )}

        {mode === "connected" && secrets && (
          <div className="connect-form">
            <p>
              Library: <span className="mono">{secrets.repo}</span>
            </p>
            {children}
            <p className="meta">To unlock on another device, open the unlock link there, or publish vault.json with the website. Both need your passphrase.</p>
            <div className="row">
              {vault && (
                <>
                  <button className="btn" type="button" onClick={copyLink}>
                    Copy unlock link
                  </button>
                  <button className="btn" type="button" onClick={() => download("vault.json", `${JSON.stringify(vault, null, 2)}\n`)}>
                    Download vault.json
                  </button>
                </>
              )}
              <button className="btn" type="button" onClick={() => setMode("setup")}>
                Change settings
              </button>
              <span style={{ flex: 1 }} />
              <button className="btn" type="button" onClick={lock}>
                Lock
              </button>
              <button className="btn" type="button" onClick={disconnect}>
                Disconnect
              </button>
            </div>
          </div>
        )}

        {busy && (
          <p className="meta" role="status">
            {busy}
          </p>
        )}
        {error && (
          <p className="connect-error" role="alert">
            {error}
          </p>
        )}
      </div>
    </>
  );
}

function RememberBox({ remember, setRemember }: { remember: boolean; setRemember: (v: boolean) => void }) {
  return (
    <label className="connect-check">
      <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
      <span>Remember this device</span>
    </label>
  );
}
