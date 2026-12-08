/**
 * Conventional Commits for every commit of a PR (CI job `conventional-commits`,
 * locally: `npm run lint:commits`). Merge commits are ignored by commitlint.
 */
export default {
  extends: ['@commitlint/config-conventional'],
};
