// Decides which commands a review session of the fleet's queue may run. Claude
// Code calls it before each one (a PreToolUse hook, set in fleet.mjs). A pull
// request's text could talk a reviewer into anything, and what the reviewer
// answers is posted in public, so only plain commands that read this
// repository's commits, pull requests and issues get through.

/** @param {string} path no way out of the folder */
const inside = (path) => !/^[/-]/.test(path) && !path.split("/").includes("..");
const gitFlag =
  /^(--|-[ept]|-n|-U?\d+|--(stat|name-only|name-status|oneline|short|verify|quiet|no-patch|unified=\d+|format=%\w+))$/;
/** A commit by its hash: a branch or a stash may hold work nobody pushed. */
const commits = /^(HEAD|[0-9a-f]{7,40}(\.{2,3}[0-9a-f]{7,40})?)$/;

/** @param {string} command */
export function readsOnly(command) {
  // Words with a space between them, quoted or not, and nothing a shell reads,
  // such as zsh's `=name`, which it replaces with a path.
  const word = /'[^'\n]*'|"[^"\n$`\\!]*"|[\w./:,@+-][\w./:=,@%+-]*/.source;
  if (!new RegExp(`^(${word})( +(${word}))*$`).test(command)) return false;
  const [program, first, second, ...rest] = (
    command.match(new RegExp(word, "g")) ?? []
  ).map((each) => each.replace(/^(['"])(.*)\1$/, "$2"));

  if (program === "git") {
    const args = [second ?? "", ...rest];
    const dashes = args.includes("--") ? args.indexOf("--") : args.length;
    return (
      ["diff", "show", "log", "cat-file", "rev-parse"].includes(first) &&
      args.every((each, at) => {
        if (at > dashes) return inside(each);
        const [, path] = /^[0-9a-f]{7,40}:(.+)$/.exec(each) ?? [];
        return path
          ? inside(path)
          : gitFlag.test(each) || commits.test(each) || /^\d+$/.test(each);
      })
    );
  }
  const [number, ...options] = rest;
  return (
    program === "gh" &&
    ["pr", "issue"].includes(first) &&
    second === "view" &&
    /^\d+$/.test(number ?? "") &&
    /^(--json [a-zA-Z,]+( --jq \.[\w.]*)?)?$/.test(options.join(" "))
  );
}

if (import.meta.main) {
  let input = "";
  for await (const chunk of process.stdin) input += chunk;
  const allowed = readsOnly(JSON.parse(input).tool_input.command.trim());
  console.log(
    JSON.stringify({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: allowed ? "allow" : "deny",
        permissionDecisionReason: allowed
          ? "It only reads."
          : "A review runs one plain command per call: git diff, show, log, cat-file or rev-parse with full commit hashes and paths inside the repository, or gh pr view or gh issue view with a number and --json. Use Read, Grep and Glob for files.",
      },
    }),
  );
}
