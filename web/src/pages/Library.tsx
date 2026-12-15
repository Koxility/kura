import { useQuery } from "@tanstack/react-query";
import { ChevronRight, FileVideo, Folder, FolderOpen, RefreshCw } from "lucide-react";
import { useState } from "react";
import { Link, useSearchParams } from "react-router";
import { api, type Entry, formatBytes, type LibraryRoot } from "../api";
import ui from "../ui.module.css";
import { Decode } from "../fx/Decode";
import styles from "./Library.module.css";

function address(root: number, path = "") {
  return "/library?" + new URLSearchParams({ root: String(root), path });
}

export function LibraryPage() {
  const roots = useQuery({ queryKey: ["library"], queryFn: () => api<LibraryRoot[]>("/library") });
  const [params] = useSearchParams();
  const root =
    roots.data?.find((item) => String(item.id) === params.get("root")) ?? roots.data?.[0];
  const path = root && String(root.id) === params.get("root") ? (params.get("path") ?? "") : "";
  return (
    <>
      <Decode as="h1" text="Library" />
      {roots.isPending && <p role="status">Loading libraries…</p>}
      {roots.error && (
        <p className={ui.error} role="alert">
          {roots.error.message}
        </p>
      )}
      {roots.data?.length === 0 && (
        <Link className={ui.button} to="/settings/library">
          Set up a library
        </Link>
      )}
      {root && (
        <>
          {roots.data && roots.data.length > 1 && (
            <nav aria-label="Libraries" className={styles.libraries}>
              {roots.data.map((item) => (
                <Link
                  key={item.id}
                  aria-current={root.id === item.id ? "page" : undefined}
                  to={address(item.id)}
                >
                  {item.name}
                </Link>
              ))}
            </nav>
          )}
          <Directory key={address(root.id, path)} root={root} path={path} />
        </>
      )}
    </>
  );
}

function Directory({ root, path }: { root: LibraryRoot; path: string }) {
  const [filter, setFilter] = useState("");
  const entries = useQuery({
    queryKey: ["library", root.id, path],
    queryFn: () => api<Entry[]>("/library/" + root.id + "?path=" + encodeURIComponent(path)),
    retry: false,
  });
  const parts = path ? path.split("/") : [];
  const shown = entries.data?.filter((item) =>
    item.name.toLowerCase().includes(filter.trim().toLowerCase()),
  );
  return (
    <>
      <div className={styles.tools}>
        <nav aria-label="Folder path">
          <Link to={address(root.id)} title={root.path}>
            <FolderOpen size={19} />
            {root.name}
          </Link>
          {parts.map((part, index) => {
            const to = address(root.id, parts.slice(0, index + 1).join("/"));
            return (
              <Link key={to} to={to}>
                <ChevronRight size={15} />
                {part}
              </Link>
            );
          })}
        </nav>
        <input
          className={ui.input}
          type="search"
          aria-label="Filter this folder"
          placeholder="Filter this folder"
          value={filter}
          onChange={(event) => setFilter(event.target.value)}
        />
        <button
          className={ui.ghost}
          disabled={entries.isFetching}
          aria-label="Refresh folder"
          title="Refresh folder"
          onClick={() => entries.refetch()}
        >
          <RefreshCw size={17} />
        </button>
      </div>
      {entries.isPending && (
        <p className={ui.notice} role="status">
          Reading folder…
        </p>
      )}
      {entries.error && (
        <p className={ui.error} role="alert">
          {entries.error.message}
        </p>
      )}
      {shown?.length === 0 && (
        <div className={ui.empty}>
          <FolderOpen />
          <h2>{entries.data?.length ? "No matching files or folders" : "This folder is empty"}</h2>
          {entries.data?.length ? (
            <button className={ui.button} onClick={() => setFilter("")}>
              Clear filter
            </button>
          ) : (
            <Link to="/" className={ui.button}>
              Browse titles
            </Link>
          )}
        </div>
      )}
      <ul className={styles.list}>
        {shown?.map((item) => (
          <li key={item.name}>
            {item.folder ? (
              <Link to={address(root.id, [...parts, item.name].join("/"))}>
                <Folder size={18} />
                {item.name}
                <ChevronRight size={16} />
              </Link>
            ) : (
              <div>
                <FileVideo size={18} />
                {item.name}
                <span className={ui.mono}>{formatBytes(item.size)}</span>
              </div>
            )}
          </li>
        ))}
      </ul>
    </>
  );
}
