import type { FormEvent } from "react";
import type { InvoiceDetail, PaymentMethod } from "../../models/types";
import { FormField, inputClass } from "../../shared/FormField";

function money(value: number): string {
  return value.toLocaleString(undefined, { style: "currency", currency: "USD" });
}

type BillingRoleGuideProps = {
  isPortal: boolean;
  canManage: boolean;
  canCreate: boolean;
  canPay: boolean;
  canReimburse: boolean;
};

export function BillingRoleGuide({ isPortal, canManage, canCreate, canPay, canReimburse }: BillingRoleGuideProps) {
  if (isPortal) {
    return (
      <section className="card billing-role-guide">
        <h3 className="card-title">Client billing</h3>
        <p className="resource-section-hint">
          View invoices for your organization, pay the remaining balance, and upload proof. Refunds and voids are handled
          by your workspace billing contact.
        </p>
        <ul className="billing-role-list">
          <li><strong>Pay</strong> — use <em>Pay full balance</em> on an open invoice.</li>
          <li><strong>Questions</strong> — message your workspace manager if hours or amounts look wrong.</li>
        </ul>
      </section>
    );
  }

  return (
    <section className="card billing-role-guide">
      <h3 className="card-title">Who does what</h3>
      <div className="billing-role-grid">
        <div>
          <strong>Workspace managers</strong>
          <p className="muted">
            {canCreate ? "Create invoices from accepted hours, " : ""}
            {canManage ? "record refunds, void invoices, " : ""}
            reconcile the ledger, and manage client portal access.
          </p>
        </div>
        <div>
          <strong>Clients (portal)</strong>
          <p className="muted">Pay open invoices and attach payment proof. They cannot create invoices or issue refunds.</p>
        </div>
        <div>
          <strong>Team</strong>
          <p className="muted">
            {canReimburse
              ? "Submit expense reimbursements on the Reimbursements tab for manager approval."
              : "Log time on timesheets; managers accept hours before invoicing."}
          </p>
        </div>
      </div>
    </section>
  );
}

type EasyPayBarProps = {
  balance: number;
  isPortal: boolean;
  disabled?: boolean;
  onPayFull: () => void;
  onPayHalf: () => void;
  onCustom: () => void;
};

export function BillingEasyPayBar({ balance, isPortal, disabled, onPayFull, onPayHalf, onCustom }: EasyPayBarProps) {
  if (balance < 0.01) return null;
  const half = Math.round((balance / 2) * 100) / 100;

  return (
    <div className="billing-easy-pay">
      <p className="billing-easy-pay-lead">
        {isPortal ? "Pay this invoice" : "Quick payment"}
        {" · "}
        <strong>{money(balance)}</strong> due
      </p>
      <div className="billing-easy-pay-actions">
        <button type="button" className="btn btn-primary btn-sm" disabled={disabled} onClick={onPayFull}>
          Pay full balance
        </button>
        {balance >= 2 && (
          <button type="button" className="btn btn-secondary btn-sm" disabled={disabled} onClick={onPayHalf}>
            Pay {money(half)} (50%)
          </button>
        )}
        <button type="button" className="btn btn-ghost btn-sm" disabled={disabled} onClick={onCustom}>
          Custom amount…
        </button>
      </div>
    </div>
  );
}

type RefundFormProps = {
  open: boolean;
  maxRefund: number;
  saving: boolean;
  amount: string;
  method: PaymentMethod;
  reference: string;
  note: string;
  error?: string;
  onAmountChange: (v: string) => void;
  onMethodChange: (v: PaymentMethod) => void;
  onReferenceChange: (v: string) => void;
  onNoteChange: (v: string) => void;
  onClose: () => void;
  onSubmit: (e: FormEvent) => void;
};

export function BillingRefundForm({
  open,
  maxRefund,
  saving,
  amount,
  method,
  reference,
  note,
  error,
  onAmountChange,
  onMethodChange,
  onReferenceChange,
  onNoteChange,
  onClose,
  onSubmit,
}: RefundFormProps) {
  if (!open) return null;

  return (
    <form className="billing-refund-form" onSubmit={onSubmit} noValidate>
      <h4 className="billing-proof-title">Issue refund (workspace manager)</h4>
      <p className="muted resource-section-hint">
        Refunds reduce collected balance and notify the client. Up to <strong>{money(maxRefund)}</strong> can be
        returned on this invoice.
      </p>
      <FormField label="Refund amount (USD)" required>
        <input
          className={inputClass("input")}
          type="number"
          min="0.01"
          step="0.01"
          max={maxRefund}
          value={amount}
          onChange={(e) => onAmountChange(e.target.value)}
        />
      </FormField>
      <FormField label="Method">
        <select className={inputClass("select")} value={method} onChange={(e) => onMethodChange(e.target.value as PaymentMethod)}>
          {(["wire", "ach", "card", "check", "cash", "other"] as PaymentMethod[]).map((m) => (
            <option key={m} value={m}>{m.toUpperCase()}</option>
          ))}
        </select>
      </FormField>
      <FormField label="Reference">
        <input
          className={inputClass("input")}
          value={reference}
          onChange={(e) => onReferenceChange(e.target.value)}
          placeholder="Credit memo, reversal id…"
          maxLength={120}
        />
      </FormField>
      <FormField label="Reason / note">
        <input
          className={inputClass("input")}
          value={note}
          onChange={(e) => onNoteChange(e.target.value)}
          maxLength={2000}
        />
      </FormField>
      {error ? <p className="form-error">{error}</p> : null}
      <div className="billing-invoice-actions">
        <button type="button" className="btn btn-ghost btn-sm" disabled={saving} onClick={onClose}>
          Cancel
        </button>
        <button type="submit" className="btn btn-danger btn-sm" disabled={saving}>
          {saving ? "Processing…" : "Record refund"}
        </button>
      </div>
    </form>
  );
}

export function invoiceCollected(invoice: InvoiceDetail): number {
  return invoice.amount_paid ?? 0;
}