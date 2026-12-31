"use client";

import { KeyRound, Plus } from "lucide-react";
import { useActionState, useLayoutEffect, useState } from "react";

import { AdminSection } from "@/components/admin-section";
import { PendingButton } from "@/components/pending-button";
import {
  FormError,
  LevelForm,
  LevelSelect,
  UnsavedNotice,
} from "@/components/people-forms";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { TableCell, TableRow } from "@/components/ui/table";
import {
  changeService,
  type Issued,
  type KeyFormState,
  makeKey,
} from "@/lib/service-actions";
import type { Service, ServiceKey } from "@/lib/services";

const lifetimes = {
  "7": "7 days",
  "30": "30 days",
  custom: "Custom",
  never: "Never",
};

/** How long a new key lasts, with a box for the days when it's custom. */
function ExpirySelect({ id, label }: { id?: string; label: string }) {
  const [expiry, setExpiry] = useState("7");
  // Kept here, since React empties the form after each action.
  const [days, setDays] = useState("");
  return (
    <div className="flex items-center gap-2">
      <Select
        name="expiry"
        items={lifetimes}
        value={expiry}
        onValueChange={(chosen) => chosen && setExpiry(chosen)}
      >
        <SelectTrigger className="w-28" id={id} aria-label={label}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {Object.entries(lifetimes).map(([value, text]) => (
            <SelectItem key={value} value={value}>
              {text}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {expiry === "custom" && (
        <Input
          name="days"
          inputMode="numeric"
          placeholder="Days"
          aria-label={`${label}, in days, from 1 to 365`}
          className="w-20"
          value={days}
          onChange={(event) => setDays(event.target.value)}
        />
      )}
    </div>
  );
}

const day = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  year: "numeric",
  timeZone: "UTC",
});
const minute = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
  timeZone: "UTC",
  timeZoneName: "short",
});

/** A key's last 4 characters, how it stands, and a button that revokes it. */
function KeyRow({ made, of }: { made: ServiceKey; of: string }) {
  const [{ error }, action] = useActionState(changeService, {});
  const { id, last4, issuedBy, expiresAt, expired, lastUsedAt, revokedAt } =
    made;
  const state = revokedAt
    ? `revoked ${day.format(revokedAt)}`
    : !expiresAt
      ? "never expires"
      : `${expired ? "expired" : "expires"} ${day.format(expiresAt)}`;
  return (
    <li className="flex items-center justify-between gap-4">
      <div className="min-w-0 wrap-anywhere">
        <p>
          <span className="font-mono">…{last4}</span> {state}
        </p>
        <p className="text-xs text-muted-foreground">
          {lastUsedAt ? `used ${minute.format(lastUsedAt)}` : "never used"} · by{" "}
          {issuedBy}
        </p>
        <FormError message={error} />
      </div>
      {!revokedAt && (
        <form action={action}>
          <input type="hidden" name="key" value={id} />
          <PendingButton
            name="change"
            value="revoke"
            variant="outline"
            size="sm"
            busy="Revoking…"
            aria-label={`Revoke the key ending in ${last4} of ${of}`}
          >
            Revoke
          </PendingButton>
        </form>
      )}
    </li>
  );
}

/** A form that adds a service, the key it or a row just made, and every service with its keys. */
export function ServicesPanel({ services }: { services: Service[] }) {
  const [issued, setIssued] = useState<Issued[]>([]);
  const [{ error, service: failed, values, added = 0 }, action] =
    useActionState<KeyFormState, FormData>(async (previous, formData) => {
      // Only the count goes back, never a key.
      const { issued, ...state } = await makeKey(
        { added: previous.added },
        formData,
      );
      if (issued) setIssued((shown) => [...shown, issued]);
      return state;
    }, {});
  // Next.js keeps a page's state after someone leaves it, and a key is shown
  // once, so they're put away as they go.
  useLayoutEffect(() => () => setIssued([]), []);
  const working = services.flatMap(({ name, keys }) =>
    keys.filter((one) => !one.revokedAt).map((one) => name + one.last4),
  );
  // One that was revoked since, or whose service is gone, is no use to copy.
  const toCopy = issued.filter(({ service, key }) =>
    working.includes(service + key.slice(-4)),
  );

  return (
    <>
      <form action={action} className="flex flex-col gap-3" noValidate>
        <div className="flex flex-col gap-4 sm:flex-row sm:items-end">
          <div className="flex flex-1 flex-col gap-2">
            <Label htmlFor="service-name">Service name</Label>
            <Input
              id="service-name"
              name="name"
              defaultValue={values?.name}
              placeholder="Intake service"
              autoComplete="off"
              required
            />
          </div>
          <div className="flex flex-col gap-2">
            <Label htmlFor="service-level">Level</Label>
            <LevelSelect
              key={added} // Back to viewer, as for people.
              id="service-level"
              level={values?.level || "viewer"}
            />
          </div>
          <div className="flex flex-col gap-2">
            <Label htmlFor="service-expiry">Key expires in</Label>
            <ExpirySelect
              key={added}
              id="service-expiry"
              label="Key expires in"
            />
          </div>
          <PendingButton busy="Adding…">
            <Plus aria-hidden />
            Add service
          </PendingButton>
        </div>
        <FormError message={failed === undefined ? error : undefined} />
      </form>
      <div role="status" className="empty:hidden">
        {toCopy.length > 0 && (
          <div className="flex flex-col gap-3 rounded-md border bg-muted/40 px-3 py-2 text-sm">
            {toCopy.map(({ service, key }) => (
              <div key={key} className="flex flex-col gap-1">
                <p>
                  The key for <strong>{service}</strong>, shown this once. Copy
                  it now:
                </p>
                <code className="font-mono break-all select-all">{key}</code>
              </div>
            ))}
          </div>
        )}
      </div>
      <div className="group/people">
        <AdminSection
          id="services"
          title="Services that can call the API"
          columns={["Name", "Level", "Keys"]}
          before={<UnsavedNotice />}
        >
          {services.length === 0 && (
            <TableRow>
              <TableCell colSpan={3} className="text-muted-foreground">
                No services yet.
              </TableCell>
            </TableRow>
          )}
          {services.map(({ name, level, keys }) => (
            <TableRow key={name} className="[&>td]:align-top">
              <TableCell className="max-w-60 min-w-28 font-medium break-words whitespace-normal">
                {name}
              </TableCell>
              <TableCell>
                <LevelForm
                  key={level}
                  action={changeService}
                  field="service"
                  who={name}
                  level={level}
                />
              </TableCell>
              <TableCell className="min-w-72 whitespace-normal">
                <div className="flex flex-col gap-3">
                  <ul className="flex flex-col gap-3">
                    {keys.map((one) => (
                      <KeyRow key={one.id} made={one} of={name} />
                    ))}
                  </ul>
                  <form action={action} className="flex items-center gap-2">
                    <input type="hidden" name="service" value={name} />
                    <ExpirySelect
                      key={keys.length}
                      label={`New key for ${name} expires in`}
                    />
                    <PendingButton
                      variant="ghost"
                      size="sm"
                      busy="Making…"
                      aria-label={`New key for ${name}`}
                    >
                      <KeyRound aria-hidden />
                      New key
                    </PendingButton>
                  </form>
                  <FormError message={failed === name ? error : undefined} />
                </div>
              </TableCell>
            </TableRow>
          ))}
        </AdminSection>
      </div>
    </>
  );
}
