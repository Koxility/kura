import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Component, type FormEvent, lazy, type ReactNode, Suspense, useState } from "react";
import { Link, Navigate, NavLink, Route, Routes, useLocation } from "react-router";
import {
  type Account,
  accountQuery,
  api,
  requestsQuery,
  type Status,
  statusQuery,
  type User,
} from "./api";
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

const AutoSyncPage = lazy(() => import("./pages/AutoSync").then((m) => ({ default: m.AutoSyncPage })));
const CalendarPage = lazy(() => import("./pages/Calendar").then((m) => ({ default: m.CalendarPage })));
const LibraryPage = lazy(() => import("./pages/Library").then((m) => ({ default: m.LibraryPage })));
const Queue = lazy(() => import("./pages/Queue").then((m) => ({ default: m.Queue })));
const Requests = lazy(() => import("./pages/Requests").then((m) => ({ default: m.Requests })));
const SeriesPage = lazy(() => import("./pages/SeriesPage").then((m) => ({ default: m.SeriesPage })));
const SettingsPage = lazy(() => import("./pages/Settings").then((m) => ({ default: m.SettingsPage })));

const pages = [
  { path: "/", title: "Home" },
  { path: "/library", title: "Library", admin: true },
  { path: "/calendar", title: "Calendar" },
  { path: "/auto-sync", title: "Auto-Sync", admin: true },
  { path: "/queue", title: "Queue" },
  { path: "/requests", title: "Request" },
  { path: "/settings", title: "Settings" },
];

export function App() {
  const status = useQuery(statusQuery);
  const { pathname } = useLocation();
  // A reset link opens this page whether or not someone is logged in on this device.
  if (pathname === "/reset-password") return <ResetPassword />;
  // An invite link, likewise; without a valid invite the page offers nothing.
  if (pathname === "/register") return <Register />;
  // The link that confirms a new email address, likewise.
  if (pathname === "/confirm-email") return <ConfirmEmail />;
  if (status.isPending) return <p className={styles.centered} role="status">Connecting to Kura…</p>;
  if (status.isError) {
    return (
      <div className={styles.centered} role="alert">
        <div>
          <p>Kura's server is not answering.</p>
          <button type="button" className={ui.button} disabled={status.isFetching} onClick={() => status.refetch()}>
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
  const requests = useQuery({ ...requestsQuery, enabled: admin });
  const open = requests.data?.filter((request) => request.state === "open").length ?? 0;

  return (
    <>
      <header className={styles.bar}>
        <div className={styles.brand}>
          <Link to="/" className={styles.wordmark}>
            Kura
          </Link>
          {status.latest_version && (
            <a
              className={styles.update}
              href={`${status.repository}/releases/tag/v${status.latest_version}`}
              target="_blank"
              rel="noreferrer"
              title={`Kura ${status.latest_version} is available`}
            >
              Update
            </a>
          )}
        </div>
        <nav className={styles.nav} aria-label="Main">
          <div className={styles.links}>
          {pages
            .filter((page) => admin || !page.admin)
            .map((page) => (
              <NavLink key={page.path} to={page.path} end={page.path === "/"} className={styles.link}>
                {page.title}
                {page.path === "/requests" && admin && open > 0 && (
                  <span className={styles.count} aria-label={`${open} open`}>
                    {open}
                  </span>
                )}
              </NavLink>
            ))}
          </div>
          <a
            className={styles.icon}
            href={status.repository}
            target="_blank"
            rel="noreferrer"
            aria-label="Kura on GitHub"
          >
            <svg width="18" height="18" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
              <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27s1.36.09 2 .27c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8Z" />
            </svg>
          </a>
          <span className={styles.user}>{user.name}</span>
          <button type="button" className={ui.ghost} onClick={() => logout.mutate()}>
            Logout
          </button>
        </nav>
      </header>
      <ThemeEffects />
      <main className={styles.main}>
        <EmailPrompt />
        {status.needs_library && admin ? (
          <LibrarySetup suggestedPath={status.suggested_library_path} />
        ) : (
          <Pages needsLibrary={status.needs_library} user={user} />
        )}
      </main>
      <Footer status={status} />
    </>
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
      <span>© {new Date().getFullYear()} Koxility</span>
      {version && (
        <>
          <span aria-hidden="true">·</span>
          <a href={`${status.repository}/releases/tag/v${version}`} target="_blank" rel="noreferrer">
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
        <Suspense fallback={<p className={ui.notice} role="status">Loading…</p>}>
          <Routes>
            <Route path="/" element={<Home />} />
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
      </PageBoundary>
    </>
  );
}
