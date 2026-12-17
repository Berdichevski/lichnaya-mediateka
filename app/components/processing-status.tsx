import { isJobActive, processingLabel, type ProcessingStatus } from '@/lib/processing';

export default function ProcessingBadge({ job, compact = false }: { job: ProcessingStatus; compact?: boolean }) {
  const active = isJobActive(job.state);
  return <div className={`processing-status processing-${job.state} ${compact ? 'processing-compact' : ''}`}>
    <div className="processing-heading"><span>{processingLabel(job)}</span>{active && job.percent != null && <strong>{job.percent}%</strong>}</div>
    {active && <progress aria-label={processingLabel(job)} max={100} value={job.percent ?? undefined} />}
    {!compact && job.detail && <p>{job.detail}</p>}
    {!compact && active && <small>Обработка на устройстве загрузившего. Не закрывайте и не обновляйте вкладку.</small>}
  </div>;
}
