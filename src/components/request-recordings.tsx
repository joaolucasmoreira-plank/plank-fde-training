import { Video } from "lucide-react";

import { customer } from "@/lib/customer";
import { FileUpload } from "@/components/file-upload";
import { RecordingQuestion } from "@/components/recording-question";
import type { RecordingSummary } from "@/lib/recordings";
import { askAboutRecording, attachRecording } from "@/lib/requests/actions";
import { clock } from "@/lib/video";

/** A fixed locale and time zone, so the server and every reader see the same time. */
export const readAt = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  timeZone: "UTC",
  timeZoneName: "short",
});

/** "1 on this request", "3 on this request", or none yet. */
function recordingCount(count: number): string {
  return count === 0
    ? `None yet. Attach a screen recording of up to 4 MB and ${customer.assistant} reads it into a timeline.`
    : `${count} on this request`;
}

/**
 * A request's Recordings section: each recording attached to it, with its
 * length, when WorkBot read it, its timeline and a box for questions about
 * it, and a button that attaches another.
 */
export function RequestRecordings({
  requestId,
  recordings,
}: {
  requestId: string;
  recordings: RecordingSummary[];
}) {
  return (
    <section
      aria-labelledby="recordings-heading"
      className="flex flex-col gap-4 border-t pt-6"
    >
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex flex-col gap-1">
          <h2 id="recordings-heading" className="text-lg font-semibold">
            Recordings
          </h2>
          <p className="text-sm text-muted-foreground">
            {recordingCount(recordings.length)}
          </p>
        </div>
        <FileUpload
          action={attachRecording.bind(null, requestId)}
          name="recording"
          accept="video/*"
          label="Attach a recording"
          pending="Reading the recording…"
          icon={<Video aria-hidden />}
        />
      </div>

      {recordings.map((recording) => {
        const upTo = recording.readUpTo;
        return (
          <article
            key={recording.id}
            className="flex flex-col gap-3 rounded-lg border p-4"
          >
            <div className="flex flex-col gap-1">
              <h3 className="font-medium break-all">{recording.name}</h3>
              <p className="text-sm text-muted-foreground">
                {clock(recording.seconds)} · read{" "}
                <time dateTime={recording.createdAt}>
                  {readAt.format(new Date(recording.createdAt))}
                </time>
              </p>
            </div>
            <ol className="flex flex-col gap-1 text-sm">
              {recording.summary.map((span) => (
                <li key={span.from} className="flex gap-3">
                  <span className="shrink-0 font-mono text-muted-foreground tabular-nums">
                    {clock(span.from)}–{clock(span.to)}
                  </span>
                  <span>{span.text}</span>
                </li>
              ))}
            </ol>
            {upTo !== null && (
              <p className="text-sm text-muted-foreground">
                {customer.assistant} read the first {clock(upTo)}.
              </p>
            )}
            <RecordingQuestion
              action={askAboutRecording.bind(null, recording.id)}
            />
          </article>
        );
      })}
    </section>
  );
}
