import { useId, useRef, useState, type FormEvent } from "react";
import { Eye, EyeOff, Mail, ShieldAlert } from "lucide-react";
import { api, ApiError } from "../lib/api";
import { Button, Card, Input, Label, Spinner } from "./ui";

interface LoginPageProps {
  notice?: string;
  onSignedIn: (user: string) => void;
}

interface FieldErrors {
  username?: string;
  password?: string;
}

// Signing in does not reveal which field was wrong; the server says only
// "Invalid username or password".
export function LoginPage({ notice, onSignedIn }: LoginPageProps) {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [errors, setErrors] = useState<FieldErrors>({});
  const [serverError, setServerError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const usernameRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);
  const usernameId = useId();
  const passwordId = useId();
  const usernameErrorId = `${usernameId}-error`;
  const passwordErrorId = `${passwordId}-error`;

  const validate = (): FieldErrors => {
    const next: FieldErrors = {};
    if (!username.trim()) next.username = "Enter your username.";
    if (!password) next.password = "Enter your password.";
    return next;
  };

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submitting) return;
    const found = validate();
    setErrors(found);
    setServerError(null);
    if (found.username) {
      usernameRef.current?.focus();
      return;
    }
    if (found.password) {
      passwordRef.current?.focus();
      return;
    }

    setSubmitting(true);
    try {
      const session = await api.login(username.trim(), password);
      onSignedIn(session.user);
    } catch (error) {
      setPassword("");
      passwordRef.current?.focus();
      if (error instanceof ApiError && error.status === 401) {
        setServerError("That username and password do not match. Check them and try again.");
      } else if (error instanceof ApiError && error.status === 404) {
        setServerError("The dashboard is not set up yet. Set DASHBOARD_USER and DASHBOARD_PASSWORD on the worker.");
      } else {
        setServerError("Could not reach the dashboard. Check your connection and try again.");
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <main id="main" className="flex min-h-dvh items-center justify-center bg-muted/40 px-4 py-10">
      <div className="w-full max-w-sm">
        <div className="mb-6 flex flex-col items-center gap-3 text-center">
          <span className="flex size-12 items-center justify-center rounded-2xl bg-primary text-primary-foreground shadow-sm">
            <Mail className="size-6" aria-hidden="true" />
          </span>
          <h1 className="text-2xl font-semibold tracking-tight">Mailhook</h1>
          <p className="text-sm text-muted-foreground">Sign in to view the email log.</p>
        </div>

        <Card className="p-6 shadow-md">
          {notice ? (
            <p role="status" className="mb-4 rounded-lg bg-muted px-3 py-2 text-sm text-muted-foreground">
              {notice}
            </p>
          ) : null}

          {serverError ? (
            <p role="alert" className="mb-4 flex gap-2 rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive">
              <ShieldAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
              <span>{serverError}</span>
            </p>
          ) : null}

          <form noValidate onSubmit={submit} className="flex flex-col gap-4" aria-busy={submitting}>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={usernameId}>Username</Label>
              <Input
                ref={usernameRef}
                id={usernameId}
                name="username"
                autoComplete="username"
                autoCapitalize="none"
                spellCheck={false}
                value={username}
                disabled={submitting}
                aria-invalid={errors.username ? true : undefined}
                aria-describedby={errors.username ? usernameErrorId : undefined}
                onChange={(event) => setUsername(event.target.value)}
              />
              {errors.username ? (
                <p id={usernameErrorId} className="text-xs text-destructive">
                  {errors.username}
                </p>
              ) : null}
            </div>

            <div className="flex flex-col gap-1.5">
              <Label htmlFor={passwordId}>Password</Label>
              <div className="relative">
                <Input
                  ref={passwordRef}
                  id={passwordId}
                  name="password"
                  type={showPassword ? "text" : "password"}
                  autoComplete="current-password"
                  value={password}
                  disabled={submitting}
                  className="pr-11"
                  aria-invalid={errors.password ? true : undefined}
                  aria-describedby={errors.password ? passwordErrorId : undefined}
                  onChange={(event) => setPassword(event.target.value)}
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((shown) => !shown)}
                  aria-label={showPassword ? "Hide password" : "Show password"}
                  aria-pressed={showPassword}
                  disabled={submitting}
                  className="absolute inset-y-0 right-0 flex w-11 items-center justify-center rounded-r-lg text-muted-foreground hover:text-foreground disabled:opacity-50"
                >
                  {showPassword ? <EyeOff className="size-4" aria-hidden="true" /> : <Eye className="size-4" aria-hidden="true" />}
                </button>
              </div>
              {errors.password ? (
                <p id={passwordErrorId} className="text-xs text-destructive">
                  {errors.password}
                </p>
              ) : null}
            </div>

            <Button type="submit" disabled={submitting} className="mt-2 w-full">
              {submitting ? <Spinner label="Signing in" /> : "Sign in"}
            </Button>
          </form>
        </Card>

        <p className="mt-6 text-center text-xs text-muted-foreground">Only the operator of this worker can sign in.</p>
      </div>
    </main>
  );
}
