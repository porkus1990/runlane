import { Select } from '../Select.tsx';
import { useNavigate } from '@tanstack/react-router';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useCreateProject } from '../../board/api.ts';
import { slugify } from '../../board/slug.ts';
import { errorText } from '../../lib/api.ts';
import { Button } from '../Button.tsx';
import { Dialog } from '../Dialog.tsx';
import { Field } from '../Field.tsx';

export function NewProjectDialog({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation('home');
  const navigate = useNavigate();
  const create = useCreateProject();
  const [template, setTemplate] = useState('');
  const [name, setName] = useState('');
  /** Follows the name until it is edited by hand. */
  const [ownSlug, setOwnSlug] = useState<string | null>(null);
  const slug = ownSlug ?? slugify(name);

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const description = String(new FormData(event.currentTarget).get('description') ?? '');
    create.mutate(
      { slug, name: name.trim(), description, rules: template ? t('templates.' + template) : '' },
      {
        onSuccess: () => {
          onClose();
          void navigate({ to: `/projects/${slug}` });
        },
      },
    );
  };

  return (
    <Dialog title={t('new.title')} onClose={onClose}>
      <form onSubmit={submit} className="flex flex-col gap-4">
        <Field
          label={t('new.name')}
          value={name}
          onChange={(e) => setName(e.target.value)}
          maxLength={100}
          required
          data-autofocus
        />
        <Field
          label={t('new.slug')}
          hint={t('new.slugHint')}
          value={slug}
          onChange={(e) => setOwnSlug(e.target.value.toLowerCase())}
          pattern="[a-z][a-z0-9\-]*"
          maxLength={40}
          required
        />
        <Select
          label={t('new.template')}
          value={template}
          onChange={(e) => setTemplate(e.target.value)}
        >
          <option value="">{t('new.blank')}</option>
          {['Flutter', 'Web', 'Backend', 'Unreal Engine'].map((k) => (
            <option key={k}>{k}</option>
          ))}
        </Select>
        {template && <p className="text-sm text-muted">{t('templates.' + template)}</p>}
        <Field label={t('new.description')} name="description" />
        {create.error && (
          <p role="alert" className="text-danger">
            {errorText(t, create.error)}
          </p>
        )}
        <Button type="submit" disabled={create.isPending}>
          {t('new.submit')}
        </Button>
      </form>
    </Dialog>
  );
}
