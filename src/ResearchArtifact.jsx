import { Download } from 'lucide-react';

export function ResearchArtifact({ message }) {
  if (message.resultStatus === 'working') {
    return <span className="message-action-note">Collected {message.research.count} GitHub sources.</span>;
  }
  if (!message.research.prototype || message.resultStatus !== 'complete') return null;
  return (
    <div className="message-action">
      <a className="text-button" href={'/api/runs/' + encodeURIComponent(message.cloudRunId) + '/prototype'} download="repository-comparison.html">
        <Download size={15} aria-hidden="true" /> {message.research.prototypeKind === 'documented-tool-loop' ? 'Download tool-loop demo' : 'Download comparison app'}
      </a>
    </div>
  );
}
