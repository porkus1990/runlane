/** The parts of a request Runlane wrote itself, in the reader's language. */
import { renderSystemText } from '@runlane/shared';
import type { TFunction } from 'i18next';

type Request = Record<string, unknown>;

/** German requests are shown as stored. */
export function localizedRequest(
  request: Request,
  t: TFunction<'approvals'>,
  language: string,
): Request {
  if (language !== 'en') return request;
  const result = { ...request };
  if (request.text_code === 'approval.no_plan') {
    result.text = renderSystemText('en', { code: 'approval.no_plan' });
  }
  const wanted = request.new_project as Record<string, unknown> | undefined;
  const stored = request.details as Record<string, unknown> | undefined;
  if (!wanted || !stored) return result;
  const name = String(wanted.name);
  result.title = t('createRepo.title', { name });
  result.details = {
    [t('createRepo.repository')]: `${String(wanted.owner || t('createRepo.tokenAccount'))}/${name}`,
    [t('createRepo.provider')]: stored.Anbieter,
    [t('createRepo.visibility')]: t(wanted.private ? 'createRepo.private' : 'createRepo.public'),
    [t('createRepo.template')]: wanted.template_repo || t('createRepo.noTemplate'),
    [t('createRepo.location')]: wanted.path || t('createRepo.defaultLocation', { name }),
    [t('createRepo.description')]: wanted.description,
  };
  return result;
}
