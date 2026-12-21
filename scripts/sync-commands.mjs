// Writes OpenCode's commands, .opencode/commands/<skill>.md, from the skills
// in .claude/skills. Run it with `pnpm sync:commands` after changing a skill.
import {
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

const root = path.join(import.meta.dirname, "..");
export const skillsFolder = path.join(root, ".claude", "skills");
export const commandsFolder = path.join(root, ".opencode", "commands");

/**
 * The OpenCode command for a skill's SKILL.md. It keeps only the description,
 * the one front matter field both share. Claude Code runs a !`command` line
 * itself before the model reads the skill; OpenCode would too, without asking,
 * so the command tells the agent to run it instead.
 *
 * @param {string} skill
 */
export function toCommand(skill) {
  const [, frontMatter, body] = /^---\n(.*?)\n---\n(.*)$/s.exec(skill) ?? [];
  const description = frontMatter?.match(/^description: [^\s>|].*$/m)?.[0];
  if (!description) throw new Error("A skill needs a one-line description.");

  const command = body.replace(
    /^!`(.+)`$/gm,
    (_, shell) => `Run this and read its output:\n\n\`\`\`sh\n${shell}\n\`\`\``,
  );
  if (command.includes("!`")) {
    throw new Error("A skill's !`command` must be alone on its line.");
  }
  return `---\n${description}\n---\n${command}`;
}

/** Every skill's command, by file name. */
export function commands() {
  return new Map(
    readdirSync(skillsFolder, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map(({ name }) => [
        `${name}.md`,
        toCommand(
          readFileSync(path.join(skillsFolder, name, "SKILL.md"), "utf8"),
        ),
      ]),
  );
}

if (import.meta.main) {
  const files = commands();
  rmSync(commandsFolder, { recursive: true, force: true });
  mkdirSync(commandsFolder, { recursive: true });
  for (const [name, text] of files) {
    writeFileSync(path.join(commandsFolder, name), text);
  }
  console.log(`Wrote ${files.size} commands to .opencode/commands.`);
}
