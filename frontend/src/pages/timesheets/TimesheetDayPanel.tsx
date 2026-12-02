import { useEffect, useId, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import type { Issue, Subtask, Task, TimeEntry, TimesheetReviewStatus } from "../../models/types";
import { EntityTypeBadge } from "../../shared/entityType";
import { parseDateKey } from "../../utils/calendar";

interface TimesheetDayPanelProps {
  open: boolean;
  dateKey: string | null;
  entries: TimeEntry[];
  tasks: Task[];
  issues: Issue[];
  subtasks: Subtask[];
  currentUserId?: string;
  resolveUserLabel: (userId: string) => string;
  canReview: boolean;
  reviewing?: boolean;
  onClose: () => void;
  onReviewEntry: (entryId: string, status: TimesheetReviewStatus) => void;
  onReviewAll: (status: "accepted" | "rejected") => void;
  onDelete?: (entryId: string) => void;
  canDelete?: boolean;
  canDeleteAll?: boolean;
}

type ReviewDialogTarget =
  | { scope: "entry"; entryId: string }
  | { scope: "day" }
  | null;

function resolveEntryLabel(
  entry: TimeEntry,
  tasks: Task[],
  issues: Issue[],
  subtasks: Subtask[]
): string {
  if (entry.entity_type === "task") return tasks.find((t) => t.id === entry.entity_id)?.title ?? entry.entity_id.slice(0, 8);
  if (entry.entity_type === "issue") return issues.find((i) => i.id === entry.entity_id)?.title ?? entry.entity_id.slice(0, 8);
  return subtasks.find((s) => s.id === entry.entity_id)?.title ?? entry.entity_id.slice(0, 8);
}

function billingStatus(entry: TimeEntry): TimesheetReviewStatus {
  return entry.billing_status ?? "pending";
}

function StatusBadge({
  entry,
  canReview,
  onOpenReview,
}: {
  entry: TimeEntry;
  canReview: boolean;
  onOpenReview: () => void;
}) {
  if (entry.invoice_id) {
    return <span className="badge badge-info">Billed</span>;
  }

  const status = billingStatus(entry);
  const badgeClass =
    status === "accepted"
      ? "badge badge-success"
      : status === "rejected"
        ? "badge badge-danger"
        : "badge badge-muted";
  const label =
    status === "accepted" ? "Accepted" : status === "rejected" ? "Rejected" : "Pending review";

  if (!canReview) {
    return <span className={badgeClass}>{label}</span>;
  }

  return (
    <button
      type="button"
      className={`badge badge-btn ${badgeClass}`}
      onClick={onOpenReview}
      title="Change billing review"
    >
      {label}
    </button>
  );
}

export function TimesheetDayPanel({
  open,
  dateKey,
  entries,
  tasks,
  issues,
  subtasks,
  currentUserId,
  resolveUserLabel,
  canReview,
  reviewing,
  onClose,
  onReviewEntry,
  onReviewAll,
  onDelete,
  canDelete,
  canDeleteAll,
}: TimesheetDayPanelProps) {
  const titleId = useId();
  const dialogTitleId = useId();
  const [entering, setEntering] = useState(false);
  const [reviewDialog, setReviewDialog] = useState<ReviewDialogTarget>(null);

  useEffect(() => {
    if (!open || !dateKey) {
      setEntering(false);
      return;
    }
    setEntering(true);
    const timer = window.setTimeout(() => setEntering(false), 200);
    return () => window.clearTimeout(timer);
  }, [open, dateKey]);

  useEffect(() => {
    if (!open) setReviewDialog(null);
  }, [open]);

  const dayEntries = useMemo(
    () => (dateKey ? entries.filter((e) => e.work_date === dateKey) : []),
    [entries, dateKey]
  );

  const totalHours = useMemo(
    () => dayEntries.reduce((sum, e) => sum + e.hours, 0),
    [dayEntries]
  );

  const pendingCount = useMemo(
    () => dayEntries.filter((e) => !e.invoice_id && billingStatus(e) === "pending").length,
    [dayEntries]
  );

  const dialogEntry = useMemo(() => {
    if (reviewDialog?.scope !== "entry") return null;
    return dayEntries.find((e) => e.id === reviewDialog.entryId) ?? null;
  }, [dayEntries, reviewDialog]);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (reviewDialog) {
        setReviewDialog(null);
        return;
      }
      onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose, reviewDialog]);

  if (!open || !dateKey) return null;

  const dateLabel = parseDateKey(dateKey).toLocaleDateString(undefined, {
    weekday: "long",
    month: "long",
    day: "numeric",
    year: "numeric",
  });

  const applyEntryReview = (status: TimesheetReviewStatus) => {
    if (!dialogEntry) return;
    onReviewEntry(dialogEntry.id, status);
    setReviewDialog(null);
  };

  const applyDayReview = (status: "accepted" | "rejected") => {
    onReviewAll(status);
    setReviewDialog(null);
  };

  const reviewDialogUi =
    reviewDialog && canReview ? (
      <div className="timesheet-review-dialog-root" role="presentation">
        <button
          type="button"
          className="timesheet-review-dialog-backdrop"
          aria-label="Close review dialog"
          onClick={() => setReviewDialog(null)}
        />
        <div
          className="timesheet-review-dialog"
          role="dialog"
          aria-modal="true"
          aria-labelledby={dialogTitleId}
          onMouseDown={(e) => e.stopPropagation()}
        >
          <h3 id={dialogTitleId} className="timesheet-review-dialog-title">
            {reviewDialog.scope === "day" ? "Review this day" : "Billing review"}
          </h3>

          {reviewDialog.scope === "day" ? (
            <>
              <p className="muted timesheet-review-dialog-lead">
                Apply the same decision to all <strong>{pendingCount}</strong> pending{" "}
                {pendingCount === 1 ? "entry" : "entries"} on this day.
              </p>
              <div className="timesheet-review-dialog-actions">
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={reviewing}
                  onClick={() => applyDayReview("accepted")}
                >
                  Accept all for billing
                </button>
                <button
                  type="button"
                  className="btn btn-danger"
                  disabled={reviewing}
                  onClick={() => applyDayReview("rejected")}
                >
                  Reject all
                </button>
                <button type="button" className="btn btn-ghost" disabled={reviewing} onClick={() => setReviewDialog(null)}>
                  Cancel
                </button>
              </div>
            </>
          ) : dialogEntry ? (
            <>
              <p className="muted timesheet-review-dialog-lead">
                <strong>{resolveEntryLabel(dialogEntry, tasks, issues, subtasks)}</strong>
                {" · "}
                {dialogEntry.hours.toFixed(2)}h
              </p>
              {dialogEntry.invoice_id ? (
                <p className="muted">This entry is invoiced and cannot be changed until the invoice is voided.</p>
              ) : billingStatus(dialogEntry) === "pending" ? (
                <div className="timesheet-review-dialog-actions">
                  <button
                    type="button"
                    className="btn btn-primary"
                    disabled={reviewing}
                    onClick={() => applyEntryReview("accepted")}
                  >
                    Accept for billing
                  </button>
                  <button
                    type="button"
                    className="btn btn-danger"
                    disabled={reviewing}
                    onClick={() => applyEntryReview("rejected")}
                  >
                    Reject
                  </button>
                  <button type="button" className="btn btn-ghost" disabled={reviewing} onClick={() => setReviewDialog(null)}>
                    Cancel
                  </button>
                </div>
              ) : (
                <div className="timesheet-review-dialog-actions">
                  {billingStatus(dialogEntry) === "accepted" ? (
                    <button
                      type="button"
                      className="btn btn-danger"
                      disabled={reviewing}
                      onClick={() => applyEntryReview("rejected")}
                    >
                      Change to rejected
                    </button>
                  ) : (
                    <button
                      type="button"
                      className="btn btn-primary"
                      disabled={reviewing}
                      onClick={() => applyEntryReview("accepted")}
                    >
                      Change to accepted
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn btn-secondary"
                    disabled={reviewing}
                    onClick={() => applyEntryReview("pending")}
                  >
                    Reset to pending
                  </button>
                  <button type="button" className="btn btn-ghost" disabled={reviewing} onClick={() => setReviewDialog(null)}>
                    Cancel
                  </button>
                </div>
              )}
            </>
          ) : null}
        </div>
      </div>
    ) : null;

  const panel = (
    <div className={`timesheet-drawer-root${entering ? " is-entering" : ""}`} role="presentation">
      <button type="button" className="timesheet-drawer-backdrop" aria-label="Close timesheet panel" onClick={onClose} />
      <aside
        className={`timesheet-drawer${reviewing ? " is-busy" : ""}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-busy={reviewing === true}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <header className="timesheet-drawer-header">
          <div>
            <h2 id={titleId} className="timesheet-drawer-title">Day timesheet</h2>
            <p className="muted">{dateLabel}</p>
          </div>
          <button type="button" className="btn btn-ghost btn-sm" onClick={onClose}>
            Close
          </button>
        </header>

        <div className="timesheet-drawer-summary">
          <div className="timesheet-drawer-stat">
            <span className="muted">Hours</span>
            <strong>{totalHours.toFixed(1)}h</strong>
          </div>
          <div className="timesheet-drawer-stat">
            <span className="muted">Entries</span>
            <strong>{dayEntries.length}</strong>
          </div>
          {canReview && (
            <div className="timesheet-drawer-stat">
              <span className="muted">Pending</span>
              <strong>{pendingCount}</strong>
            </div>
          )}
        </div>

        {canReview && pendingCount > 0 && (
          <div className="timesheet-drawer-review-bar">
            <p className="resource-section-hint">
              Click a status badge to review one entry, or review all pending hours for this day.
            </p>
            <button
              type="button"
              className="btn btn-ghost btn-sm timesheet-drawer-review-day"
              disabled={reviewing}
              onClick={() => setReviewDialog({ scope: "day" })}
            >
              Review all pending ({pendingCount})…
            </button>
          </div>
        )}

        <div className="timesheet-drawer-body">
          {dayEntries.length === 0 ? (
            <p className="muted">No time logged on this day.</p>
          ) : (
            <ul className="timesheet-drawer-list">
              {dayEntries.map((entry) => {
                const status = billingStatus(entry);
                const billed = Boolean(entry.invoice_id);
                const isPending = status === "pending" && !billed;
                const showDelete =
                  isPending &&
                  canDelete &&
                  onDelete &&
                  (entry.user_id === currentUserId || canDeleteAll);

                return (
                  <li key={entry.id} className="timesheet-drawer-item">
                    <div className="timesheet-drawer-item-top">
                      <div>
                        <div className="timesheet-drawer-item-title-row">
                          <EntityTypeBadge type={entry.entity_type} compact />
                          <strong>{resolveEntryLabel(entry, tasks, issues, subtasks)}</strong>
                        </div>
                        <p className="muted">
                          {entry.hours.toFixed(2)}h ·{" "}
                          {entry.user_id === currentUserId ? "You" : resolveUserLabel(entry.user_id)}
                        </p>
                        {entry.description ? <p className="timesheet-drawer-item-desc">{entry.description}</p> : null}
                      </div>
                      {canReview && (
                        <StatusBadge
                          entry={entry}
                          canReview={canReview}
                          onOpenReview={() => setReviewDialog({ scope: "entry", entryId: entry.id })}
                        />
                      )}
                      {!canReview && (
                        billed ? (
                          <span className="badge badge-info">Billed</span>
                        ) : status === "accepted" ? (
                          <span className="badge badge-success">Accepted</span>
                        ) : status === "rejected" ? (
                          <span className="badge badge-danger">Rejected</span>
                        ) : (
                          <span className="badge badge-muted">Pending review</span>
                        )
                      )}
                    </div>

                    {(showDelete || (billed && canReview)) && (
                      <div className="timesheet-drawer-item-actions">
                        {billed && canReview && (
                          <p className="muted timesheet-drawer-locked-hint">Locked — already invoiced.</p>
                        )}
                        {showDelete && (
                          <button
                            type="button"
                            className="btn btn-danger btn-sm"
                            disabled={reviewing}
                            onClick={() => onDelete(entry.id)}
                          >
                            Delete
                          </button>
                        )}
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </aside>
      {reviewDialogUi}
    </div>
  );

  return createPortal(panel, document.body);
}