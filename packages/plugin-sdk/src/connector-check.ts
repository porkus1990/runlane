/** Checks behind `pnpm plugin test-connector <path>` (SY-9). */
import { existsSync, realpathSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { capabilityMismatches, type ConnectorFactory } from '@runlane/sync-sdk';
import type { PluginManifest } from '@runlane/shared';
import { loadManifest } from './manifest.ts';

/** File every connector plugin has: it calls `runConnectorContract` for each connector. */
export const CONNECTOR_TEST_FILE = 'src/connector.test.ts';

/**
 * Differences between what the manifest declares and what the connectors report themselves. The manifest is what
 * the owner confirmed, so the connector must not claim more (or other) than that.
 */
export function connectorManifestProblems(
  manifest: PluginManifest,
  connectors: Record<string, ConnectorFactory>,
  configs: Record<string, unknown> = {},
): string[] {
  const problems: string[] = [];
  const declared = manifest.sync?.connectors ?? [];
  if (declared.length === 0) problems.push('Das Manifest deklariert keine Konnektoren („sync“).');
  for (const entry of declared) {
    const factory = connectors[entry.name];
    if (!factory) {
      problems.push(`Konnektor ${entry.name} ist deklariert, aber nicht implementiert.`);
      continue;
    }
    const connector = factory.create(configs[entry.name] ?? {});
    const description = connector.describe();
    if (description.name !== entry.name) problems.push(`${entry.name}: Name weicht ab.`);
    if (description.version !== entry.version) problems.push(`${entry.name}: Version weicht ab.`);
    if ([...description.capabilities].sort().join() !== [...entry.capabilities].sort().join()) {
      problems.push(`${entry.name}: Fähigkeiten weichen vom Manifest ab.`);
    }
    problems.push(...capabilityMismatches(connector).map((p) => `${entry.name}: ${p}`));
  }
  for (const name of Object.keys(connectors)) {
    if (!declared.some((c) => c.name === name)) {
      problems.push(`Konnektor ${name} ist implementiert, aber nicht im Manifest deklariert.`);
    }
  }
  return problems;
}

export interface ConnectorTestPlan {
  manifest: PluginManifest;
  /** Absolute path of the test file, relative path to the repository root for the test runner. */
  testFile: string;
  testFileRelative: string;
}

/** Validates the plugin folder and names the test file to run; throws an `Error` with a German message. */
export function planConnectorTest(path: string, repoRoot: string): ConnectorTestPlan {
  const dir = resolve(path);
  if (!existsSync(dir)) throw new Error(`Ordner nicht gefunden: ${path}`);
  const real = realpathSync(dir);
  const pluginsDir = realpathSync(join(repoRoot, 'plugins'));
  if (!real.startsWith(pluginsDir + sep)) {
    throw new Error('Das Plugin muss unter plugins/ liegen, damit der Testlauf es findet.');
  }
  const { manifest } = loadManifest(real);
  if (!manifest.sync) throw new Error('Das Manifest hat keinen Abschnitt „sync“.');
  const testFile = join(real, CONNECTOR_TEST_FILE);
  if (!existsSync(testFile))
    throw new Error(`${CONNECTOR_TEST_FILE} fehlt (runConnectorContract).`);
  return { manifest, testFile, testFileRelative: relative(repoRoot, testFile) };
}
