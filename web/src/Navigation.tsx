import { useQuery } from "@tanstack/react-query";
import { ChevronDown, Menu, Search, X } from "lucide-react";
import {
  type CSSProperties,
  type PointerEvent,
  type RefObject,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { Link, NavLink, useLocation, useNavigate, useSearchParams } from "react-router";
import { jobsQuery, requestsQuery, type Status } from "./api";
import styles from "./App.module.css";
import { Decode } from "./fx/Decode";
import { KuraMark } from "./fx/KuraMark";

/** The 蔵 mark and the wordmark; the word decodes again on hover. */
export function Brand() {
  const [hovers, setHovers] = useState(0);
  return (
    <Link
      to="/"
      className={styles.brand}
      aria-label="Kura"
      onPointerEnter={() => setHovers((count) => count + 1)}
    >
      <KuraMark size={26} className={styles.mark} />
      <Decode text="Kura" replay={hovers} duration={420} />
    </Link>
  );
}

/** A bar under the current page's link that slides to the next one, and a soft pill that
 *  follows the pointer across the links. */
function useIndicator(nav: RefObject<HTMLElement | null>, deps: unknown[]) {
  const [style, setStyle] = useState<CSSProperties>({});
  useLayoutEffect(() => {
    const element = nav.current;
    if (!element) return;
    const place = () => {
      const current = element.querySelector<HTMLElement>("a[aria-current]");
      setStyle(
        (previous) =>
          ({
            ...previous,
            "--bar-x": current ? `${current.offsetLeft}px` : "0px",
            "--bar-w": current ? `${current.offsetWidth}px` : "0px",
            "--bar-o": current ? 1 : 0,
          }) as CSSProperties,
      );
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(element);
    return () => observer.disconnect();
  }, deps);
  const hover = (event: PointerEvent<HTMLElement>) => {
    const link = (event.target as HTMLElement).closest("a");
    setStyle(
      (previous) =>
        ({
          ...previous,
          ...(link
            ? {
                "--pill-x": `${link.offsetLeft}px`,
                "--pill-w": `${link.offsetWidth}px`,
                "--pill-o": 1,
              }
            : { "--pill-o": 0 }),
        }) as CSSProperties,
    );
  };
  const leave = () => setStyle((previous) => ({ ...previous, "--pill-o": 0 }) as CSSProperties);
  return { style, hover, leave };
}

const pages = [
  { path: "/", title: "Discover" },
  { path: "/library", title: "Library", admin: true },
  { path: "/queue", title: "Queue" },
  { path: "/calendar", title: "Calendar" },
  { path: "/saved", title: "Saved" },
  { path: "/requests", title: "Requests" },
  { path: "/auto-sync", title: "Auto-Sync", admin: true },
  { path: "/settings", title: "Settings" },
];

export function Navigation({ status, logout }: { status: Status; logout: () => void }) {
  const { pathname, key } = useLocation();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const user = status.user!;
  const admin = user.role === "admin";
  const open = useQuery({
    ...requestsQuery,
    enabled: admin,
    select: (rows) => rows.filter((r) => r.state === "open").length,
  }).data;
  const active = useQuery({
    ...jobsQuery,
    refetchInterval: false,
    select: (view) =>
      view.jobs.filter((job) => job.state === "running" || job.state === "queued").length,
  }).data;
  const [expanded, setExpanded] = useState(false);
  const header = useRef<HTMLElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const account = useRef<HTMLDetailsElement>(null);
  const nav = useRef<HTMLElement>(null);
  const current = pathname.startsWith("/series/") ? pathname.split("/")[2] : params.get("site");
  const [lastSite, setLastSite] = useState(current);
  const site =
    status.sites.find((s) => s === (current ?? (pathname === "/" ? null : lastSite))) ??
    status.sites[0];
  const home = site ? "/?site=" + site : "/";
  useEffect(() => {
    if (site) setLastSite(site);
  }, [site]);
  const indicator = useIndicator(nav, [pathname, admin, open, active]);
  useEffect(() => {
    setExpanded(false);
    if (account.current) account.current.open = false;
    window.scrollTo(0, 0);
  }, [key]);
  useEffect(() => {
    function outside(event: Event) {
      if (!(event.target instanceof Node)) return;
      if (!header.current?.contains(event.target)) setExpanded(false);
      if (account.current && !account.current.contains(event.target)) account.current.open = false;
    }
    function keyboard(event: KeyboardEvent) {
      if (event.key === "Escape") {
        if (account.current?.open) {
          account.current.open = false;
          account.current.querySelector("summary")?.focus();
        } else if (expanded) {
          setExpanded(false);
          toggle.current?.focus();
        }
      }
      if (
        event.key !== "/" ||
        event.metaKey ||
        event.altKey ||
        event.ctrlKey ||
        document.querySelector("dialog[open]")
      )
        return;
      if (
        event.target instanceof HTMLElement &&
        (event.target.isContentEditable || event.target.closest("input,textarea,select"))
      )
        return;
      event.preventDefault();
      const input = document.querySelector<HTMLInputElement>("input[name=q]");
      if (input) {
        input.select();
        input.scrollIntoView({ block: "center" });
      } else if (site) navigate(home, { state: { search: true } });
    }
    document.addEventListener("keydown", keyboard);
    document.addEventListener("pointerdown", outside);
    document.addEventListener("focusin", outside);
    return () => {
      document.removeEventListener("keydown", keyboard);
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("focusin", outside);
    };
  }, [expanded, home, navigate, site]);
  return (
    <header className={styles.header} ref={header}>
      <div className={styles.bar}>
        <Brand />
        <button
          ref={toggle}
          className={styles.menu}
          aria-label="Menu"
          aria-expanded={expanded}
          aria-controls="primary"
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? <X size={21} /> : <Menu size={21} />}
        </button>
        <nav
          ref={nav}
          className={styles.links}
          id="primary"
          aria-label="Main"
          data-expanded={expanded}
          style={indicator.style}
          onPointerOver={indicator.hover}
          onPointerLeave={indicator.leave}
        >
          {pages
            .filter((page) => admin || !page.admin)
            .map(({ path, title }) => {
              const count = path === "/requests" && admin ? open : path === "/queue" ? active : 0;
              return (
                <NavLink key={path} to={path === "/" ? home : path}>
                  {title}
                  {!!count && (
                    <span className={styles.count} data-live={path === "/queue"}>
                      {count}
                    </span>
                  )}
                </NavLink>
              );
            })}
        </nav>
        <div className={styles.tools}>
          {pathname !== "/" && site && (
            <Link to={home} state={{ search: true }} aria-label="Search" title="Search (/)">
              <Search size={18} />
            </Link>
          )}
          <details
            ref={account}
            onToggle={(event) => {
              if (event.currentTarget.open) setExpanded(false);
            }}
          >
            <summary>
              <span>{user.name}</span>
              <ChevronDown size={15} />
            </summary>
            <div className={styles.options}>
              <Link to="/settings/account">Account</Link>
              <a href={status.repository} target="_blank" rel="noreferrer">
                GitHub ↗
              </a>
              {status.latest_version && (
                <a href={status.repository + "/releases/tag/v" + status.latest_version}>
                  Update to {status.latest_version}
                </a>
              )}
              <button type="button" onClick={logout}>
                Logout
              </button>
            </div>
          </details>
        </div>
      </div>
    </header>
  );
}
