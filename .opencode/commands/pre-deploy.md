---
description: Check that the project is ready to deploy (types, tests, no console.log in src/, required environment variables set) and report a pass or fail table with a verdict. Use when the user runs /pre-deploy.
---

Each check below ends with its own result, and one that fails doesn't stop the rest.

## Type check

Run this and read its output:

```sh
pnpm typecheck 2>&1 && echo "RESULT: PASS" || echo "RESULT: FAIL"
```

## Tests

Run this and read its output:

```sh
pnpm test 2>&1 && echo "RESULT: PASS" || echo "RESULT: FAIL"
```

## console.log under src/

Run this and read its output:

```sh
grep -rn --exclude="*.test.ts" --exclude="*.test.tsx" "console\.log" src || echo "RESULT: grep exit $?"
```

## Environment variables

Run this and read its output:

```sh
node --env-file-if-exists=.env.local -e 'const fs=require("fs");if(!fs.existsSync(".env.example")){console.log("RESULT: FAIL, no .env.example");process.exit(0)}const names=fs.readFileSync(".env.example","utf8").split("\n").map(l=>l.trim()).filter(l=>l&&!l.startsWith("#")).map(l=>l.replace(/^export\s+/,"").split("=")[0].trim());const missing=names.filter(n=>!process.env[n]);console.log(missing.length?"RESULT: FAIL, missing "+missing.join(", "):"RESULT: PASS, all "+names.length+" set")'
```

## Your answer

Reply with exactly two things and nothing else: no introduction, no advice, no offer to fix anything.

1. A table with the columns Check, Result and Details, one row per check above, in this order:
   - **Type check**: PASS if its output ends with `RESULT: PASS`, otherwise FAIL. On FAIL, name the first error with its file and line.
   - **Tests**: PASS if its output ends with `RESULT: PASS`, otherwise FAIL. On FAIL, name the failing tests.
   - **No console.log in src/**: PASS if the output is only `RESULT: grep exit 1` (grep's code for no matches). Otherwise FAIL: list each `file:line` it found, or, for `RESULT: grep exit 2`, say the scan itself failed and quote grep's error.
   - **Environment variables**: PASS if the output contains `RESULT: PASS`, otherwise FAIL. Give the missing names, or the number checked.
2. One line under the table: **Verdict: ready to deploy** if every check passed, otherwise **Verdict: not ready**, followed by the failing checks.
