import { ArrowLeft, CheckCircle2, History, Search, UserX } from "lucide-react";
import { useState } from "react";
import { useNavigate } from "react-router-dom";

import { Alert } from "@/components/ui/Alert";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/EmptyState";
import { ExportCsvButton } from "@/components/ui/ExportCsvButton";
import { Input } from "@/components/ui/Input";
import { Modal } from "@/components/ui/Modal";
import { Pagination } from "@/components/ui/Pagination";
import { ScrollReveal } from "@/components/ui/ScrollReveal";
import { Select } from "@/components/ui/Select";
import { FullPageSpinner, Spinner } from "@/components/ui/Spinner";
import { StatRow } from "@/components/ui/StatRow";
import {
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableHeaderCell,
  TableRowLink,
} from "@/components/ui/Table";
import { Textarea } from "@/components/ui/Textarea";
import { useToast } from "@/components/ui/toastContext";
import { useHasPermission } from "@/features/auth/useAuth";
import { useDebounce } from "@/hooks/useDebounce";
import { useSummaryStats } from "@/hooks/useSummaryStats";
import type { ApiError } from "@/lib/api-client";

import { AcceptApplicationsDialog } from "./AcceptApplicationsDialog";
import { applicationStatusLabel, applicationStatusTone } from "./statusTone";
import type { Application, ApplicationKind, ApplicationStatus } from "./types";
import { describeSkipped, useApplicationList, useBulkRejectApplications } from "./useAdmissionsCrud";

const PAGE_SIZE = 25;

function formatDate(value: string | null): string {
  if (!value) return "—";
  return new Date(value).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
}

/** Every application that has been decided — accepted or rejected. This is the only place a decision
 * can be changed: a rejected applicant can be accepted (their student/staff record is created, or
 * re-activated if they were accepted before), and an accepted one can be rejected (their record is
 * deactivated and their sign-in disabled, never deleted). */
export function ApplicationHistoryPage() {
  const navigate = useNavigate();
  const { showToast } = useToast();
  const canUpdate = useHasPermission("admissions.update");

  const [page, setPage] = useState(1);
  const [search, setSearch] = useState("");
  const [kind, setKind] = useState<ApplicationKind | "">("");
  const [statusFilter, setStatusFilter] = useState<ApplicationStatus | "">("");
  const debouncedSearch = useDebounce(search);

  // Selected rows, kept by id (a selection can span pages) with what the actions need to know.
  const [selected, setSelected] = useState<Record<string, Application>>({});
  const [acceptOpen, setAcceptOpen] = useState(false);
  const [rejectOpen, setRejectOpen] = useState(false);
  const [rejectReason, setRejectReason] = useState("");

  const filterParams = {
    stage: "history" as const,
    search: debouncedSearch || undefined,
    kind: kind || undefined,
    status: statusFilter || undefined,
  };
  const { data, isLoading, isError, error, isFetching } = useApplicationList({
    page,
    page_size: PAGE_SIZE,
    ordering: "-created_at",
    ...filterParams,
  });
  const { data: stats } = useSummaryStats("admissions/applications", filterParams);
  const bulkReject = useBulkRejectApplications();

  const selectedList = Object.values(selected);
  const toAccept = selectedList.filter((a) => a.status === "rejected");
  const toReject = selectedList.filter((a) => a.status === "accepted");
  const acceptedInRejection = toReject.length;

  const pageRows = data?.results ?? [];
  const allSelectedOnPage = pageRows.length > 0 && pageRows.every((a) => selected[a.id]);

  const toggleOne = (application: Application) =>
    setSelected((current) => {
      const next = { ...current };
      if (next[application.id]) delete next[application.id];
      else next[application.id] = application;
      return next;
    });

  const toggleAllOnPage = () =>
    setSelected((current) => {
      const next = { ...current };
      for (const application of pageRows) {
        if (allSelectedOnPage) delete next[application.id];
        else next[application.id] = application;
      }
      return next;
    });

  const handleReject = () => {
    bulkReject.mutate(
      { applicationIds: toReject.map((a) => a.id), reason: rejectReason, includeAccepted: true },
      {
        onSuccess: ({ updated, skipped }) => {
          showToast({ title: `Changed ${updated} application(s) to rejected`, description: describeSkipped(skipped) });
          setSelected({});
          setRejectOpen(false);
          setRejectReason("");
        },
        onError: (err: ApiError) =>
          showToast({ title: "Could not change the applications to rejected", description: err.message, tone: "danger" }),
      },
    );
  };

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-[var(--color-text)]">Application history</h1>
          <p className="mt-1 text-sm text-[var(--color-text-muted)]">
            Applications that have been accepted or rejected. Select any to change the decision.
          </p>
        </div>
        <Button variant="secondary" size="sm" onClick={() => navigate("/admissions/applications")}>
          <ArrowLeft className="size-4" aria-hidden="true" />
          Open applications
        </Button>
      </div>

      {stats && (
        <ScrollReveal>
          <StatRow
            items={[
              { key: "total", label: "Decided", value: stats.total as number, icon: History },
              { key: "accepted", label: "Accepted", value: stats.accepted as number, tone: "success", icon: CheckCircle2 },
              { key: "rejected", label: "Rejected", value: stats.rejected as number, tone: "danger", icon: UserX },
            ]}
          />
        </ScrollReveal>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap gap-3">
          <div className="w-full max-w-xs">
            <Input
              icon={Search}
              placeholder="Search by name or email"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(1);
              }}
            />
          </div>
          <div className="w-full max-w-[160px]">
            <Select
              value={kind}
              onChange={(e) => {
                setKind(e.target.value as ApplicationKind | "");
                setPage(1);
              }}
            >
              <option value="">All applicants</option>
              <option value="student">Student</option>
              <option value="staff">Staff</option>
            </Select>
          </div>
          <div className="w-full max-w-[180px]">
            <Select
              value={statusFilter}
              onChange={(e) => {
                setStatusFilter(e.target.value as ApplicationStatus | "");
                setPage(1);
              }}
            >
              <option value="">Accepted and rejected</option>
              <option value="accepted">Accepted</option>
              <option value="rejected">Rejected</option>
            </Select>
          </div>
        </div>
        <ExportCsvButton path="/admissions/applications/" params={filterParams} filename="application-history.csv" />
      </div>

      {canUpdate && selectedList.length > 0 && (
        <div className="flex flex-wrap items-center gap-3 rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-subtle)] px-4 py-2.5">
          <span className="text-sm font-medium text-[var(--color-text)]">{selectedList.length} selected</span>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => setAcceptOpen(true)}
            disabled={toAccept.length === 0}
            title={toAccept.length === 0 ? "Select at least one rejected application" : undefined}
          >
            Change to accepted{toAccept.length > 0 ? ` (${toAccept.length})` : ""}
          </Button>
          <Button
            variant="danger"
            size="sm"
            onClick={() => setRejectOpen(true)}
            disabled={toReject.length === 0}
            title={toReject.length === 0 ? "Select at least one accepted application" : undefined}
          >
            Change to rejected{toReject.length > 0 ? ` (${toReject.length})` : ""}
          </Button>
          <Button variant="secondary" size="sm" onClick={() => setSelected({})}>
            Clear selection
          </Button>
        </div>
      )}

      {isError && <Alert tone="danger">{(error as ApiError).message}</Alert>}

      {isLoading ? (
        <FullPageSpinner />
      ) : data && data.results.length === 0 ? (
        <EmptyState
          icon={History}
          title="No decided applications yet"
          description="Applications appear here once they've been accepted or rejected."
        />
      ) : data ? (
        <ScrollReveal>
          <TableContainer>
            <Table>
              <TableHead>
                <tr>
                  {canUpdate && (
                    <TableHeaderCell className="w-10">
                      <input
                        type="checkbox"
                        aria-label="Select all applications on this page"
                        checked={allSelectedOnPage}
                        onChange={toggleAllOnPage}
                        className="size-4 rounded border-[var(--color-border)]"
                      />
                    </TableHeaderCell>
                  )}
                  <TableHeaderCell>Name</TableHeaderCell>
                  <TableHeaderCell>Kind</TableHeaderCell>
                  <TableHeaderCell>Class / role</TableHeaderCell>
                  <TableHeaderCell>Decision</TableHeaderCell>
                  <TableHeaderCell>Decided on</TableHeaderCell>
                  <TableHeaderCell>Decided by</TableHeaderCell>
                </tr>
              </TableHead>
              <TableBody>
                {data.results.map((application) => (
                  <TableRowLink
                    key={application.id}
                    onClick={() => navigate(`/admissions/applications/${application.id}`)}
                  >
                    {canUpdate && (
                      <TableCell onClick={(e) => e.stopPropagation()}>
                        <input
                          type="checkbox"
                          aria-label={`Select ${application.full_name}`}
                          checked={!!selected[application.id]}
                          onChange={() => toggleOne(application)}
                          className="size-4 rounded border-[var(--color-border)]"
                        />
                      </TableCell>
                    )}
                    <TableCell className="font-medium">{application.full_name}</TableCell>
                    <TableCell className="capitalize">{application.kind}</TableCell>
                    <TableCell>
                      {(application.kind === "student"
                        ? application.applying_for_class_name
                        : application.applying_for_role_name) ?? <span className="text-[var(--color-text-muted)]">—</span>}
                    </TableCell>
                    <TableCell>
                      <Badge tone={applicationStatusTone(application.status)}>
                        {applicationStatusLabel(application.status)}
                      </Badge>
                      {application.status === "rejected" && application.rejection_reason && (
                        <p className="mt-1 max-w-xs truncate text-xs text-[var(--color-text-muted)]" title={application.rejection_reason}>
                          {application.rejection_reason}
                        </p>
                      )}
                    </TableCell>
                    <TableCell>{formatDate(application.decided_at)}</TableCell>
                    <TableCell>{application.reviewed_by_name ?? "—"}</TableCell>
                  </TableRowLink>
                ))}
              </TableBody>
            </Table>
            <div className="border-t border-[var(--color-border)]">
              <Pagination page={page} pageSize={PAGE_SIZE} count={data.count} onPageChange={setPage} />
            </div>
          </TableContainer>
        </ScrollReveal>
      ) : null}

      {isFetching && !isLoading && (
        <div className="flex justify-center">
          <Spinner />
        </div>
      )}

      <AcceptApplicationsDialog
        open={acceptOpen}
        onClose={() => setAcceptOpen(false)}
        applicants={toAccept.map((a) => ({ id: a.id, name: a.full_name, kind: a.kind }))}
        onDone={() => setSelected({})}
      />

      <Modal
        open={rejectOpen}
        onClose={() => setRejectOpen(false)}
        title={`Change ${toReject.length} accepted application(s) to rejected`}
      >
        <div className="flex flex-col gap-4">
          {acceptedInRejection > 0 && (
            <Alert tone="warning">
              These applicants were accepted. Their student or staff record will be deactivated and their sign-in
              disabled (nothing is deleted — accepting them again restores it). They'll be emailed that their
              application was rejected.
            </Alert>
          )}
          <Textarea
            label="Reason (optional)"
            rows={3}
            value={rejectReason}
            onChange={(e) => setRejectReason(e.target.value)}
            placeholder="Shared with the applicant in their notification email."
          />
          <div className="flex justify-end gap-3">
            <Button type="button" variant="secondary" onClick={() => setRejectOpen(false)}>
              Cancel
            </Button>
            <Button type="button" variant="danger" onClick={handleReject} isLoading={bulkReject.isPending}>
              Change to rejected
            </Button>
          </div>
        </div>
      </Modal>
    </div>
  );
}
