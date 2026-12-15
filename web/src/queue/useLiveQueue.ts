import { useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import type { LiveEvent, QueueView } from "../api";

/** The download speed is the average over this many milliseconds. */
const SPEED_WINDOW = 10_000;
/** No speed is shown before the reports span this long. */
const SPEED_MIN_SPAN = 2_000;

/** Keeps the cached queue current from the server's event stream. */
export function useLiveQueue() {
  const client = useQueryClient();
  useEffect(() => {
    // Recent byte counts per download. ffmpeg writes a stream part by part, so two reports in
    // a row often show the same count; the speed is taken over several seconds instead.
    const seen = new Map<number, { bytes: number; at: number }[]>();
    let source: EventSource | undefined;
    let reconnect: number | undefined;
    let pending: number | undefined;
    // One snapshot per burst, even when many workers finish in the same tick.
    const queueChanged = () => {
      if (pending !== undefined) return;
      pending = window.setTimeout(() => {
        pending = undefined;
        client.invalidateQueries({ queryKey: ["queue"] });
        client.invalidateQueries({ queryKey: ["downloaded"] });
        client.invalidateQueries({ queryKey: ["library"] });
      }, 120);
    };
    const refresh = () => {
      client.invalidateQueries({ queryKey: ["queue"] });
      client.invalidateQueries({ queryKey: ["requests"] });
      // A finished download changes what shows as downloaded.
      client.invalidateQueries({ queryKey: ["downloaded"] });
      client.invalidateQueries({ queryKey: ["library"] });
    };
    const connect = () => {
      window.clearTimeout(reconnect);
      source?.close();
      source = new EventSource("/api/v1/events");
      // Events sent while the stream was down are lost, e.g. while a phone slept or the tab
      // was in the background, so every new connection reads everything live again.
      source.onopen = () => {
        seen.clear();
        refresh();
      };
      // The browser reconnects by itself after a dropped connection, but gives up for good
      // when the server answers with an error, e.g. a proxy while Kura restarts.
      source.onerror = () => {
        if (source?.readyState !== EventSource.CLOSED) return;
        window.clearTimeout(reconnect);
        reconnect = window.setTimeout(connect, 5000);
      };
      source.onmessage = onMessage;
    };
    const disconnect = () => {
      window.clearTimeout(reconnect);
      source?.close();
      source = undefined;
      window.clearTimeout(pending);
      pending = undefined;
      seen.clear();
    };
    // A browser keeps only six connections to a server over plain HTTP. A stream held open by
    // every background tab leaves none for loading pages, so only a visible tab listens.
    const onVisibility = () => {
      if (document.visibilityState === "visible") {
        if (!source) connect();
      } else {
        disconnect();
      }
    };
    const onMessage = (message: MessageEvent<string>) => {
      let event: LiveEvent;
      try {
        event = JSON.parse(message.data);
      } catch {
        queueChanged();
        return;
      }
      if (event?.type === "queue_changed") {
        queueChanged();
        return;
      }
      if (event?.type === "requests_changed") {
        client.invalidateQueries({ queryKey: ["requests"] });
        return;
      }
      if (
        event?.type !== "progress" ||
        !Number.isFinite(event.bytes) ||
        !Number.isFinite(event.fraction)
      )
        return;
      const view = client.getQueryData<QueueView>(["queue"]);
      if (!view) return;
      const index = view.jobs.findIndex((job) => job.id === event.id);
      if (view.jobs[index]?.state !== "running") {
        queueChanged();
        return;
      }
      const now = performance.now();
      // A long-running tab only needs samples within the current speed window.
      for (const [id, reports] of seen) {
        if (now - reports[reports.length - 1].at > SPEED_WINDOW) seen.delete(id);
      }
      let samples = seen.get(event.id) ?? [];
      // Fewer bytes than before: a new try started from nothing.
      const restarted = samples.length > 0 && event.bytes < samples[samples.length - 1].bytes;
      if (restarted) samples = [];
      samples.push({ bytes: event.bytes, at: now });
      samples = samples.filter((sample) => now - sample.at <= SPEED_WINDOW);
      seen.set(event.id, samples);
      const oldest = samples[0];
      const speed =
        now - oldest.at >= SPEED_MIN_SPAN
          ? ((event.bytes - oldest.bytes) * 1000) / (now - oldest.at)
          : undefined;
      const jobs = view.jobs.slice();
      jobs[index] = {
        ...jobs[index],
        progress: Math.max(0, Math.min(1, event.fraction)),
        bytes: event.bytes,
        speed,
      };
      client.setQueryData<QueueView>(["queue"], { ...view, jobs });
    };
    if (document.visibilityState === "visible") connect();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      disconnect();
    };
  }, [client]);
}
