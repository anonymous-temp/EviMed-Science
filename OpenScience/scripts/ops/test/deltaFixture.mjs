// A checkout path alone does not isolate Git. Hook and CI environments
// can redirect both the repository and its index outside a temporary tree.
// Give the shell that calls git archive the same isolation as git init.
export function fixtureGitEnv(home, parent = process.env) {
  return { PATH: parent.PATH, HOME: home, GIT_CONFIG_NOSYSTEM: "1" };
}
