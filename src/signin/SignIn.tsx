import { useEffect, useState, type FormEvent } from "react";
import { authConfig, oidcUrl, signIn, type AuthConfig } from "../backend";
import { friendlyError } from "../errors";
import { SIGN_IN } from "../strings";

/**
 * The sign-in screen shown before the workspace mounts when the backend has no session for this
 * browser (src/main.tsx). On success it calls `onSignedIn`, which reloads into the workspace.
 */
export function SignIn({ onSignedIn }: { readonly onSignedIn: () => void }) {
  const [config, setConfig] = useState<AuthConfig | null>(null);
  const [mode, setMode] = useState<"login" | "signup">("login");
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    authConfig()
      .then(setConfig)
      .catch((err: unknown) => setError(friendlyError(err)));
  }, []);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    let problem: string | null;
    try {
      problem = await signIn(mode, { email, password, ...(mode === "signup" ? { name } : {}) });
    } catch (err) {
      problem = friendlyError(err);
    }
    setBusy(false);
    if (problem) setError(problem);
    else onSignedIn();
  };

  const field =
    "w-full rounded-md border bg-background px-3 py-2 text-sm text-foreground focus:outline-none focus:ring-2 focus:ring-ring";

  return (
    <main className="flex min-h-screen items-center justify-center bg-background p-6 text-foreground">
      <form onSubmit={submit} className="w-full max-w-sm space-y-4 rounded-lg border bg-card p-6 shadow-sm" aria-label={SIGN_IN.title}>
        <h1 className="text-xl font-semibold">{mode === "login" ? SIGN_IN.title : SIGN_IN.signupTitle}</h1>
        {mode === "signup" && (
          <label className="block space-y-1 text-sm">
            <span>{SIGN_IN.name}</span>
            <input className={field} value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" />
          </label>
        )}
        <label className="block space-y-1 text-sm">
          <span>{SIGN_IN.email}</span>
          <input className={field} type="email" required value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" />
        </label>
        <label className="block space-y-1 text-sm">
          <span>{SIGN_IN.password}</span>
          <input
            className={field}
            type="password"
            required
            minLength={mode === "signup" ? 10 : undefined}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete={mode === "login" ? "current-password" : "new-password"}
          />
        </label>
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        <button
          type="submit"
          disabled={busy}
          className="w-full rounded-md bg-primary px-3 py-2 text-sm font-medium text-primary-foreground disabled:opacity-60"
        >
          {mode === "login" ? SIGN_IN.submit : SIGN_IN.signupSubmit}
        </button>
        {config?.oidc.enabled && (
          <a href={oidcUrl()} className="block w-full rounded-md border px-3 py-2 text-center text-sm">
            {SIGN_IN.oidc(config.oidc.name)}
          </a>
        )}
        {config?.signup && (
          <button
            type="button"
            className="w-full text-center text-xs text-muted-foreground underline"
            onClick={() => {
              setError(null);
              setMode(mode === "login" ? "signup" : "login");
            }}
          >
            {mode === "login" ? SIGN_IN.toSignup : SIGN_IN.toLogin}
          </button>
        )}
      </form>
    </main>
  );
}
