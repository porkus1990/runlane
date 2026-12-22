import { Link } from '@tanstack/react-router';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Glyph } from '../components/Glyph.tsx';
import '../styles/project-tools.css';

export function ProjectToolHeading({
  path,
  page,
  children,
}: {
  path: string;
  page: 'planning' | 'knowledge';
  children?: ReactNode;
}) {
  const { t } = useTranslation('planning');
  const planning = page === 'planning';
  return (
    <header className="project-tool-heading">
      <nav className="project-tool-nav">
        <Link to={path}>
          <Glyph name="ArrowLeft" size={16} />
          {t('board')}
        </Link>
        <Link to={path + (planning ? '/knowledge' : '/planning')}>
          <Glyph name={planning ? 'BookOpen' : 'ListChecks'} size={16} />
          {t(planning ? 'knowledgeTitle' : 'planTitle')}
        </Link>
      </nav>
      <div className="project-tool-bar">
        <h1>{t(planning ? 'planTitle' : 'knowledgeTitle')}</h1>
        {children}
      </div>
    </header>
  );
}
