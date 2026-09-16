import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { useAuth } from "../../context/AuthContext";
import { usePermissions } from "../../context/PermissionsContext";
import { useToast } from "../../context/ToastContext";
import { useWorkspace } from "../../context/WorkspaceContext";
import { api } from "../../services/api";
import type {
  BillingClient,
  BillingSummary,
  ClientContact,
  InvoiceDetail,
  InvoiceStatus,
  InvoiceSummary,
  UnbilledTimeEntry,
} from "../../models/types";
import { useAppPaths } from "../../hooks/useAppPaths";
import { PageHeader } from "../../shared/PageHeader";
import { PermissionGate } from "../../shared/PermissionGate";
import { ResourceTabs } from "../../shared/ResourceLayout";
import { TablePageSkeleton } from "../../shared/Skeleton";
import { EmptyState, ErrorState } from "../../shared/StateBox";
import { FormField, inputClass } from "../../shared/FormField";
import { EntityTypeBadge } from "../../shared/entityType";
import { useMediaPreview } from "../../context/MediaPreviewContext";
import { getMediaKind } from "../../utils/mediaUtils";
import {
  firstFormError,
  hasFormErrors,
  validateClientForm,
  validateInvoiceForm,
  validatePaymentForm,
  type FormErrors,
} from "../../utils/validation";
import { useSessionState } from "../../hooks/useSessionState";

type BillingTab = "unbilled" | "invoices" | "clients";
const EMPTY_IDS: string[] = [];

function billingSessionKey(workspaceId: string | undefined, field: string): string | undefined {
  return workspaceId ? `jellyfish.billing.${workspaceId}.${field}` : undefined;
}

function money(value: number): string {
  return value.toLocaleString(undefined, { style: "currency", currency: "USD" });
}

function invoiceBadge(status: InvoiceStatus) {
  if (status === "paid") return <span className="badge badge-success">Paid</span>;
  if (status === "void") return <span className="badge badge-muted">Void</span>;
  if (status === "draft") return <span className="badge badge-muted">Draft</span>;
  return <span className="badge badge-info">Sent</span>;
}

export function BillingPage({ variant = "workspace" }: { variant?: "workspace" | "portal" }) {
  const { token } = useAuth();
  const toast = useToast();
  const { activeWorkspace } = useWorkspace();
  const { hasPermission, isOwner, roleSlug } = usePermissions();
  const { openPreview } = useMediaPreview();
  const paths = useAppPaths();
  const isPortal = variant === "portal" || roleSlug === "client";

  const wsId = activeWorkspace?.id;
  const [tab, setTab] = useSessionState<BillingTab>(billingSessionKey(wsId, "tab"), "unbilled");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [summary, setSummary] = useState<BillingSummary | null>(null);
  const [clients, setClients] = useState<BillingClient[]>([]);
  const [unbilled, setUnbilled] = useState<UnbilledTimeEntry[]>([]);
  const [invoices, setInvoices] = useState<InvoiceSummary[]>([]);
  const [selectedIds, setSelectedIds] = useSessionState<string[]>(billingSessionKey(wsId, "selectedIds"), EMPTY_IDS);
  const [clientId, setClientId] = useSessionState(billingSessionKey(wsId, "clientId"), "");
  const [hourlyRate, setHourlyRate] = useSessionState(billingSessionKey(wsId, "hourlyRate"), "125");
  const [discount, setDiscount] = useSessionState(billingSessionKey(wsId, "discount"), "0");
  const [dueAt, setDueAt] = useSessionState(billingSessionKey(wsId, "dueAt"), "");
  const [notes, setNotes] = useSessionState(billingSessionKey(wsId, "notes"), "");
  const [saving, setSaving] = useState(false);
  const [invoiceDetail, setInvoiceDetail] = useState<InvoiceDetail | null>(null);
  const [selectedInvoiceId, setSelectedInvoiceId] = useSessionState(billingSessionKey(wsId, "invoiceId"), "");
  const [clientName, setClientName] = useSessionState(billingSessionKey(wsId, "clientName"), "");
  const [clientEmail, setClientEmail] = useSessionState(billingSessionKey(wsId, "clientEmail"), "");
  const [clientCompany, setClientCompany] = useSessionState(billingSessionKey(wsId, "clientCompany"), "");
  const [clientRate, setClientRate] = useSessionState(billingSessionKey(wsId, "clientRate"), "125");
  const [clientNotes, setClientNotes] = useSessionState(billingSessionKey(wsId, "clientNotes"), "");
  const [invoiceErrors, setInvoiceErrors] = useState<FormErrors<"client" | "entries" | "hourlyRate" | "discount" | "dueAt" | "notes">>({});
  const [invoiceFormError, setInvoiceFormError] = useState("");
  const [clientErrors, setClientErrors] = useState<FormErrors<"name" | "email" | "company" | "hourlyRate" | "notes">>({});
  const [clientFormError, setClientFormError] = useState("");
  const [payOpen, setPayOpen] = useSessionState(billingSessionKey(wsId, "payOpen"), false);
  const [payNote, setPayNote] = useSessionState(billingSessionKey(wsId, "payNote"), "");
  const [payFile, setPayFile] = useState<File | null>(null);
  const [payErrors, setPayErrors] = useState<FormErrors<"note" | "proof">>({});
  const [payFormError, setPayFormError] = useState("");
  const canManageInvoices = hasPermission("billing.manage") || isOwner;
  const canPayInvoices = canManageInvoices || hasPermission("billing.pay");
  const canCreateInvoice = hasPermission("billing.create") || isOwner;
  const canManageClients = isOwner || roleSlug === "admin";
  const [contacts, setContacts] = useState<ClientContact[]>([]);
  const [portalEmail, setPortalEmail] = useState("");
  const [portalClientId, setPortalClientId] = useState("");
  const [portalError, setPortalError] = useState("");

  const selectedEntries = useMemo(
    () => unbilled.filter((entry) => selectedIds.includes(entry.id)),
    [unbilled, selectedIds]
  );
  const selectedHours = useMemo(
    () => selectedEntries.reduce((sum, entry) => sum + entry.hours, 0),
    [selectedEntries]
  );
  const rateNum = Number(hourlyRate) || 0;
  const discountNum = Number(discount) || 0;
  const previewSubtotal = Math.round(selectedHours * rateNum * 100) / 100;
  const previewTotal = Math.round(Math.max(0, previewSubtotal - discountNum) * 100) / 100;

  const load = useCallback(async () => {
    if (!token || !wsId) return;
    setLoading(true);
    setError("");
    try {
      const [s, c, u, i] = await Promise.all([
        api.getBillingSummary(token, wsId),
        api.listBillingClients(token, wsId, "all"),
        api.listUnbilledEntries(token, wsId),
        api.listInvoices(token, wsId),
      ]);
      setSummary(s.summary);
      setClients(c.clients);
      setUnbilled(u.entries);
      setInvoices(i.invoices);
      if (canManageClients) {
        try {
          const linked = await api.listClientContacts(token, wsId);
          setContacts(linked.contacts);
        } catch {
          setContacts([]);
        }
      }
      setSelectedIds((prev) => prev.filter((id) => u.entries.some((entry) => entry.id === id)));
      const firstActive = c.clients.find((client) => client.status === "active");
      setClientId((current) => current || firstActive?.id || "");
      setPortalClientId((current) => current || firstActive?.id || "");
      if (firstActive && firstActive.hourly_rate > 0) {
        setHourlyRate((current) => (current && current !== "125" ? current : String(firstActive.hourly_rate)));
      }
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }, [token, wsId, canManageClients]);

  useEffect(() => {
    void load();
  }, [load]);

  const onSelectClient = (id: string) => {
    setClientId(id);
    setInvoiceErrors((prev) => ({ ...prev, client: undefined }));
    const client = clients.find((c) => c.id === id);
    if (client && client.hourly_rate > 0) setHourlyRate(String(client.hourly_rate));
  };

  const toggleEntry = (id: string) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
    setInvoiceErrors((prev) => ({ ...prev, entries: undefined }));
  };

  const toggleAll = () => {
    setSelectedIds(selectedIds.length === unbilled.length ? [] : unbilled.map((e) => e.id));
    setInvoiceErrors((prev) => ({ ...prev, entries: undefined }));
  };

  const createInvoice = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!token || !wsId) return;
    const errors = validateInvoiceForm({
      clientId,
      selectedCount: selectedIds.length,
      hourlyRate,
      discount,
      dueAt,
      notes,
      subtotal: previewSubtotal,
    });
    setInvoiceErrors(errors);
    if (hasFormErrors(errors)) {
      setInvoiceFormError(firstFormError(errors) ?? "Fix the highlighted fields.");
      return;
    }
    setSaving(true);
    setInvoiceFormError("");
    try {
      const result = await api.createInvoice(token, wsId, {
        client_id: clientId,
        entry_ids: selectedIds,
        hourly_rate: rateNum,
        discount_amount: discountNum,
        due_at: dueAt || null,
        notes: notes.trim() || undefined,
      });
      toast.created("Invoice", result.invoice.number);
      setSelectedIds([]);
      setNotes("");
      setDiscount("0");
      setInvoiceErrors({});
      setInvoiceDetail(result.invoice);
      setSelectedInvoiceId(result.invoice.id);
      setTab("invoices");
      await load();
    } catch (err) {
      toast.fromError(err, "Could not create invoice");
      setInvoiceFormError((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const openInvoice = async (invoiceId: string, options?: { resetPay?: boolean }) => {
    if (!token || !wsId) return;
    setSelectedInvoiceId(invoiceId);
    try {
      const result = await api.getInvoice(token, wsId, invoiceId);
      setInvoiceDetail(result.invoice);
      if (options?.resetPay !== false) {
        setPayOpen(false);
        setPayNote(result.invoice.payment_note || "");
        setPayFile(null);
        setPayErrors({});
        setPayFormError("");
      }
    } catch (err) {
      setInvoiceDetail(null);
      setSelectedInvoiceId("");
      toast.fromError(err, "Could not load invoice");
    }
  };

  useEffect(() => {
    if (!token || !wsId || !selectedInvoiceId) {
      if (!selectedInvoiceId) setInvoiceDetail(null);
      return;
    }
    if (invoiceDetail?.id === selectedInvoiceId) return;
    let cancelled = false;
    api.getInvoice(token, wsId, selectedInvoiceId)
      .then((result) => {
        if (!cancelled) setInvoiceDetail(result.invoice);
      })
      .catch(() => {
        if (!cancelled) {
          setInvoiceDetail(null);
          setSelectedInvoiceId("");
        }
      });
    return () => {
      cancelled = true;
    };
  }, [token, wsId, selectedInvoiceId, invoiceDetail?.id]);

  const changeInvoiceStatus = async (invoiceId: string, status: InvoiceStatus) => {
    if (!token || !wsId) return;
    setSaving(true);
    try {
      const result = await api.updateInvoiceStatus(token, wsId, invoiceId, status);
      setInvoiceDetail(result.invoice);
      toast.updated("Invoice", `Marked ${status}`);
      await load();
    } catch (err) {
      toast.fromError(err, "Could not update invoice");
    } finally {
      setSaving(false);
    }
  };

  const createClient = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!token || !wsId) return;
    const errors = validateClientForm({
      name: clientName,
      email: clientEmail,
      company: clientCompany,
      hourlyRate: clientRate,
      notes: clientNotes,
    });
    setClientErrors(errors);
    if (hasFormErrors(errors)) {
      setClientFormError(firstFormError(errors) ?? "Fix the highlighted fields.");
      return;
    }
    setSaving(true);
    setClientFormError("");
    try {
      const result = await api.createBillingClient(token, wsId, {
        name: clientName.trim(),
        email: clientEmail.trim() || undefined,
        company: clientCompany.trim() || undefined,
        hourly_rate: Number(clientRate) || undefined,
        notes: clientNotes.trim() || undefined,
      });
      toast.created("Client", result.client.name);
      setClientName("");
      setClientEmail("");
      setClientCompany("");
      setClientNotes("");
      setClientErrors({});
      setClientId(result.client.id);
      if (result.client.hourly_rate > 0) setHourlyRate(String(result.client.hourly_rate));
      await load();
    } catch (err) {
      toast.fromError(err, "Could not create client");
      setClientFormError((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const invoiceForClient = (client: BillingClient) => {
    setClientId(client.id);
    if (client.hourly_rate > 0) setHourlyRate(String(client.hourly_rate));
    setInvoiceErrors({});
    setInvoiceFormError("");
    setTab("unbilled");
  };

  const submitPayment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!token || !wsId || !invoiceDetail) return;
    const errors = validatePaymentForm({ note: payNote, file: payFile });
    setPayErrors(errors);
    if (hasFormErrors(errors)) {
      setPayFormError(firstFormError(errors) ?? "Fix the highlighted fields.");
      return;
    }
    setSaving(true);
    setPayFormError("");
    try {
      const result = await api.recordInvoicePayment(token, wsId, invoiceDetail.id, {
        note: payNote.trim(),
        file: payFile,
      });
      setInvoiceDetail(result.invoice);
      setPayOpen(false);
      setPayFile(null);
      toast.updated("Invoice", payFile ? "Marked paid with proof of payment" : "Marked paid");
      await load();
    } catch (err) {
      toast.fromError(err, "Could not record payment");
      setPayFormError((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const previewProof = async () => {
    if (!token || !wsId || !invoiceDetail?.payment_proof) return;
    try {
      const blob = await api.fetchInvoiceProof(token, wsId, invoiceDetail.id);
      const url = URL.createObjectURL(blob);
      openPreview({
        title: invoiceDetail.payment_proof.filename,
        src: url,
        kind: getMediaKind(invoiceDetail.payment_proof.mime_type, invoiceDetail.payment_proof.filename),
        mimeType: invoiceDetail.payment_proof.mime_type,
        downloadFilename: invoiceDetail.payment_proof.filename,
      });
    } catch (err) {
      toast.fromError(err, "Could not open payment proof");
    }
  };

  const downloadProof = async () => {
    if (!token || !wsId || !invoiceDetail?.payment_proof) return;
    try {
      await api.downloadInvoiceProof(token, wsId, invoiceDetail.id, invoiceDetail.payment_proof.filename);
    } catch (err) {
      toast.fromError(err, "Could not download payment proof");
    }
  };

  const archiveClient = async (client: BillingClient) => {
    if (!token || !wsId) return;
    const next = client.status === "active" ? "archived" : "active";
    try {
      await api.updateBillingClient(token, wsId, client.id, { status: next });
      toast.updated("Client", next === "archived" ? "Archived" : "Restored");
      await load();
    } catch (err) {
      toast.fromError(err, "Could not update client");
    }
  };

  const grantPortalAccess = async (e: FormEvent) => {
    e.preventDefault();
    if (!token || !wsId || !portalClientId) {
      setPortalError("Select a client and enter the portal user's email.");
      return;
    }
    setSaving(true);
    setPortalError("");
    try {
      await api.grantClientPortalAccess(token, wsId, portalClientId, portalEmail);
      setPortalEmail("");
      toast.created("Portal access");
      await load();
    } catch (err) {
      setPortalError((err as Error).message);
      toast.fromError(err, "Could not grant portal access");
    } finally {
      setSaving(false);
    }
  };

  const revokePortalAccess = async (contact: ClientContact) => {
    if (!token || !wsId || !confirm(`Remove portal access for ${contact.email ?? contact.username}?`)) return;
    try {
      await api.revokeClientPortalAccess(token, wsId, contact.id);
      toast.deleted("Portal access");
      await load();
    } catch (err) {
      toast.fromError(err, "Could not remove portal access");
    }
  };

  if (!activeWorkspace) return <EmptyState message="Select or create a workspace to continue." />;
  if (loading && !summary) return <TablePageSkeleton cols={6} filters={1} />;
  if (error) return <ErrorState message={error} />;

  const activeClients = clients.filter((c) => c.status === "active");
  const visibleTab = isPortal ? "invoices" : tab;

  return (
    <div className="billing-page">
      <PageHeader
        title={isPortal ? "Bills & payments" : "Billing"}
        subtitle={isPortal
          ? "Review invoices for your account and record payment with proof."
          : "Invoice clients from timesheets accepted for billing."}
        actions={
          <Link to={paths.timesheets} className="btn btn-secondary">
            {isPortal ? "View timesheets" : "Review timesheets"}
          </Link>
        }
      />

      {summary && (
        <div className="billing-stats">
          {!isPortal && (
            <div className="stat-card">
              <span className="muted">Unbilled hours</span>
              <strong>{summary.unbilledHours.toFixed(1)}h</strong>
              <span className="muted">{summary.unbilledCount} accepted entries</span>
            </div>
          )}
          <div className="stat-card">
            <span className="muted">Invoices</span>
            <strong>{summary.invoiceCount}</strong>
            <span className="muted">Open {money(summary.outstandingAmount)}</span>
          </div>
          <div className="stat-card">
            <span className="muted">Collected</span>
            <strong>{money(summary.paidAmount)}</strong>
            <span className="muted">Paid invoices</span>
          </div>
        </div>
      )}

      {!isPortal && (
        <ResourceTabs
          tabs={[
            { id: "unbilled", label: "Unbilled", count: unbilled.length },
            { id: "invoices", label: "Invoices", count: invoices.length },
            { id: "clients", label: "Clients", count: activeClients.length },
          ]}
          active={tab}
          onChange={setTab}
        />
      )}

      {visibleTab === "unbilled" && (
        <div className="billing-split">
          <section className="card">
            <h3 className="card-title">Accepted hours ready to invoice</h3>
            <p className="resource-section-hint">
              Only timesheets accepted from the day panel appear here. Rejected and pending entries stay off invoices.
            </p>
            <div className="card-table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>
                      <input
                        type="checkbox"
                        checked={unbilled.length > 0 && selectedIds.length === unbilled.length}
                        onChange={toggleAll}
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
                          onChange={() => toggleEntry(entry.id)}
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
                        No accepted unbilled hours. Accept time from the{" "}
                        <Link to="/timesheets">timesheet calendar</Link>, then return here.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </section>

          <PermissionGate permission="billing.create">
            <section className="card billing-invoice-form">
              <h3 className="card-title">Create client invoice</h3>
              <form className="form-grid" onSubmit={createInvoice} noValidate>
                <FormField
                  label="Client"
                  required
                  error={invoiceErrors.client}
                  hint={
                    activeClients.length === 0
                      ? canManageClients
                        ? "Add a client on the Clients tab first."
                        : "Ask a workspace owner or admin to add a client first."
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
                <FormField label="Hourly rate" required error={invoiceErrors.hourlyRate}>
                  <input
                    className={inputClass("input", invoiceErrors.hourlyRate)}
                    type="number"
                    min="0.01"
                    step="0.01"
                    value={hourlyRate}
                    onChange={(e) => {
                      setHourlyRate(e.target.value);
                      setInvoiceErrors((prev) => ({ ...prev, hourlyRate: undefined }));
                    }}
                  />
                </FormField>
                <FormField label="Discount" error={invoiceErrors.discount}>
                  <input
                    className={inputClass("input", invoiceErrors.discount)}
                    type="number"
                    min="0"
                    step="0.01"
                    value={discount}
                    onChange={(e) => {
                      setDiscount(e.target.value);
                      setInvoiceErrors((prev) => ({ ...prev, discount: undefined }));
                    }}
                  />
                </FormField>
                <FormField label="Due date" error={invoiceErrors.dueAt}>
                  <input
                    className={inputClass("input", invoiceErrors.dueAt)}
                    type="date"
                    value={dueAt}
                    onChange={(e) => {
                      setDueAt(e.target.value);
                      setInvoiceErrors((prev) => ({ ...prev, dueAt: undefined }));
                    }}
                  />
                </FormField>
                <FormField label="Notes" className="span-2" error={invoiceErrors.notes}>
                  <input
                    className={inputClass("input", invoiceErrors.notes)}
                    value={notes}
                    onChange={(e) => {
                      setNotes(e.target.value);
                      setInvoiceErrors((prev) => ({ ...prev, notes: undefined }));
                    }}
                    placeholder="Shown on the invoice"
                    maxLength={500}
                  />
                </FormField>
                <div className="billing-preview span-2">
                  <div><span className="muted">Hours</span><strong>{selectedHours.toFixed(2)}</strong></div>
                  <div><span className="muted">Subtotal</span><strong>{money(previewSubtotal)}</strong></div>
                  <div><span className="muted">Total</span><strong>{money(previewTotal)}</strong></div>
                </div>
                {invoiceErrors.entries ? <p className="field-error span-2" role="alert">{invoiceErrors.entries}</p> : null}
                {invoiceFormError && !invoiceErrors.entries ? <p className="form-error span-2">{invoiceFormError}</p> : null}
                <div className="span-2">
                  <button type="submit" className="btn btn-primary" disabled={saving}>
                    {saving ? "Creating…" : "Create invoice"}
                  </button>
                </div>
              </form>
            </section>
          </PermissionGate>
        </div>
      )}

      {visibleTab === "invoices" && (
        <div className="billing-split">
          <section className="card">
            <h3 className="card-title">Invoices</h3>
            <div className="card-table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Number</th>
                    <th>Client</th>
                    <th>Hours</th>
                    <th>Amount</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {invoices.map((invoice) => (
                    <tr
                      key={invoice.id}
                      className={invoiceDetail?.id === invoice.id ? "is-selected" : ""}
                      onClick={() => void openInvoice(invoice.id)}
                    >
                      <td><button type="button" className="linkish">{invoice.number}</button></td>
                      <td>{invoice.client_name}</td>
                      <td>{invoice.billable_hours.toFixed(2)}</td>
                      <td>{money(invoice.amount)}</td>
                      <td>{invoiceBadge(invoice.status)}</td>
                    </tr>
                  ))}
                  {invoices.length === 0 && (
                    <tr>
                      <td colSpan={5} className="muted">No invoices yet. Create one from accepted timesheets.</td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </section>

          <section className="card">
            {invoiceDetail ? (
              <>
                <h3 className="card-title">{invoiceDetail.number}</h3>
                <p className="muted">
                  {invoiceDetail.client_name}
                  {invoiceDetail.client.company ? ` · ${invoiceDetail.client.company}` : ""}
                </p>
                <dl className="resource-meta-row">
                  <div className="resource-meta-item"><dt>Status</dt><dd>{invoiceBadge(invoiceDetail.status)}</dd></div>
                  <div className="resource-meta-item"><dt>Hours</dt><dd>{invoiceDetail.billable_hours.toFixed(2)}</dd></div>
                  <div className="resource-meta-item"><dt>Rate</dt><dd>{money(invoiceDetail.hourly_rate)}/h</dd></div>
                  <div className="resource-meta-item"><dt>Total</dt><dd>{money(invoiceDetail.amount)}</dd></div>
                  {invoiceDetail.due_at ? <div className="resource-meta-item"><dt>Due</dt><dd>{invoiceDetail.due_at}</dd></div> : null}
                </dl>
                {invoiceDetail.notes ? <p className="billing-notes">{invoiceDetail.notes}</p> : null}
                {(invoiceDetail.payment_proof || invoiceDetail.payment_note) && (
                  <div className="billing-proof">
                    <h4 className="billing-proof-title">Proof of payment</h4>
                    {invoiceDetail.payment_note ? <p className="billing-notes">{invoiceDetail.payment_note}</p> : null}
                    {invoiceDetail.payment_proof ? (
                      <div className="billing-proof-file">
                        <button type="button" className="linkish" onClick={() => void previewProof()}>
                          {invoiceDetail.payment_proof.filename}
                        </button>
                        <button type="button" className="btn btn-ghost btn-sm" onClick={() => void downloadProof()}>
                          Download
                        </button>
                      </div>
                    ) : null}
                  </div>
                )}
                <ul className="timesheet-drawer-list">
                  {invoiceDetail.lines.map((line) => (
                    <li key={line.time_entry_id} className="timesheet-drawer-item">
                      <div className="timesheet-drawer-item-title-row">
                        <EntityTypeBadge type={line.entity_type} compact />
                        <strong>{line.entity_title}</strong>
                      </div>
                      <p className="muted">
                        {line.work_date} · {line.hours.toFixed(2)}h · {line.username}
                      </p>
                    </li>
                  ))}
                </ul>
                {canPayInvoices && invoiceDetail.status !== "void" && (
                  <div className="billing-invoice-actions">
                    {invoiceDetail.status !== "paid" && !payOpen && (
                      <button type="button" className="btn btn-primary btn-sm" disabled={saving} onClick={() => { setPayOpen(true); setPayFormError(""); }}>
                        {isPortal ? "Pay invoice" : "Mark paid"}
                      </button>
                    )}
                    {invoiceDetail.status === "paid" && !payOpen && (
                      <>
                        <button type="button" className="btn btn-secondary btn-sm" disabled={saving} onClick={() => { setPayOpen(true); setPayNote(invoiceDetail.payment_note || ""); }}>
                          {invoiceDetail.payment_proof ? "Update proof" : "Add proof of payment"}
                        </button>
                        {canManageInvoices && (
                          <button type="button" className="btn btn-secondary btn-sm" disabled={saving} onClick={() => void changeInvoiceStatus(invoiceDetail.id, "sent")}>
                            Reopen
                          </button>
                        )}
                      </>
                    )}
                    {canManageInvoices && (
                      <button
                        type="button"
                        className="btn btn-danger btn-sm"
                        disabled={saving}
                        onClick={() => {
                          if (confirm("Void this invoice and return hours to unbilled?")) {
                            void changeInvoiceStatus(invoiceDetail.id, "void");
                          }
                        }}
                      >
                        Void
                      </button>
                    )}
                  </div>
                )}
                {canPayInvoices && payOpen && invoiceDetail.status !== "void" && (
                  <form className="billing-pay-form" onSubmit={submitPayment} noValidate>
                    <h4 className="billing-proof-title">
                      {invoiceDetail.status === "paid" ? "Update proof of payment" : "Record payment"}
                    </h4>
                    <FormField label="Proof of payment" hint="PDF or image, up to 10 MB." error={payErrors.proof}>
                      <input
                        className={inputClass("input", payErrors.proof)}
                        type="file"
                        accept="application/pdf,image/jpeg,image/png,image/webp,image/gif,.pdf,.jpg,.jpeg,.png,.webp,.gif"
                        onChange={(e) => {
                          setPayFile(e.target.files?.[0] ?? null);
                          setPayErrors((prev) => ({ ...prev, proof: undefined }));
                        }}
                      />
                    </FormField>
                    <FormField label="Payment note" error={payErrors.note}>
                      <input
                        className={inputClass("input", payErrors.note)}
                        value={payNote}
                        onChange={(e) => {
                          setPayNote(e.target.value);
                          setPayErrors((prev) => ({ ...prev, note: undefined }));
                        }}
                        placeholder="Reference, bank transfer id, or receipt note"
                        maxLength={2000}
                      />
                    </FormField>
                    {payFormError ? <p className="form-error">{payFormError}</p> : null}
                    <div className="billing-invoice-actions">
                      <button type="submit" className="btn btn-primary btn-sm" disabled={saving}>
                        {saving ? "Saving…" : invoiceDetail.status === "paid" ? "Save proof" : isPortal ? "Submit payment" : "Mark paid"}
                      </button>
                      <button type="button" className="btn btn-ghost btn-sm" disabled={saving} onClick={() => { setPayOpen(false); setPayFormError(""); }}>
                        Cancel
                      </button>
                    </div>
                  </form>
                )}
              </>
            ) : (
              <p className="muted">Select an invoice to see billed timesheet lines.</p>
            )}
          </section>
        </div>
      )}

      {tab === "clients" && (
        <div className="billing-split">
          <section className="card">
            <h3 className="card-title">Clients</h3>
            <div className="card-table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Name</th>
                    <th>Company</th>
                    <th>Rate</th>
                    <th>Status</th>
                    {(canManageClients || canCreateInvoice) && <th />}
                  </tr>
                </thead>
                <tbody>
                  {clients.map((client) => (
                    <tr key={client.id}>
                      <td>
                        <strong>{client.name}</strong>
                        {client.email ? <p className="muted">{client.email}</p> : null}
                      </td>
                      <td>{client.company || "—"}</td>
                      <td>{client.hourly_rate > 0 ? `${money(client.hourly_rate)}/h` : "—"}</td>
                      <td>
                        {client.status === "active"
                          ? <span className="badge badge-success">Active</span>
                          : <span className="badge badge-muted">Archived</span>}
                      </td>
                      {(canManageClients || canCreateInvoice) && (
                        <td className="billing-client-actions">
                          {canCreateInvoice && client.status === "active" && (
                            <button type="button" className="btn btn-ghost btn-sm" onClick={() => invoiceForClient(client)}>
                              Invoice
                            </button>
                          )}
                          {canManageClients && (
                            <button type="button" className="btn btn-ghost btn-sm" onClick={() => void archiveClient(client)}>
                              {client.status === "active" ? "Archive" : "Restore"}
                            </button>
                          )}
                        </td>
                      )}
                    </tr>
                  ))}
                  {clients.length === 0 && (
                    <tr>
                      <td colSpan={canManageClients || canCreateInvoice ? 5 : 4} className="muted">
                        {canManageClients
                          ? "No clients yet."
                          : "No clients yet. Ask a workspace owner or admin to add one."}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </section>

          {canManageClients ? (
            <section className="card">
              <h3 className="card-title">Client portal access</h3>
              <p className="resource-section-hint">
                Grant a registered user the client role so they can create tasks, pay invoices, and view related timesheets.
              </p>
              <form className="form-grid" onSubmit={grantPortalAccess} noValidate>
                <FormField label="Client" required>
                  <select
                    className="select"
                    value={portalClientId}
                    onChange={(e) => {
                      setPortalClientId(e.target.value);
                      setPortalError("");
                    }}
                  >
                    <option value="">Select client</option>
                    {activeClients.map((client) => (
                      <option key={client.id} value={client.id}>{client.name}</option>
                    ))}
                  </select>
                </FormField>
                <FormField label="User email" required>
                  <input
                    className="input"
                    type="email"
                    value={portalEmail}
                    onChange={(e) => {
                      setPortalEmail(e.target.value);
                      setPortalError("");
                    }}
                    placeholder="client@company.com"
                  />
                </FormField>
                {portalError ? <p className="form-error span-2">{portalError}</p> : null}
                <div className="span-2">
                  <button type="submit" className="btn btn-secondary" disabled={saving}>
                    {saving ? "Saving…" : "Grant portal access"}
                  </button>
                </div>
              </form>
              {contacts.length > 0 && (
                <ul className="timesheet-drawer-list">
                  {contacts.map((contact) => (
                    <li key={contact.id} className="timesheet-drawer-item">
                      <div className="timesheet-drawer-item-title-row">
                        <strong>{contact.username ?? contact.email}</strong>
                        <button type="button" className="btn btn-ghost btn-sm" onClick={() => void revokePortalAccess(contact)}>
                          Remove
                        </button>
                      </div>
                      <p className="muted">{contact.client_name} · {contact.email}</p>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          ) : null}

          {canManageClients ? (
            <section className="card">
              <h3 className="card-title">Add client</h3>
              <form className="form-grid" onSubmit={createClient} noValidate>
                <FormField label="Name" required error={clientErrors.name}>
                  <input
                    className={inputClass("input", clientErrors.name)}
                    value={clientName}
                    onChange={(e) => {
                      setClientName(e.target.value);
                      setClientErrors((prev) => ({ ...prev, name: undefined }));
                    }}
                    maxLength={200}
                  />
                </FormField>
                <FormField label="Email" error={clientErrors.email}>
                  <input
                    className={inputClass("input", clientErrors.email)}
                    type="email"
                    value={clientEmail}
                    onChange={(e) => {
                      setClientEmail(e.target.value);
                      setClientErrors((prev) => ({ ...prev, email: undefined }));
                    }}
                  />
                </FormField>
                <FormField label="Company" error={clientErrors.company}>
                  <input
                    className={inputClass("input", clientErrors.company)}
                    value={clientCompany}
                    onChange={(e) => {
                      setClientCompany(e.target.value);
                      setClientErrors((prev) => ({ ...prev, company: undefined }));
                    }}
                  />
                </FormField>
                <FormField label="Default hourly rate" error={clientErrors.hourlyRate}>
                  <input
                    className={inputClass("input", clientErrors.hourlyRate)}
                    type="number"
                    min="0"
                    step="0.01"
                    value={clientRate}
                    onChange={(e) => {
                      setClientRate(e.target.value);
                      setClientErrors((prev) => ({ ...prev, hourlyRate: undefined }));
                    }}
                  />
                </FormField>
                <FormField label="Notes" className="span-2" error={clientErrors.notes}>
                  <input
                    className={inputClass("input", clientErrors.notes)}
                    value={clientNotes}
                    onChange={(e) => {
                      setClientNotes(e.target.value);
                      setClientErrors((prev) => ({ ...prev, notes: undefined }));
                    }}
                  />
                </FormField>
                {clientFormError ? <p className="form-error span-2">{clientFormError}</p> : null}
                <div className="span-2">
                  <button type="submit" className="btn btn-primary" disabled={saving}>
                    {saving ? "Saving…" : "Add client"}
                  </button>
                </div>
              </form>
            </section>
          ) : (
            <section className="card">
              <h3 className="card-title">Client management</h3>
              <p className="muted">
                Only workspace owners and admins can add, archive, or restore clients.
              </p>
            </section>
          )}
        </div>
      )}
    </div>
  );
}
