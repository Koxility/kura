//! Series a site gave a new address. AniWorld's rebuild renamed some series
//! (`frieren-nach-dem-ende-der-reise` is now `frieren-beyond-journeys-end`), and the old
//! address answers 404. Kura knows such a series by its old address in its downloads,
//! requests and Auto-Sync checks; once the site confirms the old page is gone, the series is
//! looked up by title and, when the match is sure, everything follows it to the new address.
//!
//! A match is sure when the new page has the IMDb ID the downloads were queued with, or,
//! without one, when exactly one candidate has the same title.

use kura_domain::{SiteId, TitleRef};
use kura_sites::{SiteError, same_title};

use crate::{Core, Result};

/// Candidates whose page is read to confirm a match; the likeliest come first.
const MOST_CANDIDATES: usize = 5;

impl Core {
    /// Before an Auto-Sync run: tracked series the site's full list no longer has, and whose
    /// page is gone, are looked up and moved. Returns whether any moved.
    pub(crate) async fn follow_moved_titles(&self, titles: &[TitleRef]) -> bool {
        let mut moved = false;
        let mut sites: Vec<SiteId> = titles.iter().map(|title| title.site).collect();
        sites.sort_by_key(|site| site.as_str());
        sites.dedup();
        for site in sites {
            // Without the list nothing is known to be missing, so nothing is looked up.
            let Ok(catalog) = self.catalog(site).await else {
                continue;
            };
            let listed = |slug: &str| catalog.iter().any(|series| series.slug == slug);
            for title in titles.iter().filter(|title| title.site == site) {
                if listed(&title.slug) {
                    continue;
                }
                match self.follow_moved(site, &title.slug).await {
                    Ok(Some(_)) => moved = true,
                    Ok(None) => {}
                    Err(err) => tracing::warn!(
                        "could not look up where {} went on {}: {err}",
                        title.title,
                        site.as_str()
                    ),
                }
            }
        }
        moved
    }

    /// Where the series Kura knows as `slug` went, if the site no longer has a page there.
    /// Moves its downloads, requests, Auto-Sync checks and settings along and returns the
    /// new address; `None` when the page is still there or no sure match was found.
    pub(crate) async fn follow_moved(&self, site: SiteId, slug: &str) -> Result<Option<String>> {
        let source = self.site(site)?;
        match source.series(slug).await {
            Err(SiteError::NotFound(_)) => {}
            Ok(_) => return Ok(None),
            Err(err) => return Err(err.into()),
        }
        let jobs = self.store.jobs()?;
        let own: Vec<_> = jobs
            .iter()
            .filter(|job| job.episode.site == site && job.episode.slug == slug)
            .collect();
        let Some(title) = own.first().map(|job| job.series_title.clone()) else {
            return Ok(None);
        };
        // "none" stands for a series without an IMDb ID.
        let imdb = own
            .iter()
            .filter_map(|job| job.imdb_id.as_deref())
            .find(|id| *id != "none")
            .map(str::to_owned);

        let candidates = source.moved(&title).await?;
        let candidates: Vec<_> = candidates
            .into_iter()
            .filter(|candidate| candidate.slug != slug)
            .take(MOST_CANDIDATES)
            .collect();
        let mut found = None;
        if let Some(imdb) = &imdb {
            for candidate in &candidates {
                let Ok(series) = source.series(&candidate.slug).await else {
                    continue;
                };
                if series.imdb_id.as_deref() == Some(imdb.as_str()) {
                    found = Some(candidate.slug.clone());
                    break;
                }
            }
        } else {
            let same: Vec<_> = candidates
                .iter()
                .filter(|candidate| same_title(&candidate.title, &title))
                .collect();
            if let [only] = same.as_slice() {
                found = Some(only.slug.clone());
            }
        }
        let Some(to) = found else {
            tracing::warn!(
                "{title} is gone from {} ({slug}) and no sure match turned up; add it again \
                 from its new page",
                site.as_str()
            );
            return Ok(None);
        };

        self.store.move_title(site, slug, &to)?;
        let mut settings = self.store.settings()?;
        let mut changed = false;
        let titles = settings.auto_sync.excluded.iter_mut().chain(
            settings
                .auto_sync
                .removed
                .iter_mut()
                .map(|removed| &mut removed.title),
        );
        for known in titles.filter(|known| known.site == site && known.slug == slug) {
            known.slug.clone_from(&to);
            changed = true;
        }
        if changed {
            self.store.save_settings(&settings)?;
        }
        tracing::info!(
            "{title} moved on {} from {slug} to {to}; its downloads and checks follow",
            site.as_str()
        );
        self.changed();
        Ok(Some(to))
    }
}
