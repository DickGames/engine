/** No-import plugin registry: validate graph, stable topo install, rollback, reverse dispose. */

export type ExtensionDisposer = () => void;

export type ExtensionSetup = (host: unknown) => ExtensionDisposer;

export type ExtensionPlugin = {
  id: string;
  api: number;
  requires?: readonly string[];
  setup: ExtensionSetup;
};

export type Extensions = {
  install(plugins: readonly ExtensionPlugin[], host?: unknown): void;
  remove(id: string): void;
  list(): string[];
  dispose(): void;
};

export function createExtensions(apiVersion?: number): Extensions;
