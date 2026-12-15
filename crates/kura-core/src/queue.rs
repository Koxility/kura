//! Queue policy and the worker lifecycle. Site and download logic stays in Core.
use kura_domain::{EpisodeId, Job, JobState, QueueAction, SiteId};
use kura_store::NewJob;
use std::{
    collections::{HashMap, HashSet},
    path::{Path, PathBuf},
    sync::{Arc, MutexGuard, PoisonError},
};
use tokio::task::AbortHandle;

use super::{
    Choices, Core, CoreError, Event, GATE_RETRY, MOST_EPISODES, Result, Selection, auth,
    check_picked, downloaded, library_dir, met_the_check,
};

pub(super) type Workers = HashMap<i64, Worker>;

pub(super) struct Worker {
    // None until the cancelled task has released its partial file and exited.
    handle: Option<AbortHandle>,
    season: Option<PathBuf>,
}

fn stop(workers: &mut Workers, id: i64) {
    if let Some(handle) = workers.get_mut(&id).and_then(|worker| worker.handle.take()) {
        handle.abort();
    }
}

impl Core {
    // Record the actual target, including old library layouts. A job that never
    // reaches the downloader cannot leave any directories behind.
    pub(super) fn note_target(&self, id: i64, target: &Path) {
        if let Some(worker) = self.running().get_mut(&id) {
            worker.season = target.parent().map(Path::to_owned);
        }
    }

    fn prune_cancelled(&self, season: &Path, workers: &Workers) {
        if workers
            .values()
            .any(|other| other.season.as_deref() == Some(season))
        {
            return;
        }
        let Some(series) = season.parent() else {
            return;
        };
        let Some(parent) = series.parent() else {
            return;
        };
        let Ok(settings) = self.store.settings() else {
            return;
        };
        let allowed = settings.libraries.iter().any(|lib| {
            parent == lib.path || (parent == lib.path.join("Series") && !parent.is_symlink())
        });
        if !allowed
            || series.is_symlink()
            || season.is_symlink()
            || settings
                .libraries
                .iter()
                .any(|lib| series == lib.path || season == lib.path)
        {
            return;
        }
        // Never walk a directory tree. rmdir atomically refuses even a single
        // hidden file, sibling episode, sidecar or another worker's partial.
        for path in [season, series] {
            match std::fs::remove_dir(path) {
                Ok(()) => self.forget_scan(),
                Err(err) if err.kind() == std::io::ErrorKind::NotFound => continue,
                Err(err) if err.kind() == std::io::ErrorKind::DirectoryNotEmpty => break,
                Err(err) => {
                    tracing::warn!("could not remove empty folder {}: {err}", path.display());
                    break;
                }
            }
        }
    }

    pub fn queue_paused(&self) -> Result<bool> {
        Ok(self.store.queue_paused()?)
    }

    pub fn set_queue_paused(&self, paused: bool) -> Result<()> {
        if self.store.set_queue_paused(paused)? {
            self.changed();
        }
        Ok(())
    }

    pub fn visible_jobs(&self) -> Result<Vec<Job>> {
        Ok(self.store.visible_jobs()?)
    }

    pub fn update_queue(&self, action: QueueAction, ids: &[i64], user: i64) -> Result<usize> {
        if ids.is_empty() || ids.len() > MOST_EPISODES || ids.iter().any(|id| *id <= 0) {
            return Err(CoreError::Invalid("supply 1 to 5000 positive job IDs"));
        }
        // A worker cannot claim a job between its cancellation and the abort.
        let mut running = self.running();
        let changed = self.store.update_queue(action, ids, user, auth::now())?;
        if action == QueueAction::Cancel {
            for id in &changed {
                stop(&mut running, *id);
            }
        }
        if !changed.is_empty() {
            self.changed();
        }
        Ok(changed.len())
    }

    pub fn jobs(&self) -> Result<Vec<Job>> {
        Ok(self.store.jobs()?)
    }

    /// Queues episodes and returns how many were new. Episodes that are already queued,
    /// running or downloaded are skipped; a finished download whose file is gone is queued
    /// again.
    pub async fn enqueue(
        self: &Arc<Self>,
        site: SiteId,
        slug: &str,
        selection: Selection,
        choices: &Choices,
        user_id: i64,
    ) -> Result<usize> {
        let source = self.site(site)?;
        self.check_choices(choices)?;
        let dir = library_dir(&self.store.settings()?, site, choices.library.as_deref())?;

        let series = source.series(slug).await?;
        // The site's own ID wins; without one, the user's answer, else none.
        let imdb_id = series
            .imdb_id
            .as_deref()
            .or(choices.imdb_id.as_deref())
            .unwrap_or("none");
        let (seasons, mut episodes) = match selection {
            Selection::Series => (series.seasons.clone(), Vec::new()),
            // Also a request stored before the limits existed is checked when it is accepted.
            Selection::Picked { seasons, episodes } => check_picked(seasons, episodes)?,
        };
        for season in seasons {
            let listed = source.episodes(slug, season).await?;
            episodes.extend(listed.iter().map(|episode| (season, episode.number)));
        }
        if episodes.is_empty() {
            return Err(CoreError::Invalid("nothing was selected"));
        }

        // The queue and the libraries as they are now: a finished download whose file was
        // deleted since, and that is not in a library folder either, is downloaded again
        // instead of being skipped as done.
        self.forget_scan();
        let present = self.downloaded_episodes(site, slug, &series.summary.title, Some(imdb_id))?;
        let gone: HashSet<_> = self
            .store
            .finished_for(site, slug)?
            .into_iter()
            .filter_map(|job| {
                let pair = (job.episode.season, job.episode.number);
                // A download can finish while the library is being read.
                (present.binary_search(&pair).is_err() && !downloaded::on_disk(&job))
                    .then_some(pair)
            })
            .collect();

        let episodes: Vec<_> = episodes
            .into_iter()
            .map(|(season, number)| EpisodeId {
                site,
                slug: slug.to_owned(),
                season,
                number,
            })
            .collect();
        let now = auth::now();
        let jobs: Vec<_> = episodes
            .iter()
            .map(|episode| NewJob {
                episode,
                series_title: &series.summary.title,
                user_id: Some(user_id),
                language: choices.language,
                hoster: choices.hoster.as_deref(),
                dir: &dir,
                imdb_id: Some(imdb_id),
                now,
                replace_done: gone.contains(&(episode.season, episode.number)),
                replaces: &[],
            })
            .collect();
        let queued = self.store.enqueue_many(&jobs)?;
        if queued > 0 {
            self.changed();
            // The trailer starts with the queue, not after the first episode.
            let first = self.store.jobs()?.into_iter().find(|job| {
                job.episode.site == site
                    && job.episode.slug == slug
                    && job.state == kura_domain::JobState::Queued
            });
            if let Some(job) = first {
                match self.series_folder_for(&job) {
                    Ok(series) => self.fetch_trailer_into(&job, series),
                    Err(err) => tracing::warn!("no folder for the trailer of {slug}: {err}"),
                }
            }
        }
        Ok(queued)
    }

    /// Queues a failed or cancelled download again, with the choices it had. Returns whether
    /// it was queued.
    pub fn retry(&self, id: i64, user_id: i64) -> Result<bool> {
        let job = self.store.job(id)?.ok_or(CoreError::UnknownJob)?;
        let queued = self.requeue(&job, Some(user_id))?;
        self.changed();
        Ok(queued)
    }

    /// Queues a failed or cancelled download again with the choices it had.
    fn requeue(&self, job: &Job, user_id: Option<i64>) -> Result<bool> {
        let queued = self.store.enqueue(&NewJob {
            episode: &job.episode,
            series_title: &job.series_title,
            user_id,
            language: job.language,
            hoster: job.hoster.as_deref(),
            dir: &job.dir,
            imdb_id: job.imdb_id.as_deref(),
            now: auth::now(),
            replace_done: false,
            replaces: &job.replaces,
        })?;
        Ok(queued.is_some())
    }

    /// Every [`GATE_RETRY`], once nothing is waiting or running, queues the downloads that
    /// met a site's captcha check again: first the oldest alone, as a probe, so a check that
    /// is still on costs one request; once that one got through, all the others.
    async fn retry_gated(self: Arc<Self>) {
        let mut probe: Option<i64> = None;
        loop {
            tokio::time::sleep(GATE_RETRY).await;
            match self.retry_gated_once(probe) {
                Ok(next) => probe = next,
                Err(err) => {
                    tracing::warn!("could not queue downloads again after the check: {err}")
                }
            }
        }
    }

    /// One round of [`Core::retry_gated`]; returns the probe now out.
    pub(super) fn retry_gated_once(&self, probe: Option<i64>) -> Result<Option<i64>> {
        if self.queue_paused()? {
            return Ok(probe);
        }
        let jobs = self.store.jobs()?;
        let busy = jobs
            .iter()
            .any(|job| matches!(job.state, JobState::Queued | JobState::Running));
        if busy {
            return Ok(probe);
        }
        let mut gated: Vec<&Job> = jobs
            .iter()
            .filter(|job| job.state == JobState::Failed && !job.hidden)
            .filter(|job| job.error.as_deref().is_some_and(met_the_check))
            .collect();
        if gated.is_empty() {
            return Ok(None);
        }
        gated.sort_by_key(|job| (job.queued_at, job.id));
        let through = probe.is_some_and(|id| {
            jobs.iter()
                .any(|job| job.id == id && job.state == JobState::Done)
        });
        let next = if through {
            tracing::info!(
                "the check let a download through; queueing the {} others again",
                gated.len()
            );
            for job in &gated {
                self.requeue(job, None)?;
            }
            None
        } else {
            let oldest = gated[0];
            tracing::info!(
                "trying {} S{:02}E{:03} again after the site's check",
                oldest.series_title,
                oldest.episode.season,
                oldest.episode.number,
            );
            self.requeue(oldest, None)?;
            Some(oldest.id)
        };
        self.changed();
        Ok(next)
    }

    /// Takes finished, failed and cancelled downloads off the queue page and returns how
    /// many. They stay known, so nothing is downloaded twice.
    pub fn clear_finished(&self) -> Result<usize> {
        let cleared = self.store.hide_finished()?;
        self.clear_finished_trailers();
        self.changed();
        Ok(cleared)
    }

    /// Returns whether a queued or running download was cancelled.
    pub fn cancel(&self, id: i64) -> Result<bool> {
        let mut running = self.running();
        let cancelled = self.store.cancel(id)?;
        if cancelled {
            stop(&mut running, id);
            self.changed();
        }
        Ok(cancelled)
    }

    pub(super) fn changed(&self) {
        // Nobody listening is fine.
        let _ = self.events.send(Event::QueueChanged);
        self.wake.notify_one();
    }

    fn running(&self) -> MutexGuard<'_, Workers> {
        self.running.lock().unwrap_or_else(PoisonError::into_inner)
    }

    // Workers

    /// Works through the queue until the store fails. Run it once, for the life of the server.
    pub async fn run(self: Arc<Self>) -> Result<()> {
        self.store.requeue_interrupted()?;
        tokio::spawn(self.clone().retry_gated());
        loop {
            // Read every round, so a changed setting applies without a restart.
            let parallel = usize::from(self.store.settings()?.parallel.max(1));
            if self.dispatch(parallel)? {
                // A pause also flushes the completed files to Jellyfin once workers finish.
                self.queue_drained();
            }
            self.wake.notified().await;
        }
    }

    /// Claim and register under one lock. A retry of an aborted job must wait
    /// until ffmpeg and its partial file have been dropped.
    fn dispatch(self: &Arc<Self>, parallel: usize) -> Result<bool> {
        let mut running = self.running();
        if running.values().any(|worker| worker.handle.is_none()) {
            return Ok(false);
        }
        let before = running.len();
        while running.len() < parallel {
            let Some(job) = self.store.claim_next()? else {
                break;
            };
            running.insert(
                job.id,
                Worker {
                    handle: Some(self.start(job)),
                    season: None,
                },
            );
        }
        if running.len() != before {
            let _ = self.events.send(Event::QueueChanged);
        }
        Ok(running.is_empty())
    }

    fn start(self: &Arc<Self>, job: Job) -> AbortHandle {
        let id = job.id;
        let core = self.clone();
        let download = tokio::spawn(async move {
            let result = core.process(&job).await;
            (job, result)
        });
        let handle = download.abort_handle();
        let core = self.clone();
        // Reap the slot even when a worker is aborted or panics.
        tokio::spawn(async move {
            let result = download.await;
            let mut running = core.running();
            let Some(worker) = running.remove(&id) else {
                return;
            };
            if worker.handle.is_some() {
                let saved = match result {
                    Ok((job, Ok((path, language)))) => {
                        core.remove_replaced(&job, &path);
                        core.forget_scan();
                        core.note_new_file(&path);
                        core.fetch_trailer(&job, &path);
                        core.store.finish(id, &path.to_string_lossy(), language)
                    }
                    Ok((_, Err(reason))) => core.store.fail(id, &reason),
                    Err(err) => {
                        tracing::error!("download {id} stopped: {err}");
                        core.store.fail(id, "download worker stopped unexpectedly")
                    }
                };
                if let Err(err) = saved {
                    tracing::error!("could not save the result of download {id}: {err}");
                }
                core.changed();
            } else {
                if let Some(season) = worker.season {
                    core.prune_cancelled(&season, &running);
                }
                core.changed();
            }
        });
        handle
    }
}
