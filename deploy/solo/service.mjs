import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, userInfo } from 'node:os';
import { isAbsolute, join } from 'node:path';

function run(program, args, allowFailure = false) {
  const result = spawnSync(program, args, { stdio: 'inherit', windowsHide: true });
  if (result.error) throw result.error;
  if (!allowFailure && result.status !== 0)
    throw new Error(`${program} exited with status ${result.status}.`);
  return result.status === 0;
}

const systemdQuote = (value) =>
  '"' +
  value
    .replaceAll('\\', '\\\\')
    .replaceAll('"', '\\"')
    .replaceAll('%', '%%')
    .replaceAll('$', () => '$$') +
  '"';
const xmlText = (value) =>
  value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
const psText = (value) => "'" + value.replaceAll("'", "''") + "'";

async function linux(action, args, stop) {
  const xdg = process.env.XDG_CONFIG_HOME;
  const home = xdg && isAbsolute(xdg) ? xdg : join(homedir(), '.config');
  const directory = join(home, 'systemd', 'user');
  const unit = join(directory, 'runlane.service');
  const systemctl = (parts, allowFailure) => run('systemctl', ['--user', ...parts], allowFailure);
  if (action === 'status') return systemctl(['status', 'runlane.service', '--no-pager']);
  if (action === 'uninstall') {
    await stop();
    if (!existsSync(unit)) return;
    systemctl(['disable', '--now', 'runlane.service']);
    rmSync(unit);
    systemctl(['daemon-reload']);
    return;
  }
  const manager = spawnSync('systemctl', ['--user', 'show-environment'], { stdio: 'ignore' });
  if (manager.status !== 0)
    throw new Error(
      'The systemd user service is unavailable. Use runlane start to start manually.',
    );
  await stop();
  mkdirSync(directory, { recursive: true });
  writeFileSync(
    unit,
    [
      '[Unit]',
      'Description=Runlane Solo',
      '',
      '[Service]',
      `ExecStart=${args.map(systemdQuote).join(' ')}`,
      'Restart=on-failure',
      'RestartSec=5',
      'UMask=0077',
      '',
      '[Install]',
      'WantedBy=default.target',
      '',
    ].join('\n'),
  );
  systemctl(['daemon-reload']);
  systemctl(['enable', '--now', 'runlane.service']);
}

async function macos(action, args, stop, data) {
  const directory = join(homedir(), 'Library', 'LaunchAgents');
  const id = 'org.runlane.solo';
  const domain = `gui/${userInfo().uid}`;
  const target = `${domain}/${id}`;
  const file = join(directory, `${id}.plist`);
  if (action === 'status') return run('launchctl', ['print', target]);
  await stop();
  if (existsSync(file)) run('launchctl', ['bootout', target], true);
  if (action === 'uninstall') {
    rmSync(file, { force: true });
    return;
  }
  mkdirSync(directory, { recursive: true });
  mkdirSync(data, { recursive: true, mode: 0o700 });
  const log = xmlText(join(data, 'solo.log'));
  writeFileSync(
    file,
    [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
      '<plist version="1.0"><dict>',
      `<key>Label</key><string>${id}</string>`,
      '<key>ProgramArguments</key><array>',
      ...args.map((entry) => `<string>${xmlText(entry)}</string>`),
      '</array>',
      '<key>RunAtLoad</key><true/>',
      '<key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>',
      `<key>StandardOutPath</key><string>${log}</string>`,
      `<key>StandardErrorPath</key><string>${log}</string>`,
      '</dict></plist>',
      '',
    ].join('\n'),
  );
  run('launchctl', ['bootstrap', domain, file]);
}

async function windows(action, args, stop) {
  function powershell(script) {
    const encoded = Buffer.from(`$ErrorActionPreference='Stop'; ${script}`, 'utf16le').toString(
      'base64',
    );
    return run('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded]);
  }
  if (action === 'status') return powershell('Get-ScheduledTask -TaskName Runlane');
  await stop();
  if (action === 'uninstall') {
    return powershell(
      'if (Get-ScheduledTask -TaskName Runlane -ErrorAction SilentlyContinue) { Unregister-ScheduledTask -TaskName Runlane -Confirm:$false }',
    );
  }
  const [node, launcher, command, folder, port] = args;
  const argumentsLine = `"${launcher}" ${command} "${folder.replace(/\\+$/, '$&$&')}" ${port}`;
  return powershell(
    [
      '$user=[Security.Principal.WindowsIdentity]::GetCurrent().Name',
      `$action=New-ScheduledTaskAction -Execute ${psText(node)} -Argument ${psText(argumentsLine)}`,
      '$trigger=New-ScheduledTaskTrigger -AtLogOn -User $user',
      '$principal=New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited',
      '$settings=New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries',
      'Register-ScheduledTask -TaskName Runlane -Action $action -Trigger $trigger -Settings $settings -Principal $principal -Force | Out-Null',
      'Start-ScheduledTask -TaskName Runlane',
    ].join('; '),
  );
}

export async function service(action, config, launch, stop) {
  if (!['install', 'uninstall', 'status'].includes(action))
    throw new Error('Use runlane service install, uninstall, or status.');
  const args = [
    process.execPath,
    launch,
    'foreground-service',
    config.dataDir,
    String(config.port),
  ];
  if (args.some((entry) => /[\r\n]/.test(entry)))
    throw new Error('The installation and data paths must be on one line.');
  if (process.platform === 'linux') return linux(action, args, stop);
  if (process.platform === 'darwin') return macos(action, args, stop, config.dataDir);
  if (process.platform === 'win32') return windows(action, args, stop);
  throw new Error('Runlane autostart is available on Linux, macOS and Windows.');
}
