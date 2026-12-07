import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { RequestStatusActions } from "@/components/request-status-actions";
import type { Status } from "@/lib/requests/schema";

// Each form's action is changeStatus bound to the id and a status.
const bind = vi.hoisted(() => vi.fn(() => async () => {}));
vi.mock("@/lib/requests/actions", () => ({ changeStatus: { bind } }));

const id = "5b0c3f1e-6a4d-4a8e-9f2b-1c2d3e4f5a6b";

function buttonLabels(status: Status) {
  const markup = renderToStaticMarkup(
    <RequestStatusActions id={id} status={status} />,
  );
  return [...markup.matchAll(/<button[^>]*>([^<]*)<\/button>/g)].map(
    ([, label]) => label,
  );
}

describe("RequestStatusActions", () => {
  it.each<[Status, string[]]>([
    ["open", ["Mark in progress", "Mark done"]],
    ["in_progress", ["Reopen", "Mark done"]],
    ["done", ["Reopen", "Mark in progress"]],
  ])("offers every other status when the request is %s", (status, labels) => {
    expect(buttonLabels(status)).toEqual(labels);
  });

  it("puts each button in its own form, as a submit button", () => {
    const markup = renderToStaticMarkup(
      <RequestStatusActions id={id} status="open" />,
    );

    expect(markup.match(/<form/g)).toHaveLength(2);
    expect(markup.match(/<button[^>]*type="submit"/g)).toHaveLength(2);
  });

  it("binds each form to changeStatus with the id and its target status", () => {
    bind.mockClear();

    renderToStaticMarkup(<RequestStatusActions id={id} status="in_progress" />);

    expect(bind.mock.calls).toEqual([
      [null, id, "open"],
      [null, id, "done"],
    ]);
  });
});
