import { spawnSync } from 'node:child_process';

/** Fallback when no build or platform commit is known (local runs without git). */
export const DEFAULT_VERSION = 'dev';

const readGitCommit = (): string | undefined => {
  const git = spawnSync('git', ['rev-parse', '--short', 'HEAD'], { encoding: 'utf8' });
  return git.status === 0 ? git.stdout.trim() : undefined;
};

/**
 * Version reported by GET /version (spec-task4.md §6), first match wins:
 * 1. GIT_SHA         - Docker build arg (`--build-arg GIT_SHA=<sha>`); its default
 *                      "dev" means "not provided" and is skipped;
 * 2. RENDER_GIT_COMMIT - commit Render deployed (set by the platform);
 * 3. APP_VERSION     - explicit override;
 * 4. git rev-parse   - local runs from a checkout;
 * 5. "dev".
 */
export const resolveAppVersion = (
  env: NodeJS.ProcessEnv = process.env,
  gitCommit: () => string | undefined = readGitCommit,
): string => {
  const fromEnv = [env.GIT_SHA, env.RENDER_GIT_COMMIT, env.APP_VERSION].find(
    (value) => value !== undefined && value !== '' && value !== DEFAULT_VERSION,
  );
  return fromEnv ?? gitCommit() ?? DEFAULT_VERSION;
};
