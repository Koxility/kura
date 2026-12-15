import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Component, type FormEvent, lazy, type ReactNode, Suspense, useState } from "react";
import { Navigate, Route, Routes, useLocation } from "react-router";
import { type Account, accountQuery, api, type Status, statusQuery, type User } from "./api";
import { SavedProvider } from "./saved";
import { SavedPage } from "./pages/SeriesGrid";
import { Navigation } from "./Navigation";
import styles from "./App.module.css";
import { Auth } from "./pages/Auth";
import { ConfirmEmail } from "./pages/ConfirmEmail";
import { Home } from "./pages/Home";
import { LibrarySetup } from "./pages/LibrarySetup";
import { Register } from "./pages/Register";
import { ResetPassword } from "./pages/Reset";
import { Modal } from "./Modal";
import { useLiveQueue } from "./queue/useLiveQueue";
import { ThemeEffects } from "./ThemeEffects";
import ui from "./ui.module.css";
import { AsciiField } from "./fx/AsciiField";
import { Spinner } from "./fx/Decode";

const AutoSyncPage = lazy(() =>
  import("./pages/AutoSync").then((m) => ({ default: m.AutoSyncPage })),
);
const CalendarPage = lazy(() =>
  import("./pages/Calendar").then((m) => ({ default: m.CalendarPage })),
);
const LibraryPage = lazy(() => import("./pages/Library").then((m) => ({ default: m.LibraryPage })));
const Queue = lazy(() => import("./pages/Queue").then((m) => ({ default: m.Queue })));
const Requests = lazy(() => import("./pages/Requests").then((m) => ({ default: m.Requests })));
const SeriesPage = lazy(() =>
  import("./pages/SeriesPage").then((m) => ({ default: m.SeriesPage })),
);
const SettingsPage = lazy(() =>
  import("./pages/Settings").then((m) => ({ default: m.SettingsPage })),
);

export function App() {
  const status = useQuery(statusQuery);
  const { pathname } = useLocation();
  // A reset link opens this page whether or not someone is logged in on this device.
  if (pathname === "/reset-password") return <ResetPassword />;
  // An invite link, likewise; without a valid invite the page offers nothing.
  if (pathname === "/register") return <Register />;
  // The link that confirms a new email address, likewise.
  if (pathname === "/confirm-email") return <ConfirmEmail />;
  if (status.isPending)
    return (
      <div className={styles.boot}>
        <AsciiField className={styles.bootField} size={9} />
        <Spinner label="Connecting to Kura" />
      </div>
    );
  if (status.isError) {
    return (
      <div className={styles.centered} role="alert">
        <div>
          <p>Kura's server is not answering.</p>
          <button
            type="button"
            className={ui.button}
            disabled={status.isFetching}
            onClick={() => status.refetch()}
          >
            Try again
          </button>
        </div>
      </div>
    );
  }
  if (!status.data.user) {
    return <Auth setup={status.data.needs_setup} passwordReset={status.data.password_reset} />;
  }
  return <Shell status={status.data} />;
}

function Shell({ status }: { status: Status }) {
  useLiveQueue();
  const client = useQueryClient();
  const logout = useMutation({
    mutationFn: () => api("/logout", "POST"),
    // Reset, not just clear: the status is fetched again and brings up the login.
    onSuccess: () => client.resetQueries(),
  });
  const user = status.user!;
  const admin = user.role === "admin";
  return (
    <div className={styles.shell}>
      <Navigation status={status} logout={() => logout.mutate()} />
      <ThemeEffects />
      <main className={styles.main}>
        <EmailPrompt />
        {status.needs_library && admin ? (
          <LibrarySetup suggestedPath={status.suggested_library_path} />
        ) : (
          <SavedProvider key={user.id} userId={user.id}>
            <Pages needsLibrary={status.needs_library} user={user} />
          </SavedProvider>
        )}
      </main>
      <Footer status={status} />
    </div>
  );
}

/** Asks once, after login, in a centred modal, for an email address to send a reset link to;
 *  the server only asks while mail is set up. Optional: "Not now" (or closing it) ends it for
 *  good, on every device. Right after logging in no password is needed; later the server asks
 *  for it and the card shows the field. The address counts once the link mailed to it is
 *  opened, which the card says before it closes. */
function EmailPrompt() {
  const client = useQueryClient();
  const account = useQuery(accountQuery);
  const { pathname } = useLocation();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [needsPassword, setNeedsPassword] = useState(false);
  const [sent, setSent] = useState("");
  const done = (next?: Account) => {
    if (next) client.setQueryData(accountQuery.queryKey, next);
    else client.invalidateQueries({ queryKey: accountQuery.queryKey });
  };
  const save = useMutation({
    mutationFn: () => api<Account>("/account/email", "PUT", { email, password }),
    onSuccess: (next) => {
      setSent(next.pending_email ?? "");
      done(next);
    },
    onError: (error) => {
      if (error.message.includes("password")) setNeedsPassword(true);
    },
  });
  const skip = useMutation({
    mutationFn: () => api("/account/email/skip", "POST"),
    onSuccess: () => done(),
  });
  if (sent) {
    return (
      <Modal
        title="Check your inbox"
        lead={`A link went to ${sent}. Open it to confirm the address; until then, reset links do not go there. It works for 24 hours.`}
        onClose={() => setSent("")}
      >
        <div className={ui.modalActions}>
          <button type="button" className={ui.primary} onClick={() => setSent("")}>
            OK
          </button>
        </div>
      </Modal>
    );
  }
  // The account page has its own email field.
  if (!account.data?.ask_email || pathname === "/settings/account") return null;

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    save.mutate();
  }

  return (
    <Modal
      title="Add an email address"
      lead="If you forget your password, a link to choose a new one is sent there. Optional; you can add it later under Settings → Account."
      onClose={() => skip.mutate()}
      locked={save.isPending || skip.isPending}
    >
      <form onSubmit={onSubmit}>
        <label className={ui.field}>
          Email
          <input
            className={ui.input}
            type="email"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            placeholder="you@example.org"
            autoComplete="email"
            required
            autoFocus
          />
        </label>
        {needsPassword && (
          <label className={ui.field}>
            Current password
            <input
              className={ui.input}
              type="password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              autoComplete="current-password"
              required
            />
          </label>
        )}
        {(save.isError || skip.isError) && (
          <p className={ui.error} role="alert">
            {(save.error ?? skip.error)?.message}
          </p>
        )}
        <div className={ui.modalActions}>
          <button className={ui.primary} disabled={save.isPending}>
            Save email
          </button>
          <button
            type="button"
            className={ui.ghost}
            disabled={skip.isPending}
            onClick={() => skip.mutate()}
          >
            Not now
          </button>
        </div>
      </form>
    </Modal>
  );
}

/** Copyright, version and the commit the build came from; the version only once logged in. */
function Footer({ status }: { status: Status }) {
  const { version, commit } = status;
  return (
    <footer className={styles.footer}>
      <a href={status.repository} target="_blank" rel="noreferrer" aria-label="Kura on GitHub">
        © {new Date().getFullYear()} Koxility ↗
      </a>
      {version && (
        <>
          <span aria-hidden="true">·</span>
          <a
            href={`${status.repository}/releases/tag/v${version}`}
            target="_blank"
            rel="noreferrer"
          >
            Kura v{version}
          </a>
        </>
      )}
      {commit && (
        <>
          <span aria-hidden="true">·</span>
          {commit !== "unknown" ? (
            <a
              className={styles.commit}
              href={`${status.repository}/commit/${commit}`}
              target="_blank"
              rel="noreferrer"
              title="The commit this build came from"
            >
              {commit}
            </a>
          ) : (
            <span className={styles.commit}>{commit}</span>
          )}
        </>
      )}
    </footer>
  );
}

// An open tab may still reference an old page chunk after the server updates.
class PageBoundary extends Component<{ children: ReactNode }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div className={ui.notice} role="alert">
        <p>This page could not load. Reload to get the current version of Kura.</p>
        <button type="button" className={ui.button} onClick={() => window.location.reload()}>
          Reload
        </button>
      </div>
    );
  }
}

function Pages({ needsLibrary, user }: { needsLibrary: boolean; user: User }) {
  const { pathname } = useLocation();
  return (
    <>
      {needsLibrary && (
        <p className={ui.notice} role="status">
          An admin needs to set up a library before anything can be downloaded.
        </p>
      )}
      <PageBoundary key={pathname.split("/")[1]}>
        <div className={styles.enter}>
          <Suspense fallback={<Spinner />}>
            <Routes>
              <Route path="/" element={<Home />} />
              <Route path="/saved" element={<SavedPage />} />
              <Route path="/series/:site/:slug" element={<SeriesPage />} />
              {user.role === "admin" && (
                <>
                  <Route path="/library" element={<LibraryPage />} />
                  <Route path="/auto-sync" element={<AutoSyncPage />} />
                </>
              )}
              <Route path="/settings/:section?/:part?" element={<SettingsPage user={user} />} />
              <Route path="/calendar" element={<CalendarPage />} />
              <Route path="/queue" element={<Queue admin={user.role === "admin"} />} />
              <Route path="/requests" element={<Requests admin={user.role === "admin"} />} />
              <Route path="*" element={<Navigate to="/" replace />} />
            </Routes>
          </Suspense>
        </div>
      </PageBoundary>
    </>
  );
}
