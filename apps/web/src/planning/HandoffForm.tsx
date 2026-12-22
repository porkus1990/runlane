import { useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { planAcceptSchema, type PlanHandoffEvidence, type PlanStep } from '@werkbank/shared';
import { Button } from '../components/Button.tsx';

export function HandoffForm({
  step,
  runId,
  revision,
  version,
  busy,
  submit,
}: {
  step: PlanStep;
  runId: string;
  revision: number;
  version: number;
  busy: boolean;
  submit: (body: object) => void;
}) {
  const { t } = useTranslation('planning');
  const id = useId();
  const opener = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [invalid, setInvalid] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [value, setValue] = useState(() =>
    JSON.stringify(
      {
        version: ['developer', 'designer'].includes(step.role)
          ? { type: 'commit', base_sha: '', head_sha: '' }
          : { type: 'source', source_version: '' },
        changed_paths: [],
        criteria: step.criteria.map((criterion) => ({ criterion, evidence: '' })),
        tests: [{ command: step.check_command, exit_code: 0 }],
        artifacts: (step.required_artifacts?.length ? step.required_artifacts : ['result.txt']).map(
          (path) => ({ path, content: '' }),
        ),
        questions: [],
        risks: [],
      },
      null,
      2,
    ),
  );

  const close = () => {
    setOpen(false);
    opener.current?.focus();
  };
  return (
    <div>
      <button
        type="button"
        ref={opener}
        className="tool"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen(!open)}
      >
        {t('handoff.open')}
      </button>
      {open && (
        <form
          id={id}
          className="mt-4 grid gap-2"
          onKeyDown={(event) => {
            if (event.key === 'Escape') close();
          }}
          onSubmit={async (event) => {
            event.preventDefault();
            setInvalid(false);
            setVerifying(true);
            try {
              const evidence = JSON.parse(value) as PlanHandoffEvidence;
              const artifacts = await Promise.all(
                evidence.artifacts.map(async (artifact) => {
                  if (typeof artifact.content !== 'string') throw new Error();
                  if (artifact.sha256) return artifact;
                  const hash = await crypto.subtle.digest(
                    'SHA-256',
                    new TextEncoder().encode(artifact.content),
                  );
                  return {
                    ...artifact,
                    sha256: Array.from(new Uint8Array(hash), (byte) =>
                      byte.toString(16).padStart(2, '0'),
                    ).join(''),
                  };
                }),
              );
              const candidate = {
                revision,
                step: step.key,
                run_id: runId,
                expected_handoff: version,
                handoff: { ...evidence, artifacts },
              };
              if (
                !planAcceptSchema.safeParse({ ...candidate, operation_id: 'validation' }).success
              ) {
                setInvalid(true);
                return;
              }
              submit(candidate);
            } catch {
              setInvalid(true);
            } finally {
              setVerifying(false);
            }
          }}
        >
          <label className="grid gap-1">
            {t('handoff.evidence')}
            <textarea
              autoFocus
              required
              rows={16}
              maxLength={24_000}
              className="font-mono"
              value={value}
              onChange={(event) => setValue(event.target.value)}
              aria-describedby={id + '-hint'}
              aria-invalid={invalid}
            />
          </label>
          <p id={id + '-hint'}>{t('handoff.hint')}</p>
          {invalid && <p role="alert">{t('handoff.invalid')}</p>}
          <div className="flex flex-wrap gap-2">
            <Button type="submit" disabled={busy || verifying}>
              {t('acceptStep')}
            </Button>
            <Button type="button" variant="secondary" onClick={close}>
              {t('cancel')}
            </Button>
          </div>
        </form>
      )}
    </div>
  );
}
