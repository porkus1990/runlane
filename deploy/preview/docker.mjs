/** Operator-side adapter. The application and agents never receive a Docker socket. */
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const digest = /^sha256:[a-f0-9]{64}$/;
const containerId = /^[a-f0-9]{64}$/;
const check = [
  "const url='http://127.0.0.1:4317/';",
  "const response=await fetch(url+'health',{signal:AbortSignal.timeout(3000)});",
  "if(!response.ok||(await response.json()).status!=='ok')process.exit(1);",
  'const ui=await fetch(url,{signal:AbortSignal.timeout(3000)});',
  'if(!ui.ok||!(await ui.text()).includes(\'id="root"\'))process.exit(1);',
].join('');

export async function docker(args) {
  try {
    const { stdout } = await exec('docker', args, {
      timeout: args[0] === 'create' ? 120000 : 30000,
      maxBuffer: 16384,
    });
    return stdout.trim();
  } catch {
    // Do not leak Docker output or image-controlled stderr.
    throw new Error('docker.' + args[0] + '_failed');
  }
}

export function localDocker(allow, command = docker) {
  if (
    !Array.isArray(allow) ||
    !allow.length ||
    !allow.every((id) => typeof id === 'string' && digest.test(id))
  )
    throw new Error('preview.image_not_allowed');
  const permitted = new Set(allow);
  const owned = new Set();
  const label = 'runlane.rehearsal=' + randomUUID();

  function requireOwned(id) {
    if (!owned.has(id)) throw new Error('preview.target_not_owned');
  }
  async function health(id) {
    requireOwned(id);
    try {
      await command(['exec', id, 'node', '--input-type=module', '-e', check]);
      return true;
    } catch {
      return false;
    }
  }
  async function remove(id) {
    requireOwned(id);
    await command(['rm', '-fv', id]);
    owned.delete(id);
  }
  async function start(image, role) {
    if (!permitted.has(image) || !['preview', 'staging', 'test'].includes(role))
      throw new Error('preview.denied');
    if ((await command(['image', 'inspect', '--format', '{{.Id}}', image])) !== image)
      throw new Error('preview.digest_changed');
    // By id only. The daemon must not contact a registry. No external traffic or host mounts.
    const id = await command([
      'create',
      '--pull=never',
      '--network=none',
      '--read-only',
      '--security-opt=no-new-privileges',
      '--cap-drop=ALL',
      '--user=1000:1000',
      '--pids-limit=96',
      '--memory=512m',
      '--memory-swap=512m',
      '--cpus=1',
      '--log-driver=none',
      '--tmpfs',
      '/data:rw,noexec,nosuid,nodev,size=64m,uid=1000,gid=1000,mode=0700',
      '--tmpfs',
      '/tmp:rw,noexec,nosuid,nodev,size=32m,mode=1777',
      '--label',
      label,
      '--label',
      'runlane.role=' + role,
      '-e',
      'WERKBANK_BACKUP=0',
      '-e',
      'WERKBANK_HOST=127.0.0.1',
      '-e',
      'WERKBANK_EMBEDDED_RUNNER=0',
      image,
    ]);
    if (!containerId.test(id)) throw new Error('preview.ambiguous_create');
    owned.add(id);
    try {
      await command(['start', id]);
      for (let i = 0; i < 30; i++) {
        if (await health(id)) return { id, image, role };
        await sleep(1000);
      }
      throw new Error('preview.unhealthy');
    } catch (error) {
      await remove(id);
      throw error;
    }
  }
  return {
    capabilities: ['preview', 'staging', 'test', 'health', 'rollback', 'remove'],
    label,
    start,
    health,
    remove,
    async stopForTest(id) {
      requireOwned(id);
      await command(['stop', '--time=2', id]);
    },
    async close() {
      // A cancelled create can complete in the daemon after the client exits.
      const mine = await command(['ps', '-a', '--no-trunc', '-q', '--filter', 'label=' + label]);
      for (const id of mine.split('\n').filter(Boolean)) {
        if (!containerId.test(id)) throw new Error('preview.cleanup_unverified');
        owned.add(id);
      }
      const cleanup = await Promise.allSettled([...owned].map(remove));
      if (cleanup.some((result) => result.status === 'rejected'))
        throw new Error('preview.cleanup_failed ' + label);
    },
  };
}
