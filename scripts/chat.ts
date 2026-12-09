// Sends one message to Claude Haiku, with WorkBot's system prompt, through
// anthropic().stream and prints the reply as it arrives, then the tokens it
// used:
//
//   pnpm chat "Say hello"
//
// It needs ANTHROPIC_API_KEY, from the environment or from .env.local.
// Node runs this file outside Next.js, with the react-server condition so
// src/lib/config.ts's `server-only` import loads its empty build.

try {
  // Variables already set in the environment win over the file.
  process.loadEnvFile(new URL("../.env.local", import.meta.url));
} catch (error) {
  if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
}

const message = process.argv.slice(2).join(" ").trim();
if (message === "") {
  console.error('Usage: pnpm chat "<message>"');
  process.exit(1);
}

// Imported after .env.local loads, since config reads the environment once.
const { anthropic } = await import("../src/lib/providers.ts");
const { systemPrompt } = await import("../src/lib/system-prompt.ts");

const provider = anthropic();
let usage;
try {
  usage = await provider.stream(
    { system: systemPrompt, messages: [{ role: "user", content: message }] },
    (text) => process.stdout.write(text),
  );
} catch (error) {
  console.error((error as Error).message);
  process.exit(1);
}
console.log(
  `\n\n${provider.models[0].id}: ${usage.inputTokens} input tokens, ${usage.outputTokens} output tokens`,
);
