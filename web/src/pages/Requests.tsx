import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";
import { Link } from "react-router";
import {
  api,
  describePicked,
  formatTime,
  type Defaults,
  hosterLabel,
  languageLabel,
  type Request,
  type RequestState,
  requestsQuery,
  type SeriesSummary,
  type Site,
  siteNames,
  statusQuery,
} from "../api";
import { Modal } from "../Modal";
import { Decode } from "../fx/Decode";
import ui from "../ui.module.css";

const stateNames: Record<RequestState, string> = {
  open: "Waiting for an admin",
  accepted: "Accepted",
  rejected: "Rejected",
};
const stateStyles: Record<RequestState, string> = {
  open: ui.warn,
  accepted: ui.ok,
  rejected: ui.bad,
};

/** Admins decide on every request; users follow their own. */
export function Requests({ admin }: { admin: boolean }) {
  const client = useQueryClient();
  const requests = useQuery(requestsQuery);
  const defaults = useQuery(statusQuery).data?.defaults;
  // Shows the result also when the live event for it was missed.
  const refresh = () => {
    client.invalidateQueries({ queryKey: ["requests"] });
    client.invalidateQueries({ queryKey: ["queue"] });
  };
  const decide = useMutation({
    mutationFn: ({ id, action }: { id: number; action: "accept" | "reject" | "cancel" }) =>
      api(`/requests/${id}/${action}`, "POST"),
    onSettled: refresh,
  });
  const clear = useMutation({
    mutationFn: () => api("/requests/clear", "POST"),
    onSettled: refresh,
  });
  // The sites often split a series into other seasons than TMDB, which Pelagica names.
  const whole = useMutation({
    mutationFn: (id: number) =>
      api(`/requests/${id}/picked`, "PUT", { all: true, seasons: [], episodes: [] }),
    onSettled: refresh,
  });
  const [assigning, setAssigning] = useState<Request | null>(null);
  const list = requests.data ?? [];
  const open = list.filter((request) => request.state === "open");
  const decided = list.filter((request) => request.state !== "open");

  return (
    <>
      <Decode as="h1" text="Requests" />
      <p className={ui.subtitle}>
        {admin
          ? "Accepted requests go to the queue, into the site's default library."
          : "Ask for a title on its page. An admin accepts or rejects it."}
      </p>
      {(requests.error ?? decide.error ?? clear.error ?? whole.error) && (
        <p className={ui.error} role="alert">
          {(requests.error ?? decide.error ?? clear.error ?? whole.error)?.message}
        </p>
      )}
      {assigning && (
        <AssignSeries request={assigning} onClose={() => setAssigning(null)} onAssigned={refresh} />
      )}
      {requests.isSuccess && list.length === 0 && (
        <div className={ui.empty}>
          <h2>No requests yet</h2>
          <p>
            {admin
              ? "Requests from other users will appear here for review."
              : "Choose a series and select the episodes you want."}
          </p>
          <Link className={ui.button} to="/">
            Browse titles
          </Link>
        </div>
      )}

      {open.length > 0 && (
        <>
          <h2 className={ui.section}>Open</h2>
          <ul className={ui.list}>
            {open.map((request) => (
              <Row key={request.id} request={request} admin={admin} defaults={defaults}>
                {!admin && (
                  <button
                    type="button"
                    className={ui.ghost}
                    disabled={decide.isPending}
                    aria-label={`Cancel the request for ${request.series_title}`}
                    onClick={() => decide.mutate({ id: request.id, action: "cancel" })}
                  >
                    Cancel
                  </button>
                )}
                {admin && (
                  <>
                    {request.tmdb_id != null && !request.picked.all && (
                      <button
                        type="button"
                        className={ui.ghost}
                        disabled={whole.isPending}
                        title="The sites often count seasons differently than TMDB"
                        onClick={() => whole.mutate(request.id)}
                      >
                        Whole series
                      </button>
                    )}
                    {request.tmdb_id != null && (
                      <button
                        type="button"
                        className={ui.ghost}
                        aria-label={`Assign a series to ${request.series_title}`}
                        onClick={() => setAssigning(request)}
                      >
                        {request.matched === false ? "Assign series" : "Change series"}
                      </button>
                    )}
                    <button
                      type="button"
                      className={ui.ghost}
                      disabled={decide.isPending}
                      aria-label={`Reject ${request.series_title} for ${request.user_name}`}
                      onClick={() => decide.mutate({ id: request.id, action: "reject" })}
                    >
                      Reject
                    </button>
                    <button
                      type="button"
                      className={ui.primary}
                      disabled={decide.isPending || request.matched === false}
                      aria-label={`Accept ${request.series_title} for ${request.user_name}`}
                      onClick={() => decide.mutate({ id: request.id, action: "accept" })}
                    >
                      Accept
                    </button>
                  </>
                )}
              </Row>
            ))}
          </ul>
        </>
      )}

      {decided.length > 0 && (
        <>
          <h2 className={ui.section}>Decided</h2>
          {admin && (
            <div className={ui.toolbar}>
              <button
                type="button"
                className={ui.button}
                disabled={clear.isPending}
                onClick={() => clear.mutate()}
              >
                Clear requests
              </button>
            </div>
          )}
          <ul className={ui.list}>
            {decided.map((request) => (
              <Row key={request.id} request={request} admin={admin} defaults={defaults} />
            ))}
          </ul>
        </>
      )}
    </>
  );
}

function Row({
  request,
  admin,
  defaults,
  children,
}: {
  request: Request;
  admin: boolean;
  defaults?: Defaults | null;
  children?: React.ReactNode;
}) {
  const unmatched = request.matched === false;
  const fromPelagica = request.tmdb_id != null;
  // Nothing picked shows the default that applies.
  const details = [
    fromPelagica && !request.picked.all
      ? `${describePicked(request.picked)} (as TMDB counts)`
      : describePicked(request.picked),
    languageLabel(request.language, defaults),
    hosterLabel(request.hoster, defaults),
    unmatched ? "Not found on a site" : siteNames[request.site],
    fromPelagica && "from Pelagica",
    admin && `by ${request.user_name}`,
    formatTime(request.created_at),
  ].filter(Boolean);

  return (
    <li className={ui.row}>
      <div className={ui.grow}>
        {unmatched ? (
          <span>{request.series_title}</span>
        ) : (
          <Link to={`/series/${request.site}/${request.slug}`}>{request.series_title}</Link>
        )}
        <p className={`${ui.muted} ${ui.small}`}>{details.join(" · ")}</p>
      </div>
      {/* Admins act on open requests; everyone else sees where it stands. */}
      {/* Open requests: admins decide, the user who asked can still cancel. */}
      {!admin && <span className={stateStyles[request.state]}>{stateNames[request.state]}</span>}
      {request.state === "open"
        ? children
        : admin && <span className={stateStyles[request.state]}>{stateNames[request.state]}</span>}
    </li>
  );
}

/** Picks the series a request from Pelagica is for, from a search on the sites. */
function AssignSeries({
  request,
  onClose,
  onAssigned,
}: {
  request: Request;
  onClose: () => void;
  onAssigned: () => void;
}) {
  const sites = useQuery(statusQuery).data?.sites ?? [];
  const [site, setSite] = useState<Site>(request.site);
  const [term, setTerm] = useState(request.series_title);
  const [asked, setAsked] = useState("");
  const found = useQuery({
    queryKey: ["search", site, asked],
    queryFn: () => api<SeriesSummary[]>(`/search?site=${site}&q=${encodeURIComponent(asked)}`),
    enabled: asked !== "",
  });
  const assign = useMutation({
    mutationFn: (slug: string) => api(`/requests/${request.id}/match`, "POST", { site, slug }),
    onSuccess: () => {
      onAssigned();
      onClose();
    },
  });

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    setAsked(term.trim());
  }

  return (
    <Modal
      title={`Series for ${request.series_title}`}
      lead="Search a site and pick the series this request is for. Kura remembers it for later requests of the title."
      onClose={onClose}
      locked={assign.isPending}
    >
      <form className={ui.toolbar} onSubmit={onSubmit}>
        <select
          className={ui.input}
          value={site}
          onChange={(event) => setSite(event.target.value as Site)}
          aria-label="Site"
        >
          {sites.map((id) => (
            <option key={id} value={id}>
              {siteNames[id]}
            </option>
          ))}
        </select>
        <input
          className={ui.input}
          value={term}
          onChange={(event) => setTerm(event.target.value)}
          aria-label="Title"
        />
        <button className={ui.button}>Search</button>
      </form>
      {found.isFetching && <p className={ui.muted}>Searching…</p>}
      {(found.error ?? assign.error) && (
        <p className={ui.error} role="alert">
          {(found.error ?? assign.error)?.message}
        </p>
      )}
      {found.data && found.data.length === 0 && <p className={ui.muted}>Nothing found.</p>}
      {found.data && found.data.length > 0 && (
        <ul className={ui.list}>
          {found.data.map((series) => (
            <li key={series.slug} className={ui.row}>
              <span className={ui.grow}>{series.title}</span>
              <button
                type="button"
                className={ui.primary}
                disabled={assign.isPending}
                onClick={() => assign.mutate(series.slug)}
              >
                Pick
              </button>
            </li>
          ))}
        </ul>
      )}
    </Modal>
  );
}
