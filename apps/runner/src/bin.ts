#!/usr/bin/env node
/**
 * Entry point of the runner program, also of the single-file build: `install`, the hooks and the
 * terminal launcher of `claude-code`, `--version` and `--token-file`; everything else is `index.ts`.
 */
import { runGuard } from '@werkbank/runner-core/executors/claude-code-guard';
import { runLaunch } from '@werkbank/runner-core/executors/claude-code-launch';
import { runReport } from '@werkbank/runner-core/executors/claude-code-report';
import { RUNNER_VERSION } from '@werkbank/runner-core/version';
import { runInstall, runUnpair } from './install.ts';
import { takeTokenFile } from './token-file.ts';

const args = process.argv.slice(2);

if (args[0] === 'guard-hook') {
  await runGuard();
} else if (args[0] === 'terminal-launch') {
  runLaunch(args[1]!);
} else if (args[0] === 'terminal-report') {
  await runReport(args[1]!);
} else if (args.includes('--version')) {
  console.log(RUNNER_VERSION);
} else {
  try {
    if (args[0] === 'runner' && args[1] === 'install') {
      await runInstall(args.slice(2));
    } else if (args[0] === 'runner' && args[1] === 'unpair') {
      if (args.length !== 2) throw new Error('Verwendung: werkbank runner unpair');
      await runUnpair();
    } else {
      // No debugger on SIGUSR1: an agent of the same user could read the runner's secrets with it.
      process.on('SIGUSR1', () => {});
      takeTokenFile(process.argv, process.env);
      await import('./index.ts');
    }
  } catch (error) {
    console.error((error as Error).message);
    process.exitCode = 1;
  }
}
