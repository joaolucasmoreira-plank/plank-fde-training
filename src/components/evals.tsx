import { connection } from "next/server";

import { AdminCards, AdminSection } from "@/components/admin-section";
import { TableCell, TableRow } from "@/components/ui/table";
import { requireUser } from "@/lib/auth";
import {
  evalTasks,
  margin,
  readFleetNumbers,
  readFrameworkMeans,
  readNightlyRuns,
  readScoreboard,
  type EvalTask,
  type Run,
} from "@/lib/scoreboard";
import { modelHealth } from "@/lib/tracing";

/** How many of a task's newest runs its table lists. */
const shown = 20;

const when = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
  timeZone: "UTC",
});

const score = ({ mean, sd, cases, runs }: Run) =>
  `${mean.toFixed(2)} ± ${margin(sd, cases * runs).toFixed(2)}`;

/**
 * Each eval's recorded runs, the nightly ones too, then the last day's failed calls and fallbacks,
 * the framework comparison and the fleet's first tasks. Admins only: anyone
 * else goes to sign in, or gets the not-found page.
 */
export async function Evals() {
  await requireUser("/admin/evals", "admin");
  await connection();
  const [recorded, nightly, health, frameworks, fleet] = await Promise.all([
    readScoreboard(),
    readNightlyRuns(),
    modelHealth(24),
    readFrameworkMeans(),
    readFleetNumbers(),
  ]);
  const newest = [...recorded, ...(nightly ?? [])].sort(
    (a, b) => Date.parse(b.at) - Date.parse(a.at),
  );
  const total = (field: "failed" | "stoodIn") =>
    health
      .reduce((sum, model) => sum + model[field], 0)
      .toLocaleString("en-US");

  return (
    <>
      {nightly === null && (
        <p className="text-sm text-muted-foreground">
          The nightly runs couldn&apos;t be read from GitHub, so they&apos;re
          missing here.
        </p>
      )}
      {evalTasks.map((task) => (
        <TaskRuns
          key={task}
          task={task}
          newest={newest.filter((run) => run.task === task)}
        />
      ))}

      <AdminSection
        id="fallbacks"
        title="Fallbacks, last 24 hours"
        columns={["Model", "Calls", "Failed", "Error rate"]}
        before={
          <AdminCards
            cards={[
              ["Failed calls", total("failed")],
              ["Answered by the next model", total("stoodIn")],
            ]}
          />
        }
      >
        {health.map(({ model, calls, failed }) => (
          <TableRow key={model}>
            <TableCell className="font-mono text-xs">{model}</TableCell>
            <TableCell>{calls.toLocaleString("en-US")}</TableCell>
            <TableCell>{failed.toLocaleString("en-US")}</TableCell>
            <TableCell>{((failed / calls) * 100).toFixed(1)}%</TableCell>
          </TableRow>
        ))}
        {health.length === 0 && (
          <TableRow>
            <TableCell colSpan={4} className="text-muted-foreground">
              No model calls in the last 24 hours
            </TableCell>
          </TableRow>
        )}
      </AdminSection>

      <AdminSection
        id="frameworks"
        title={`The research agent on 3 frameworks (Day 23), means over ${frameworks[0].runs} topics`}
        columns={["Framework", "Time", "Tool calls", "Tokens in", "Cost"]}
      >
        {frameworks.map(
          ({ framework, seconds, toolCalls, tokensIn, dollars }) => (
            <TableRow key={framework}>
              <TableCell className="font-mono text-xs">{framework}</TableCell>
              <TableCell>{Math.round(seconds)} s</TableCell>
              <TableCell>{toolCalls.toFixed(1)}</TableCell>
              <TableCell>
                {Math.round(tokensIn).toLocaleString("en-US")}
              </TableCell>
              <TableCell>${dollars.toFixed(4)}</TableCell>
            </TableRow>
          ),
        )}
      </AdminSection>

      <section aria-labelledby="fleet" className="flex flex-col gap-3">
        <h2 id="fleet" className="text-sm font-medium text-muted-foreground">
          The fleet&apos;s first {fleet.tasks} tasks (Day 22)
        </h2>
        <AdminCards
          cards={[
            [
              "Merged",
              `${fleet.merged} in ${(fleet.minutes / 60).toFixed(1)} h`,
            ],
            ["An hour", ((fleet.merged / fleet.minutes) * 60).toFixed(1)],
            ["Reverted", fleet.reverted],
            [
              "Brief to merge",
              `${fleet.briefToMerge.median} min, p90 ${fleet.briefToMerge.p90}`,
            ],
          ]}
        />
      </section>
    </>
  );
}

/** One eval's runs, newest first, under its latest full score, or its latest smoke one without any. */
function TaskRuns({ task, newest }: { task: EvalTask; newest: Run[] }) {
  if (newest.length === 0) {
    return (
      <section aria-labelledby={task} className="flex flex-col gap-3">
        <h2 id={task} className="text-sm font-medium text-muted-foreground">
          {task}
        </h2>
        <p className="rounded-lg border border-dashed px-6 py-8 text-center text-sm text-muted-foreground">
          No recorded runs yet. Record one with{" "}
          <code>pnpm eval --task {task} --record</code>.
        </p>
      </section>
    );
  }
  // The small set has other cases, so its scores don't belong on one line.
  const full = newest.filter(({ smoke }) => !smoke);
  const latest = full[0] ?? newest[0];
  const judged = newest.some(({ judge }) => judge !== null);
  return (
    <AdminSection
      id={task}
      title={`${task}: ${score(latest)} on ${latest.route}${latest.smoke ? ", smoke only" : ""}`}
      aside={
        <Sparkline
          means={full
            // Two judges' scores can't be compared (D17).
            .filter(({ judge }) => judge === latest.judge)
            .slice(0, shown)
            .map(({ mean }) => mean)
            .toReversed()}
        />
      }
      columns={[
        "When (UTC)",
        "Commit",
        "Cases",
        "Route",
        "Prompt",
        ...(judged ? ["Judge"] : []),
        "Mean",
        "Hard",
        "Spend",
        "p95",
      ]}
    >
      {newest.slice(0, shown).map((run) => (
        <TableRow key={run.at}>
          <TableCell className="text-muted-foreground">
            <time dateTime={run.at}>{when.format(new Date(run.at))}</time>
          </TableCell>
          <TableCell className="font-mono text-xs">{run.commit}</TableCell>
          <TableCell>
            {run.cases} × {run.runs}{" "}
            <span className="text-xs text-muted-foreground">
              {run.smoke ? "smoke" : "full"}
            </span>
          </TableCell>
          <TableCell className="font-mono text-xs">{run.route}</TableCell>
          <TableCell className="font-mono text-xs">{run.prompt}</TableCell>
          {judged && (
            <TableCell className="font-mono text-xs">{run.judge}</TableCell>
          )}
          <TableCell>{score(run)}</TableCell>
          <TableCell
            className={
              run.hard > 0 ? "font-medium text-destructive" : undefined
            }
          >
            {run.hard}
          </TableCell>
          <TableCell>${run.dollars.toFixed(3)}</TableCell>
          <TableCell>
            {run.p95 === null ? "—" : `${Math.round(run.p95)} ms`}
          </TableCell>
        </TableRow>
      ))}
    </AdminSection>
  );
}

const width = 96;
const height = 24;
const inset = 4;

/** The full runs' means, oldest first, on a scale from 0 to 1. Nothing with fewer than 2. */
function Sparkline({ means }: { means: number[] }) {
  if (means.length < 2) return null;
  const points = means.map((mean, index) => [
    inset + (index / (means.length - 1)) * (width - 2 * inset),
    inset + (1 - mean) * (height - 2 * inset),
  ]);
  const [x, y] = points[points.length - 1];
  const label = `Means of the last ${means.length} full runs: ${means.map((mean) => mean.toFixed(2)).join(", ")}`;
  return (
    <svg
      role="img"
      aria-label={label}
      width={width}
      height={height}
      className="shrink-0"
    >
      <title>{label}</title>
      <polyline
        points={points.map((point) => point.join(",")).join(" ")}
        fill="none"
        stroke="currentColor"
        strokeWidth={2}
        strokeLinejoin="round"
        strokeLinecap="round"
      />
      <circle cx={x} cy={y} r={3} fill="currentColor" />
    </svg>
  );
}
