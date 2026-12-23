import { describe, expect, test } from 'vitest';
import { agentLimits, wrapAgentCommand } from './resources.ts';

const none = agentLimits({});
const available = { platform: 'linux' as const, systemdScope: () => true };

describe('agentLimits', () => {
  test('nothing set means nothing wanted', () => {
    expect(none).toEqual({ memoryMaxMb: null, nice: null, nofile: null, invalid: [] });
  });

  test('reads the three variables; nice 0 means unchanged', () => {
    expect(
      agentLimits({
        RUNLANE_AGENT_MEMORY_MAX_MB: '2048',
        RUNLANE_AGENT_CPU_NICE: '10',
        RUNLANE_AGENT_NOFILE: '4096',
      }),
    ).toMatchObject({ memoryMaxMb: 2048, nice: 10, nofile: 4096, invalid: [] });
    expect(agentLimits({ RUNLANE_AGENT_CPU_NICE: '0' }).nice).toBeNull();
  });

  test('invalid values are named and ignored', () => {
    const limits = agentLimits({
      RUNLANE_AGENT_MEMORY_MAX_MB: 'viel',
      RUNLANE_AGENT_CPU_NICE: '20',
      RUNLANE_AGENT_NOFILE: '-5',
    });
    expect(limits).toMatchObject({ memoryMaxMb: null, nice: null, nofile: null });
    expect(limits.invalid).toEqual([
      'RUNLANE_AGENT_MEMORY_MAX_MB',
      'RUNLANE_AGENT_CPU_NICE',
      'RUNLANE_AGENT_NOFILE',
    ]);
  });
});

describe('wrapAgentCommand', () => {
  test('without limits the command is unchanged', () => {
    expect(wrapAgentCommand('claude', ['-p', 'x'], none, available)).toEqual({
      command: 'claude',
      args: ['-p', 'x'],
      warnings: [],
    });
  });

  test('all three limits build systemd-run around sh, ulimit and nice', () => {
    const limits = agentLimits({
      RUNLANE_AGENT_MEMORY_MAX_MB: '2048',
      RUNLANE_AGENT_CPU_NICE: '10',
      RUNLANE_AGENT_NOFILE: '4096',
    });
    const wrapped = wrapAgentCommand('claude', ['-p', 'a b'], limits, available);
    expect(wrapped.command).toBe('systemd-run');
    expect(wrapped.args.slice(0, 6)).toEqual([
      '--user',
      '--scope',
      '--quiet',
      '-p',
      'MemoryMax=2048M',
      '--',
    ]);
    const [shell, flag, script, name, ...rest] = wrapped.args.slice(6);
    expect([shell, flag, name, rest]).toEqual([
      'sh',
      '-c',
      'runlane-agent',
      ['4096', '10', 'claude', '-p', 'a b'],
    ]);
    // Limits are parameters, never part of the script text.
    expect(script).not.toMatch(/4096|10/);
    expect(wrapped.warnings).toEqual([]);
  });

  test('nice alone uses sh without systemd-run', () => {
    const wrapped = wrapAgentCommand(
      'codex',
      ['run'],
      agentLimits({ RUNLANE_AGENT_CPU_NICE: '5' }),
      {
        platform: 'linux',
        systemdScope: () => {
          throw new Error('must not be probed');
        },
      },
    );
    expect(wrapped.command).toBe('sh');
    expect(wrapped.args.slice(2)).toEqual(['runlane-agent', '', '5', 'codex', 'run']);
  });

  test('without systemd-run the memory limit degrades with a warning, the rest stays', () => {
    const limits = agentLimits({
      RUNLANE_AGENT_MEMORY_MAX_MB: '512',
      RUNLANE_AGENT_CPU_NICE: '5',
    });
    const wrapped = wrapAgentCommand('claude', [], limits, {
      platform: 'linux',
      systemdScope: () => false,
    });
    expect(wrapped.command).toBe('sh');
    expect(wrapped.args.join(' ')).toContain('runlane-agent  5');
    expect(wrapped.warnings).toHaveLength(1);
    expect(wrapped.warnings[0]).toContain('RUNLANE_AGENT_MEMORY_MAX_MB');
    expect(wrapped.warnings[0]).toContain('systemd-run');
  });

  test('memory limit alone without systemd-run leaves the command as it is, with a warning', () => {
    const wrapped = wrapAgentCommand(
      'claude',
      ['x'],
      agentLimits({ RUNLANE_AGENT_MEMORY_MAX_MB: '512' }),
      {
        platform: 'linux',
        systemdScope: () => false,
      },
    );
    expect(wrapped).toMatchObject({ command: 'claude', args: ['x'] });
    expect(wrapped.warnings).toHaveLength(1);
  });

  test('other systems warn and change nothing', () => {
    const limits = agentLimits({ RUNLANE_AGENT_MEMORY_MAX_MB: '512' });
    const mac = wrapAgentCommand('claude', [], limits, { platform: 'darwin' });
    expect(mac.command).toBe('claude');
    expect(mac.warnings).toHaveLength(1);
    const win = wrapAgentCommand('claude', [], limits, { platform: 'win32' });
    expect(win).toMatchObject({ command: 'claude', args: [] });
    expect(win.warnings).toHaveLength(1);
  });

  test('invalid variables are reported', () => {
    const wrapped = wrapAgentCommand(
      'c',
      [],
      agentLimits({ RUNLANE_AGENT_NOFILE: 'x' }),
      available,
    );
    expect(wrapped.command).toBe('c');
    expect(wrapped.warnings[0]).toContain('RUNLANE_AGENT_NOFILE');
  });

  test('the generated script really applies nice and ulimit', async () => {
    if (process.platform === 'win32') return;
    const { spawnSync } = await import('node:child_process');
    const limits = agentLimits({ RUNLANE_AGENT_CPU_NICE: '7', RUNLANE_AGENT_NOFILE: '256' });
    const wrapped = wrapAgentCommand(
      'sh',
      ['-c', 'echo "$(ulimit -n) $(nice)"'],
      limits,
      available,
    );
    const result = spawnSync(wrapped.command, wrapped.args, { encoding: 'utf8' });
    expect(result.stdout.trim()).toMatch(/^256 (7|\d+)$/);
  });
});
