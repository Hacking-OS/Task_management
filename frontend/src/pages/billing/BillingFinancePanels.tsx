import type {
  BillingReconciliationReport,
  InvoicePayment,
  Reimbursement,
  ReimbursementCategory,
} from "../../models/types";
import { FormField, inputClass } from "../../shared/FormField";
import { EmptyState } from "../../shared/StateBox";
import { PermissionGate } from "../../shared/PermissionGate";

function money(value: number): string {
  return value.toLocaleString(undefined, { style: "currency", currency: "USD" });
}

function reimbursementBadge(status: Reimbursement["status"]) {
  if (status === "paid") return <span className="badge badge-success">Paid</span>;
  if (status === "approved") return <span className="badge badge-info">Approved</span>;
  if (status === "rejected") return <span className="badge badge-muted">Rejected</span>;
  if (status === "submitted") return <span className="badge badge-warning">Submitted</span>;
  return <span className="badge badge-muted">Draft</span>;
}

type PaymentsPanelProps = {
  payments: InvoicePayment[];
  onOpenInvoice?: (invoiceId: string) => void;
  canRefund?: boolean;
};

export function BillingPaymentsPanel({ payments, onOpenInvoice, canRefund }: PaymentsPanelProps) {
  if (payments.length === 0) {
    return <EmptyState message="No payments recorded yet. Record a payment from an open invoice." />;
  }
  return (
    <section className="card">
      <h3 className="card-title">Payment ledger</h3>
      <div className="card-table-wrap">
        <table className="data-table">
          <thead>
            <tr>
              <th>Date</th>
              <th>Invoice</th>
              <th>Client</th>
              <th>Type</th>
              <th>Amount</th>
              <th>Method</th>
              <th>Recorded by</th>
              {canRefund ? <th /> : null}
            </tr>
          </thead>
          <tbody>
            {payments.map((p) => (
              <tr key={p.id}>
                <td>{new Date(p.paid_at).toLocaleDateString()}</td>
                <td>
                  {onOpenInvoice ? (
                    <button type="button" className="linkish" onClick={() => onOpenInvoice(p.invoice_id)}>
                      {p.invoice_number ?? p.invoice_id.slice(0, 8)}
                    </button>
                  ) : (
                    p.invoice_number
                  )}
                </td>
                <td>{p.client_name ?? "—"}</td>
                <td>
                  {(p.kind ?? "payment") === "refund" ? (
                    <span className="badge badge-warning">Refund</span>
                  ) : (
                    <span className="badge badge-success">Payment</span>
                  )}
                </td>
                <td>{(p.kind ?? "payment") === "refund" ? "−" : ""}{money(p.amount)}</td>
                <td className="muted">{p.method.toUpperCase()}</td>
                <td>{p.username ?? "—"}</td>
                {canRefund ? (
                  <td>
                    {onOpenInvoice ? (
                      <button type="button" className="btn btn-ghost btn-sm" onClick={() => onOpenInvoice(p.invoice_id)}>
                        View invoice
                      </button>
                    ) : null}
                  </td>
                ) : null}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

type ReconciliationPanelProps = {
  report: BillingReconciliationReport | null;
  loading: boolean;
};

export function BillingReconciliationPanel({ report, loading }: ReconciliationPanelProps) {
  if (loading) return <p className="muted">Loading reconciliation…</p>;
  if (!report) return <EmptyState message="Reconciliation data is not available." />;

  return (
    <div className="billing-reconcile">
      <section className="card">
        <h3 className="card-title">Reconciliation overview</h3>
        <div className="billing-stats">
          <div className="stat-card">
            <span className="muted">Unbilled (est.)</span>
            <strong>{money(report.unbilledValueEstimate)}</strong>
            <span className="muted">{report.unbilledHours.toFixed(1)}h accepted</span>
          </div>
          <div className="stat-card">
            <span className="muted">Invoiced</span>
            <strong>{money(report.invoicedTotal)}</strong>
            <span className="muted">Outstanding {money(report.outstandingAmount)}</span>
          </div>
          <div className="stat-card">
            <span className="muted">Payments ledger</span>
            <strong>{money(report.paymentsRecorded)}</strong>
            <span className="muted">{report.partialInvoices} partial invoice(s)</span>
          </div>
          <div className="stat-card">
            <span className="muted">Reimbursements</span>
            <strong>{money(report.reimbursementApproved)}</strong>
            <span className="muted">
              Submitted {money(report.reimbursementSubmitted)} · Paid {money(report.reimbursementPaid)}
            </span>
          </div>
        </div>
      </section>
      <section className="card">
        <h3 className="card-title">Issues &amp; follow-ups</h3>
        {report.issues.length === 0 ? (
          <p className="muted">Everything reconciles. No mismatches detected.</p>
        ) : (
          <ul className="billing-reconcile-issues">
            {report.issues.map((issue) => (
              <li key={`${issue.code}-${issue.invoice_id ?? issue.message}`} className={`is-${issue.severity}`}>
                <strong>{issue.severity === "error" ? "Error" : "Warning"}</strong>
                <span>{issue.message}</span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

const CATEGORIES: ReimbursementCategory[] = ["travel", "meals", "supplies", "software", "other"];

type ReimbursementsPanelProps = {
  items: Reimbursement[];
  canManage: boolean;
  canSubmit: boolean;
  saving: boolean;
  form: {
    title: string;
    category: ReimbursementCategory;
    amount: string;
    expenseDate: string;
    notes: string;
    receipt: File | null;
  };
  onFormChange: (patch: Partial<ReimbursementsPanelProps["form"]>) => void;
  onCreate: (e: React.FormEvent) => void;
  onSubmit: (id: string) => void;
  onApprove: (id: string) => void;
  onReject: (id: string) => void;
  onMarkPaid: (id: string) => void;
};

export function BillingReimbursementsPanel({
  items,
  canManage,
  canSubmit,
  saving,
  form,
  onFormChange,
  onCreate,
  onSubmit,
  onApprove,
  onReject,
  onMarkPaid,
}: ReimbursementsPanelProps) {
  return (
    <div className="billing-split">
      <PermissionGate permission="reimbursement.submit">
        <section className="card">
          <h3 className="card-title">New reimbursement</h3>
          <form className="form-grid" onSubmit={onCreate}>
            <FormField label="Title" required>
              <input
                className={inputClass("input")}
                value={form.title}
                onChange={(e) => onFormChange({ title: e.target.value })}
                maxLength={200}
              />
            </FormField>
            <FormField label="Category">
              <select
                className={inputClass("select")}
                value={form.category}
                onChange={(e) => onFormChange({ category: e.target.value as ReimbursementCategory })}
              >
                {CATEGORIES.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </FormField>
            <FormField label="Amount (USD)" required>
              <input
                className={inputClass("input")}
                type="number"
                min="0.01"
                step="0.01"
                value={form.amount}
                onChange={(e) => onFormChange({ amount: e.target.value })}
              />
            </FormField>
            <FormField label="Expense date" required>
              <input
                className={inputClass("input")}
                type="date"
                value={form.expenseDate}
                onChange={(e) => onFormChange({ expenseDate: e.target.value })}
              />
            </FormField>
            <FormField label="Receipt" hint="PDF or image (optional for draft; attach before submit).">
              <input
                className={inputClass("input")}
                type="file"
                accept="application/pdf,image/jpeg,image/png,image/webp,image/gif"
                onChange={(e) => onFormChange({ receipt: e.target.files?.[0] ?? null })}
              />
            </FormField>
            <FormField label="Notes">
              <textarea
                className={inputClass("input")}
                rows={2}
                value={form.notes}
                onChange={(e) => onFormChange({ notes: e.target.value })}
              />
            </FormField>
            {canSubmit ? (
              <button type="submit" className="btn btn-primary" disabled={saving}>
                Save draft
              </button>
            ) : null}
          </form>
        </section>
      </PermissionGate>

      <section className="card">
        <h3 className="card-title">Reimbursement requests</h3>
        <div className="card-table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>Title</th>
                <th>Person</th>
                <th>Date</th>
                <th>Amount</th>
                <th>Status</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {items.map((item) => (
                <tr key={item.id}>
                  <td>
                    <strong>{item.title}</strong>
                    <div className="muted">{item.category}</div>
                  </td>
                  <td>{item.username}</td>
                  <td>{item.expense_date}</td>
                  <td>{money(item.amount)}</td>
                  <td>{reimbursementBadge(item.status)}</td>
                  <td>
                    <div className="billing-invoice-actions">
                      {item.status === "draft" && canSubmit ? (
                        <button type="button" className="btn btn-sm btn-secondary" disabled={saving} onClick={() => onSubmit(item.id)}>
                          Submit
                        </button>
                      ) : null}
                      {item.status === "submitted" && canManage ? (
                        <>
                          <button type="button" className="btn btn-sm btn-primary" disabled={saving} onClick={() => onApprove(item.id)}>
                            Approve
                          </button>
                          <button type="button" className="btn btn-sm btn-danger" disabled={saving} onClick={() => onReject(item.id)}>
                            Reject
                          </button>
                        </>
                      ) : null}
                      {item.status === "approved" && canManage ? (
                        <button type="button" className="btn btn-sm btn-primary" disabled={saving} onClick={() => onMarkPaid(item.id)}>
                          Mark paid
                        </button>
                      ) : null}
                    </div>
                  </td>
                </tr>
              ))}
              {items.length === 0 && (
                <tr>
                  <td colSpan={6} className="muted">
                    No reimbursement requests yet.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}