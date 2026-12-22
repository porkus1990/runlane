import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { defineSection } from '../app/section.ts';
import GraphConnections from '../pages/GraphConnections.tsx';
import { Outlook } from '../pages/Outlook.tsx';

function MicrosoftGraph() {
  const { t } = useTranslation('capabilities');
  const [expanded, setExpanded] = useState(
    () =>
      location.hash === '#settings-microsoft-graph' ||
      new URLSearchParams(location.search).has('graph'),
  );
  return (
    <details open={expanded} onToggle={(e) => setExpanded(e.currentTarget.open)}>
      <summary className="cursor-pointer py-2 font-medium">{t('graphShow')}</summary>
      {expanded && (
        <div className="grid min-w-0 gap-4">
          <GraphConnections />
          <Outlook />
        </div>
      )}
    </details>
  );
}
export default defineSection({
  titleKey: 'capabilities:graphTitle',
  order: 25,
  ownerOnly: true,
  component: MicrosoftGraph,
});
