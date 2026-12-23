/** Conformance tests of the example connector; `pnpm plugin test-connector plugins/<id>` runs this file. */
import { describe, expect, test } from 'vitest';
import { loadManifest, connectorManifestProblems } from '@runlane/plugin-sdk';
import { runConnectorContract } from '@runlane/sync-sdk/conformance';
import { exampleConnector } from './example-connector.ts';
import { ExampleSystem } from './example-system.ts';

describe('example connector', () => {
  runConnectorContract(
    (config) => {
      const system = new ExampleSystem();
      return { connector: exampleConnector.create(config), system, fetch: system.fetch };
    },
    { config: { pageSize: 40 } },
  );

  test('matches what the manifest declares', () => {
    const { manifest } = loadManifest(new URL('..', import.meta.url).pathname);
    expect(connectorManifestProblems(manifest, { 'example-board': exampleConnector })).toEqual([]);
  });
});
