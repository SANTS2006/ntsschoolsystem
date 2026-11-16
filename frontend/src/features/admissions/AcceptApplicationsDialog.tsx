import { useState } from "react";

import { Alert } from "@/components/ui/Alert";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { Modal } from "@/components/ui/Modal";
import { Select } from "@/components/ui/Select";
import { useToast } from "@/components/ui/toastContext";
import type { ApiError } from "@/lib/api-client";
import { generalErrorMessage } from "@/lib/formErrors";

import type { ApplicationKind } from "./types";
import { useAcceptRoleOptions, useBulkAcceptApplications } from "./useAdmissionsCrud";

export interface Applicant {
  id: string;
  name: string;
  kind: ApplicationKind;
}

const COPY: Record<ApplicationKind, { heading: string; label: string; placeholder: string }> = {
  student: { heading: "Students", label: "Admission number", placeholder: "e.g. 2026/0042" },
  staff: { heading: "Staff", label: "Staff number", placeholder: "e.g. T-0017" },
};

/** Asks for what each accepted person needs before they're moved into the school's records: an
 * admission number for each student, and for each staff member a staff number and the role they're
 * being taken on as (applicants don't choose a role — the school decides it here). Students and staff
 * are entered separately so the two can't be mixed up. A student's account is created with the email
 * they entered on their application; a staff member's account gets the chosen role. */
export function AcceptApplicationsDialog({
  open,
  onClose,
  applicants,
  onDone,
}: {
  open: boolean;
  onClose: () => void;
  applicants: Applicant[];
  onDone: () => void;
}) {
  const { showToast } = useToast();
  const accept = useBulkAcceptApplications();
  const hasStaff = applicants.some((a) => a.kind === "staff");
  const roleOptions = useAcceptRoleOptions(open && hasStaff);
  const [numbers, setNumbers] = useState<Record<string, string>>({});
  const [roles, setRoles] = useState<Record<string, string>>({});
  const [rowErrors, setRowErrors] = useState<Record<string, string>>({});
  const [roleErrors, setRoleErrors] = useState<Record<string, string>>({});
  // People still waiting to be accepted — an accepted one drops off so only the problems remain.
  const [accepted, setAccepted] = useState<Set<string>>(new Set());
  const [formError, setFormError] = useState<string | null>(null);

  const remaining = applicants.filter((a) => !accepted.has(a.id));
  const groups = (["student", "staff"] as ApplicationKind[])
    .map((kind) => ({ kind, people: remaining.filter((a) => a.kind === kind) }))
    .filter((group) => group.people.length > 0);

  const setNumber = (id: string, value: string) => {
    setNumbers((prev) => ({ ...prev, [id]: value }));
    setRowErrors((prev) => (prev[id] ? { ...prev, [id]: "" } : prev));
  };

  const setRole = (id: string, value: string) => {
    setRoles((prev) => ({ ...prev, [id]: value }));
    setRoleErrors((prev) => (prev[id] ? { ...prev, [id]: "" } : prev));
  };

  const validate = (): { numberErrors: Record<string, string>; missingRoles: Record<string, string> } => {
    const numberErrors: Record<string, string> = {};
    const missingRoles: Record<string, string> = {};
    for (const group of groups) {
      const seen = new Map<string, string>();
      for (const person of group.people) {
        if (group.kind === "staff" && !roles[person.id]) missingRoles[person.id] = "Choose the role this person will have.";
        const value = (numbers[person.id] ?? "").trim();
        if (!value) {
          numberErrors[person.id] = `Enter the ${COPY[group.kind].label.toLowerCase()}.`;
          continue;
        }
        const clash = seen.get(value.toLowerCase());
        if (clash) numberErrors[person.id] = `Same as ${clash} — each number must be different.`;
        else seen.set(value.toLowerCase(), person.name);
      }
    }
    return { numberErrors, missingRoles };
  };

  const handleClose = () => {
    setNumbers({});
    setRoles({});
    setRowErrors({});
    setRoleErrors({});
    setAccepted(new Set());
    setFormError(null);
    onClose();
  };

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    setFormError(null);
    const { numberErrors, missingRoles } = validate();
    setRowErrors(numberErrors);
    setRoleErrors(missingRoles);
    if (Object.keys(numberErrors).length > 0 || Object.keys(missingRoles).length > 0) return;

    accept.mutate(
      {
        applicationIds: remaining.map((a) => a.id),
        numbers: Object.fromEntries(remaining.map((a) => [a.id, (numbers[a.id] ?? "").trim()])),
        roles: Object.fromEntries(remaining.filter((a) => a.kind === "staff").map((a) => [a.id, roles[a.id]])),
      },
      {
        onSuccess: ({ accepted: count, skipped }) => {
          const failed = new Map(skipped.map((s) => [s.id, s.reason]));
          const done = new Set([...accepted, ...remaining.filter((a) => !failed.has(a.id)).map((a) => a.id)]);
          if (count > 0) showToast({ title: `Accepted ${count} applicant(s)` });
          if (failed.size === 0) {
            handleClose();
            onDone();
            return;
          }
          setAccepted(done);
          setRowErrors(Object.fromEntries([...failed].map(([id, reason]) => [id, reason])));
          setFormError(
            `Some applicants could not be accepted: ${skipped.map((s) => `${s.name} — ${s.reason}`).join("; ")}`,
          );
        },
        onError: (err: ApiError) => setFormError(generalErrorMessage(err)),
      },
    );
  };

  return (
    <Modal open={open} onClose={handleClose} title={`Accept ${remaining.length || applicants.length} applicant(s)`} maxWidthClassName="max-w-xl">
      <form onSubmit={submit} className="flex flex-col gap-5">
        <p className="text-sm text-[var(--color-text-muted)]">
          Enter the number each person will be known by{hasStaff ? ", and choose the role each staff member will have" : ""}.
          Accepted applicants get a record in the school's students or staff list and are emailed their sign-in details.
        </p>
        {formError && <Alert tone="danger">{formError}</Alert>}
        {hasStaff && roleOptions.isError && (
          <Alert tone="danger">Could not load the school's roles: {roleOptions.error.message}</Alert>
        )}

        {groups.map((group) => (
          <fieldset key={group.kind} className="flex flex-col gap-3 rounded-lg border border-[var(--color-border)] p-3">
            <legend className="px-1 text-sm font-semibold text-[var(--color-text)]">
              {COPY[group.kind].heading} — {COPY[group.kind].label.toLowerCase()}
              {group.kind === "staff" ? " and role" : ""}
            </legend>
            {group.people.map((person) =>
              group.kind === "staff" ? (
                <div key={person.id} className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <Input
                    label={person.name}
                    placeholder={COPY.staff.placeholder}
                    value={numbers[person.id] ?? ""}
                    maxLength={50}
                    onChange={(e) => setNumber(person.id, e.target.value)}
                    error={rowErrors[person.id] || undefined}
                  />
                  <Select
                    label="Role"
                    value={roles[person.id] ?? ""}
                    onChange={(e) => setRole(person.id, e.target.value)}
                    error={roleErrors[person.id] || undefined}
                    disabled={roleOptions.isLoading}
                  >
                    <option value="">{roleOptions.isLoading ? "Loading roles…" : "Choose a role"}</option>
                    {roleOptions.data?.map((role) => (
                      <option key={role.id} value={role.id}>
                        {role.name}
                      </option>
                    ))}
                  </Select>
                </div>
              ) : (
                <Input
                  key={person.id}
                  label={person.name}
                  placeholder={COPY.student.placeholder}
                  value={numbers[person.id] ?? ""}
                  maxLength={50}
                  onChange={(e) => setNumber(person.id, e.target.value)}
                  error={rowErrors[person.id] || undefined}
                />
              ),
            )}
          </fieldset>
        ))}

        <div className="flex justify-end gap-3">
          <Button type="button" variant="secondary" onClick={handleClose}>
            Cancel
          </Button>
          <Button type="submit" isLoading={accept.isPending} disabled={remaining.length === 0}>
            Accept
          </Button>
        </div>
      </form>
    </Modal>
  );
}
