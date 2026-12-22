import { Fragment, useId } from 'react';
import { useTranslation } from 'react-i18next';
import { Glyph } from '../Glyph.tsx';

// The training project has a fixed example route and two renderings of its elevation data.
const points = [
  142, 139, 145, 128, 121, 124, 111, 113, 115, 98, 97, 77, 74, 63, 69, 55, 59, 48, 53, 70, 80, 74,
  80, 83, 98, 105, 98, 86, 87, 74, 58, 43, 33, 22, 32, 28, 47, 51, 70, 77, 85, 79, 91, 93, 105, 94,
  105, 109, 113, 124, 118, 123, 128, 121, 112, 110, 105, 101, 93, 100, 103,
];
const profile = points.map((height, i) => `${i ? 'L' : 'M'}${48 + i * 9} ${height}`).join(' ');

export function PracticeReviewPreview({ after }: { after: boolean }) {
  const { t } = useTranslation('review-practice');
  const gradient = useId();
  const unit = after ? ' m' : '';
  return (
    <div className="sample">
      <div className="flex">
        <Glyph name="MountainSnow" size={24} />
        <strong>Radatlas</strong>
      </div>
      <h3>{t('route')}</h3>
      <em>{t('description')}</em>
      <svg
        viewBox="0 0 610 191"
        width="100%"
        role="img"
        aria-label={t(after ? 'withUnit' : 'withoutUnit')}
      >
        <defs>
          <linearGradient id={gradient} x2="0" y2="1">
            <stop stopColor="#7cba95" />
            <stop offset="1" stopColor="#e0f0dc" />
          </linearGradient>
        </defs>
        {[34, 95, 156].map((y, i) => (
          <Fragment key={y}>
            <path d={`M48 ${y}H589`} stroke="#d7e2dc" strokeDasharray="4 4" />
            <text x="0" y={y + 4} fill="#536c61" fontSize="12">
              {900 - i * 300}
              {unit}
            </text>
          </Fragment>
        ))}
        <path fill={`url(#${gradient})`} d={`${profile}V156H48Z`} />
        <path stroke="#307253" strokeWidth="2.5" fill="none" d={profile} />
        <path d="M345 22V156" stroke="#28684c" strokeDasharray="3 3" />
        <circle cx="345" cy="22" r="5" fill="#397957" stroke="white" strokeWidth="2" />
        <rect x="358" y="6" rx="6" width="78" height="28" fill="#224738" />
        <text x="397" textAnchor="middle" y="25" fill="white" fontSize="14">{`960${unit}`}</text>
        {[0, 8, 16, 24, 32].map((distance, i) => (
          <text
            key={distance}
            x={48 + i * 132}
            y="181"
            textAnchor="middle"
            fontSize="12"
            fill="#536c61"
          >
            {`${distance} km`}
          </text>
        ))}
      </svg>
    </div>
  );
}
