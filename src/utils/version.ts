import { spawnSync } from 'node:child_process';

/**
 * Version reported by GET /version: APP_VERSION when the deployment sets it,
 * otherwise the git commit of the code that is running.
 */
export const resolveAppVersion = (): string => {
  if (process.env.APP_VERSION) {
    return process.env.APP_VERSION;
  }
  const git = spawnSync('git', ['rev-parse', '--short', 'HEAD'], { encoding: 'utf8' });
  return git.status === 0 ? git.stdout.trim() : 'unknown';
};
