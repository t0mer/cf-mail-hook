import { lazy, Suspense, useEffect, useState } from "react";
import { api, ApiError, UNAUTHORIZED_EVENT } from "./lib/api";
import { AppShell, type ViewId } from "./components/AppShell";
import { LoginPage } from "./components/LoginPage";
import { Spinner } from "./components/ui";

// The charts are the heaviest code, so the views load on demand. The login page stays small.
const OverviewView = lazy(() => import("./views/OverviewView").then((module) => ({ default: module.OverviewView })));
const MailView = lazy(() => import("./views/MailView").then((module) => ({ default: module.MailView })));

type AuthState =
  | { status: "checking" }
  | { status: "signed-out"; notice?: string }
  | { status: "signed-in"; user: string };

const NOT_SET_UP = "The dashboard is not set up yet. Set DASHBOARD_USER and DASHBOARD_PASSWORD on the worker.";

// The app shows the login page until the server confirms a session. Any API
// call that comes back 401 ends the session and returns here.
export function App() {
  const [auth, setAuth] = useState<AuthState>({ status: "checking" });
  const [view, setView] = useState<ViewId>("overview");

  useEffect(() => {
    let cancelled = false;
    api
      .session()
      .then((session) => {
        if (!cancelled) setAuth({ status: "signed-in", user: session.user });
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        if (error instanceof ApiError && error.status === 401) {
          setAuth({ status: "signed-out" });
        } else if (error instanceof ApiError && error.status === 404) {
          setAuth({ status: "signed-out", notice: NOT_SET_UP });
        } else {
          setAuth({ status: "signed-out", notice: "Could not reach the dashboard. Reload the page to try again." });
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    const onUnauthorized = () => setAuth({ status: "signed-out", notice: "Your session has ended. Sign in again." });
    window.addEventListener(UNAUTHORIZED_EVENT, onUnauthorized);
    return () => window.removeEventListener(UNAUTHORIZED_EVENT, onUnauthorized);
  }, []);

  const signOut = async () => {
    try {
      await api.logout();
    } finally {
      setAuth({ status: "signed-out", notice: "You have signed out." });
    }
  };

  if (auth.status === "checking") {
    return (
      <div className="flex min-h-dvh items-center justify-center text-muted-foreground" role="status">
        <Spinner label="Checking your session" />
      </div>
    );
  }

  if (auth.status === "signed-out") {
    return (
      <LoginPage
        notice={auth.notice}
        onSignedIn={(user) => {
          setView("overview");
          setAuth({ status: "signed-in", user });
        }}
      />
    );
  }

  return (
    <AppShell user={auth.user} view={view} onViewChange={setView} onSignOut={signOut}>
      <Suspense fallback={<Spinner label="Loading" />}>
        {view === "overview" ? <OverviewView /> : null}
        {view === "forwarded" ? <MailView kind="forwarded" /> : null}
        {view === "rejected" ? <MailView kind="rejected" /> : null}
      </Suspense>
    </AppShell>
  );
}
