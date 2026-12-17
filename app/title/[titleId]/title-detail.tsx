'use client';

import { useState } from 'react';
import Link from 'next/link';
import type { CatalogTitle } from '@/lib/catalog-types';
import { episodeCount, isWatched, orderedEpisodes, seasonCount, titleSeasons, watchPercent, watchTarget, type ProgressMap } from '@/lib/title-navigation';
import PosterImage from '@/app/components/poster-image';
import PlaybackIcon from '@/app/components/playback-icon';

export default function TitleDetail({ title, progress }: { title: CatalogTitle; progress: ProgressMap }) {
  const seasons = titleSeasons(title.media);
  const target = watchTarget(title.media, progress);
  const [season, setSeason] = useState(target?.seasonNumber ?? seasons[0]?.number ?? 1);
  const episodes = title.kind === 'series' ? seasons.find((item) => item.number === season)?.episodes ?? [] : orderedEpisodes(title.media);
  const targetProgress = target ? progress[target.id] : null;
  const resume = targetProgress && targetProgress.positionSeconds > 0 && !isWatched(targetProgress);

  return <main className="title-shell">
    <header className="studio-topbar"><Link className="brand" href="/"><span className="brand-wordmark">RenFlix</span></Link><Link className="back-link" href="/#catalog">← Каталог</Link></header>
    <section className="title-detail-hero" aria-labelledby="release-name">
      <div className="title-detail-poster poster-violet"><PosterImage src={title.posterUrl} eager /></div>
      <div className="title-detail-copy">
        <p className="eyebrow">{title.kind === 'series' ? 'Сериал' : 'Фильм'}{title.year ? ` · ${title.year}` : ''}</p>
        <h1 id="release-name">{title.name}</h1>
        <div className="title-facts">{title.rating != null && <span className="rating" aria-label={`Рейтинг ${title.rating}`}>{title.rating}</span>}{title.genre && <span>{title.genre}</span>}{title.kind === 'series' && <span>{seasonCount(title.media)} · {episodeCount(title.media.length)}</span>}</div>
        {title.description && <p className="title-description">{title.description}</p>}
        <div className="title-actions">{target && <Link className="primary-button" href={`/watch/${target.id}`}><PlaybackIcon />{resume ? 'Продолжить просмотр' : 'Смотреть'}</Link>}{title.kind === 'series' && title.media.length > 0 && <Link className="secondary-button" href="#episodes">К сериям</Link>}{title.canEdit && <Link className="watch-edit-link" href={`/studio/${title.id}`}>Редактировать ↗</Link>}</div>
        {target && title.kind === 'series' && <p className="title-next-episode">{target.seasonNumber ?? 1} сезон · {target.episodeNumber ?? 1} серия{target.episodeTitle ? ` · ${target.episodeTitle}` : ''}</p>}
      </div>
    </section>
    <section className="title-episode-section" id="episodes" aria-labelledby="episodes-heading">
      <div className="section-heading season-heading"><div><p className="section-kicker">{title.kind === 'series' ? 'Выберите серию' : 'К просмотру'}</p><h2 id="episodes-heading">{title.kind === 'series' ? 'Серии' : 'Фильм'}</h2></div>
        {title.kind === 'series' && seasons.length > 0 && <div className="season-picker" role="group" aria-label="Выбор сезона">{seasons.map((item) => <button className="season-button" type="button" key={item.number} aria-pressed={season === item.number} aria-controls="season-episodes" onClick={() => setSeason(item.number)}>Сезон {item.number}</button>)}</div>}
      </div>
      {episodes.length === 0 ? <div id="season-episodes" className="empty-state">Видео пока не добавлены.</div> : <div id="season-episodes" className="title-episode-list">{episodes.map((episode, index) => {
        const viewed = progress[episode.id];
        const percent = watchPercent(viewed);
        const done = isWatched(viewed);
        const started = (viewed?.positionSeconds ?? 0) > 0;
        const status = done ? 'Просмотрено' : started ? viewed.durationSeconds > 0 ? `${Math.max(1, Math.ceil((viewed.durationSeconds - viewed.positionSeconds) / 60))} мин осталось` : 'Просмотр начат' : 'Не просмотрено';
        const name = title.kind === 'series' ? episode.episodeTitle || `Серия ${episode.episodeNumber ?? index + 1}` : title.media.length > 1 ? episode.fileName : title.name;
        return <Link className={`title-episode-row ${done ? 'episode-watched' : ''}`} href={`/watch/${episode.id}`} key={episode.id} data-media-id={episode.id}>
          <span className="title-episode-number">{title.kind === 'series' ? String(episode.episodeNumber ?? index + 1).padStart(2, '0') : <PlaybackIcon />}</span>
          <div className="title-episode-thumb poster-violet"><PosterImage src={title.posterUrl} /><span className="episode-thumb-play"><PlaybackIcon /></span></div>
          <div className="title-episode-copy"><h3>{name}</h3><p>{title.kind === 'series' ? `${episode.seasonNumber ?? 1} сезон · ${episode.episodeNumber ?? index + 1} серия · ` : ''}{status}</p>{started && <div className="progress-track" role="progressbar" aria-label={`Прогресс: ${name}`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(percent)}><span style={{ width: `${percent}%` }} /></div>}</div>
          <span className="episode-row-action">{done ? 'Смотреть снова' : started ? 'Продолжить' : 'Смотреть'} <span aria-hidden="true">→</span></span>
        </Link>;
      })}</div>}
    </section>
  </main>;
}
