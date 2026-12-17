import type { CatalogTitle } from '@/lib/catalog-types';
import { episodeCount, seasonCount, watchPercent, type ProgressMap } from '@/lib/title-navigation';
import PosterImage from './poster-image';
import PlaybackIcon from './playback-icon';
import ProcessingBadge from './processing-status';
import Link from 'next/link';

const tones = ['violet', 'blue', 'amber', 'rose', 'indigo'];

export default function TitleCard({ title, index, progress }: { title: CatalogTitle; index: number; progress: ProgressMap }) {
  const percent = title.media.length ? title.media.reduce((total, item) => total + watchPercent(progress[item.id]), 0) / title.media.length : 0;
  const summary = title.kind === 'series' ? `${seasonCount(title.media)} · ${episodeCount(title.media.length)}` : [title.year, title.genre].filter(Boolean).join(' · ');
  return <article className="episode-card title-card" data-title-id={title.id}>
    <Link className="episode-watch-link" href={`/title/${title.id}`} aria-label={`Открыть «${title.name}»`}>
      <div className={`episode-poster poster-${tones[index % tones.length]}`}>
        <PosterImage src={title.posterUrl} />
        <span className="episode-number">{title.kind === 'series' ? 'СЕРИАЛ' : 'ФИЛЬМ'}</span>
        <span className="card-play"><PlaybackIcon /></span>
        {percent > 0 && <span className="card-progress" role="progressbar" aria-label="Прогресс просмотра" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(percent)} style={{ width: `${percent}%` }} />}
      </div>
      <div className="episode-info"><h3>{title.name}</h3><p>{summary || 'Фильм'}</p>{title.processing?.[0] && <ProcessingBadge job={title.processing[0]} compact />}</div>
    </Link>
    {title.canEdit && <Link className="edit-title-link" href={`/studio/${title.id}`} aria-label={`Редактировать «${title.name}»`}>Изменить</Link>}
  </article>;
}
