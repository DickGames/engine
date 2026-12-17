/** Scene stack director: async loads with abort, overlay pause, single dispose. */

export type DirectorScene = {
  pause?(reason: string): void;
  resume?(reason: string): void;
  dispose(): void;
};

export type DirectorLoad<T extends DirectorScene = DirectorScene> = (
  id: string,
  signal: AbortSignal,
) => PromiseLike<T> | T;

export type DirectorOptions<T extends DirectorScene = DirectorScene> = {
  load: DirectorLoad<T>;
};

export type Director<T extends DirectorScene = DirectorScene> = {
  replace(id: string): Promise<T | null>;
  push(id: string): Promise<T | null>;
  pop(): T | null;
  readonly current: T | null;
  readonly stack: T[];
  dispose(): void;
};

export function createDirector<T extends DirectorScene = DirectorScene>(
  options: DirectorOptions<T>,
): Director<T>;

export default createDirector;
