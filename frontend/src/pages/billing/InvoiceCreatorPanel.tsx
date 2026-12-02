import { useMemo, useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import type { BillingClient, PaymentMethod, UnbilledTimeEntry } from "../../models/types";
import { EntityTypeBadge } from "../../shared/entityType";
import { FormField, inputClass } from "../../shared/FormField";
import { PermissionGate } from "../../shared/PermissionGate";
import type { FormErrors } from "../../utils/validation";

export type DiscountMode = "fixed" | "percent";

type CreatorStep = "hours" | "pricing" | "review";

export type InvoiceCreatorPanelProps = {
  unbilled: UnbilledTimeEntry[];
  activeClients: BillingClient[];
  canManageClients: boolean;
  selectedIds: string[];
  onToggleEntry: (id: string) => void;
  onToggleAll: () => void;
  clientId: string;
  onSelectClient: (id: string) => void;
  hourlyRate: string;
  onHourlyRateChange: (value: string) => void;
  discount: string;
  onDiscountChange: (value: string) => void;
  discountMode: DiscountMode;
  onDiscountModeChange: (mode: DiscountMode) => void;
  dueAt: string;
  onDueAtChange: (value: string) => void;
  notes: string;
  onNotesChange: (value: string) => void;
  invoiceErrors: FormErrors<"client" | "entries" | "hourlyRate" | "discount" | "dueAt" | "notes">;
  invoiceFormError: string;
  saving: boolean;
  canRecordPayment: boolean;
  recordPayment: boolean;
  onRecordPaymentChange: (value: boolean) => void;
  payAmount: string;
  onPayAmountChange: (value: string) => void;
  payMethod: PaymentMethod;
  onPayMethodChange: (value: PaymentMethod) => void;
  payReference: string;
  onPayReferenceChange: (value: string) => void;
  payNote: string;
  onPayNoteChange: (value: string) => void;
  onSubmit: (e: FormEvent) => void;
};

function money(value: number): string {
  return value.toLocaleString(undefined, { style: "currency", currency: "USD" });
}

const STEPS: { id: CreatorStep; label: string }[] = [
  { id: "hours", label: "Hours" },
  { id: "pricing", label: "Client & pricing" },
  { id: "review", label: "Review & send" },
];

export function InvoiceCreatorPanel({
  unbilled,
  activeClients,
  canManageClients,
  selectedIds,
  onToggleEntry,
  onToggleAll,
  clientId,
  onSelectClient,
  hourlyRate,
  onHourlyRateChange,
  discount,
  onDiscountChange,
  discountMode,
  onDiscountModeChange,
  dueAt,
  onDueAtChange,
  notes,
  onNotesChange,
  invoiceErrors,
  invoiceFormError,
  saving,
  canRecordPayment,
  recordPayment,
  onRecordPaymentChange,
  payAmount,
  onPayAmountChange,
  payMethod,
  onPayMethodChange,
  payReference,
  onPayReferenceChange,
  payNote,
  onPayNoteChange,
  onSubmit,
}: InvoiceCreatorPanelProps) {
  const [step, setStep] = useState<CreatorStep>("hours");

  const selectedEntries = useMemo(
    () => unbilled.filter((e) => selectedIds.includes(e.id)),
    [unbilled, selectedIds]
  );
  const selectedHours = useMemo(
    () => selectedEntries.reduce((sum, e) => sum + e.hours, 0),
    [selectedEntries]
  );
  const rateNum = Number(hourlyRate) || 0;
  const discountRaw = Number(discount) || 0;
  const previewSubtotal = Math.round(selectedHours * rateNum * 100) / 100;
  const discountAmount =
    discountMode === "percent"
      ? Math.round(Math.min(previewSubtotal, previewSubtotal * (discountRaw / 100)) * 100) / 100
      : discountRaw;
  const previewTotal = Math.round(Math.max(0, previewSubtotal - discountAmount) * 100) / 100;

  const clientLabel = activeClients.find((c) => c.id === clientId)?.name ?? "—";

  const goNext = () => {
    if (step === "hours") setStep("pricing");
    else if (step === "pricing") setStep("review");
  };

  const goBack = () => {
    if (step === "review") setStep("pricing");
    else if (step === "pricing") setStep("hours");
  };

  return (
    <PermissionGate anyOf={["billing.create", "billing.manage"]}>
      <section className="card invoice-creator">
        <div className="invoice-creator-head">
          <div>
            <h3 className="card-title">Invoice creator</h3>
            <p className="resource-section-hint">
              Management workflow: select accepted hours, apply rate and discount, create the invoice, and optionally
              record a payment in one pass.
            </p>
          </div>
        </div>

        <ol className="invoice-creator-steps" aria-label="Invoice creation steps">
          {STEPS.map((s, index) => (
            <li
              key={s.id}
              className={`invoice-creator-step${step === s.id ? " is-active" : ""}${STEPS.findIndex((x) => x.id === step) > index ? " is-done" : ""}`}
            >
              <span className="invoice-creator-step-num">{index + 1}</span>
              <span>{s.label}</span>
            </li>
          ))}
        </ol>

        {step === "hours" && (
          <div className="invoice-creator-pane">
            <h4 className="invoice-creator-pane-title">Billable hours</h4>
            <p className="muted">
              Only timesheet entries marked <strong>accepted</strong> appear here.{" "}
              <Link to="/timesheets">Review timesheets</Link> first if needed.
            </p>
            <div className="card-table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>
                      <input
                        type="checkbox"
                        checked={unbilled.length > 0 && selectedIds.length === unbilled.length}
                        onChange={onToggleAll}
                        aria-label="Select all unbilled entries"
                      />
                    </th>
                    <th>Date</th>
                    <th>Item</th>
                    <th>Person</th>
                    <th>Hours</th>
                  </tr>
                </thead>
                <tbody>
                  {unbilled.map((entry) => (
                    <tr key={entry.id}>
                      <td>
                        <input
                          type="checkbox"
                          checked={selectedIds.includes(entry.id)}
                          onChange={() => onToggleEntry(entry.id)}
                          aria-label={`Select ${entry.entity_title}`}
                        />
                      </td>
                      <td>{entry.work_date}</td>
                      <td>
                        <div className="timesheet-drawer-item-title-row">
                          <EntityTypeBadge type={entry.entity_type} compact />
                          <span>{entry.entity_title}</span>
                        </div>
                        {entry.description ? <p className="muted">{entry.description}</p> : null}
                      </td>
                      <td>{entry.username}</td>
                      <td>{entry.hours.toFixed(2)}</td>
                    </tr>
                  ))}
                  {unbilled.length === 0 && (
                    <tr>
                      <td colSpan={5} className="muted">
                        No accepted unbilled hours yet.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
            {invoiceErrors.entries ? <p className="field-error" role="alert">{invoiceErrors.entries}</p> : null}
            <div className="invoice-creator-nav">
              <span className="muted">
                {selectedIds.length} selected · {selectedHours.toFixed(2)}h
              </span>
              <button type="button" className="btn btn-primary" onClick={goNext} disabled={selectedIds.length === 0}>
                Next: pricing
              </button>
            </div>
          </div>
        )}

        {step === "pricing" && (
          <div className="invoice-creator-pane">
            <h4 className="invoice-creator-pane-title">Client, rate &amp; discount</h4>
            <div className="form-grid">
              <FormField
                label="Client"
                required
                error={invoiceErrors.client}
                hint={
                  activeClients.length === 0
                    ? canManageClients
                      ? "Add a client on the Clients tab first."
                      : "Ask an owner or admin to add a client."
                    : undefined
                }
              >
                <select
                  className={inputClass("select", invoiceErrors.client)}
                  value={clientId}
                  onChange={(e) => onSelectClient(e.target.value)}
                >
                  <option value="">Select…</option>
                  {activeClients.map((client) => (
                    <option key={client.id} value={client.id}>
                      {client.name}
                      {client.hourly_rate > 0 ? ` · ${money(client.hourly_rate)}/h` : ""}
                    </option>
                  ))}
                </select>
              </FormField>
              <FormField label="Hourly rate (USD)" required error={invoiceErrors.hourlyRate}>
                <input
                  className={inputClass("input", invoiceErrors.hourlyRate)}
                  type="number"
                  min="0.01"
                  step="0.01"
                  value={hourlyRate}
                  onChange={(e) => onHourlyRateChange(e.target.value)}
                />
              </FormField>
              <FormField label="Discount type">
                <select
                  className={inputClass("select")}
                  value={discountMode}
                  onChange={(e) => onDiscountModeChange(e.target.value as DiscountMode)}
                >
                  <option value="fixed">Fixed amount ($)</option>
                  <option value="percent">Percent of subtotal (%)</option>
                </select>
              </FormField>
              <FormField
                label={discountMode === "percent" ? "Discount percent" : "Discount amount"}
                error={invoiceErrors.discount}
              >
                <input
                  className={inputClass("input", invoiceErrors.discount)}
                  type="number"
                  min="0"
                  step={discountMode === "percent" ? "0.1" : "0.01"}
                  max={discountMode === "percent" ? "100" : undefined}
                  value={discount}
                  onChange={(e) => onDiscountChange(e.target.value)}
                />
              </FormField>
              <FormField label="Due date" error={invoiceErrors.dueAt}>
                <input
                  className={inputClass("input", invoiceErrors.dueAt)}
                  type="date"
                  value={dueAt}
                  onChange={(e) => onDueAtChange(e.target.value)}
                />
              </FormField>
              <FormField label="Invoice notes" className="span-2" error={invoiceErrors.notes}>
                <input
                  className={inputClass("input", invoiceErrors.notes)}
                  value={notes}
                  onChange={(e) => onNotesChange(e.target.value)}
                  placeholder="Shown on the invoice"
                  maxLength={500}
                />
              </FormField>
            </div>
            <div className="billing-preview">
              <div><span className="muted">Hours</span><strong>{selectedHours.toFixed(2)}</strong></div>
              <div><span className="muted">Subtotal</span><strong>{money(previewSubtotal)}</strong></div>
              <div><span className="muted">Discount</span><strong>−{money(discountAmount)}</strong></div>
              <div><span className="muted">Invoice total</span><strong>{money(previewTotal)}</strong></div>
            </div>
            <div className="invoice-creator-nav">
              <button type="button" className="btn btn-ghost" onClick={goBack}>
                Back
              </button>
              <button type="button" className="btn btn-primary" onClick={goNext} disabled={!clientId}>
                Next: review
              </button>
            </div>
          </div>
        )}

        {step === "review" && (
          <form className="invoice-creator-pane" onSubmit={onSubmit} noValidate>
            <h4 className="invoice-creator-pane-title">Review &amp; create invoice</h4>
            <dl className="invoice-creator-summary">
              <div><dt>Client</dt><dd>{clientLabel}</dd></div>
              <div><dt>Hours</dt><dd>{selectedHours.toFixed(2)}</dd></div>
              <div><dt>Rate</dt><dd>{money(rateNum)}/h</dd></div>
              <div><dt>Discount</dt><dd>−{money(discountAmount)}{discountMode === "percent" ? ` (${discountRaw}%)` : ""}</dd></div>
              <div><dt>Total due</dt><dd><strong>{money(previewTotal)}</strong></dd></div>
              {dueAt ? <div><dt>Due</dt><dd>{dueAt}</dd></div> : null}
            </dl>
            <ul className="invoice-creator-lines muted">
              {selectedEntries.map((entry) => (
                <li key={entry.id}>
                  {entry.work_date} · {entry.entity_title} · {entry.hours.toFixed(2)}h · {entry.username}
                </li>
              ))}
            </ul>

            {canRecordPayment && (
              <section className="invoice-creator-payment card-nested">
                <label className="invoice-creator-check">
                  <input
                    type="checkbox"
                    checked={recordPayment}
                    onChange={(e) => onRecordPaymentChange(e.target.checked)}
                  />
                  Record payment when invoice is created
                </label>
                {recordPayment && (
                  <div className="form-grid invoice-creator-payment-fields">
                    <FormField label="Payment amount (USD)" hint={`Balance after invoice: ${money(previewTotal)}`}>
                      <input
                        className={inputClass("input")}
                        type="number"
                        min="0.01"
                        step="0.01"
                        value={payAmount}
                        onChange={(e) => onPayAmountChange(e.target.value)}
                        placeholder={String(previewTotal)}
                      />
                    </FormField>
                    <FormField label="Method">
                      <select
                        className={inputClass("select")}
                        value={payMethod}
                        onChange={(e) => onPayMethodChange(e.target.value as PaymentMethod)}
                      >
                        {(["wire", "ach", "card", "check", "cash", "other"] as PaymentMethod[]).map((m) => (
                          <option key={m} value={m}>{m.toUpperCase()}</option>
                        ))}
                      </select>
                    </FormField>
                    <FormField label="Reference" className="span-2">
                      <input
                        className={inputClass("input")}
                        value={payReference}
                        onChange={(e) => onPayReferenceChange(e.target.value)}
                        placeholder="Transaction id, check number…"
                        maxLength={120}
                      />
                    </FormField>
                    <FormField label="Payment note" className="span-2">
                      <input
                        className={inputClass("input")}
                        value={payNote}
                        onChange={(e) => onPayNoteChange(e.target.value)}
                        maxLength={2000}
                      />
                    </FormField>
                  </div>
                )}
              </section>
            )}

            {invoiceFormError ? <p className="form-error">{invoiceFormError}</p> : null}

            <div className="invoice-creator-nav">
              <button type="button" className="btn btn-ghost" onClick={goBack} disabled={saving}>
                Back
              </button>
              <button type="submit" className="btn btn-primary" disabled={saving}>
                {saving ? "Creating…" : recordPayment ? "Create invoice & record payment" : "Create invoice"}
              </button>
            </div>
          </form>
        )}
      </section>
    </PermissionGate>
  );
}