import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import { Link, useSearchParams } from "react-router-dom";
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
import { ActivityTimeline } from "../../shared/ActivityTimeline";
import {
  BillingPaymentsPanel,
  BillingReconciliationPanel,
  BillingReimbursementsPanel,
} from "./BillingFinancePanels";
import { InvoiceCreatorPanel, type DiscountMode } from "./InvoiceCreatorPanel";
import {
  BillingEasyPayBar,
  BillingRefundForm,
  BillingRoleGuide,
} from "./BillingEasyFinance";
import type {
  BillingReconciliationReport,
  InvoicePayment,
  PaymentMethod,
  Reimbursement,
  ReimbursementCategory,
} from "../../models/types";

type BillingTab = "creator" | "invoices" | "payments" | "reconciliation" | "reimbursements" | "clients";
const EMPTY_IDS: string[] = [];

function billingSessionKey(workspaceId: string | undefined, field: string): string | undefined {
  return workspaceId ? `jellyfish.billing.${workspaceId}.${field}` : undefined;
}

function money(value: number): string {
  return value.toLocaleString(undefined, { style: "currency", currency: "USD" });
}

function invoiceBadge(status: InvoiceStatus, amountPaid = 0, amount = 0) {
  if (status === "paid") return <span className="badge badge-success">Paid</span>;
  if (status === "void") return <span className="badge badge-muted">Void</span>;
  if (status === "draft") return <span className="badge badge-muted">Draft</span>;
  if (amountPaid > 0 && amountPaid + 0.009 < amount) {
    return <span className="badge badge-warning">Partial</span>;
  }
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
  const [searchParams, setSearchParams] = useSearchParams();

  const wsId = activeWorkspace?.id;
  const [tab, setTab] = useSessionState<BillingTab>(billingSessionKey(wsId, "tab"), "creator");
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
  const [discountMode, setDiscountMode] = useSessionState<DiscountMode>(billingSessionKey(wsId, "discountMode"), "fixed");
  const [recordPaymentOnCreate, setRecordPaymentOnCreate] = useSessionState(
    billingSessionKey(wsId, "recordPaymentOnCreate"),
    false
  );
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
  const [refundOpen, setRefundOpen] = useState(false);
  const [refundAmount, setRefundAmount] = useState("");
  const [refundMethod, setRefundMethod] = useState<PaymentMethod>("wire");
  const [refundReference, setRefundReference] = useState("");
  const [refundNote, setRefundNote] = useState("");
  const [refundFormError, setRefundFormError] = useState("");
  const canManageInvoices = hasPermission("billing.manage") || isOwner;
  const canPayInvoices = canManageInvoices || hasPermission("billing.pay");
  const canCreateInvoice =
    hasPermission("billing.create") || hasPermission("billing.manage") || isOwner;
  const canManageClients = isOwner || roleSlug === "admin";
  const canReconcile = hasPermission("billing.reconcile") || isOwner;
  const canViewReimbursements = hasPermission("reimbursement.view");
  const canSubmitReimbursement = hasPermission("reimbursement.submit");
  const canManageReimbursements = hasPermission("reimbursement.manage") || isOwner;

  const [payments, setPayments] = useState<InvoicePayment[]>([]);
  const [reconcileReport, setReconcileReport] = useState<BillingReconciliationReport | null>(null);
  const [reconcileLoading, setReconcileLoading] = useState(false);
  const [reimbursements, setReimbursements] = useState<Reimbursement[]>([]);
  const [payAmount, setPayAmount] = useSessionState(billingSessionKey(wsId, "payAmount"), "");
  const [payMethod, setPayMethod] = useSessionState<PaymentMethod>(billingSessionKey(wsId, "payMethod"), "wire");
  const [payReference, setPayReference] = useSessionState(billingSessionKey(wsId, "payReference"), "");
  const [reimbTitle, setReimbTitle] = useState("");
  const [reimbCategory, setReimbCategory] = useState<ReimbursementCategory>("other");
  const [reimbAmount, setReimbAmount] = useState("");
  const [reimbDate, setReimbDate] = useState("");
  const [reimbNotes, setReimbNotes] = useState("");
  const [reimbReceipt, setReimbReceipt] = useState<File | null>(null);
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
  const discountRaw = Number(discount) || 0;
  const previewSubtotal = Math.round(selectedHours * rateNum * 100) / 100;
  const discountNum =
    discountMode === "percent"
      ? Math.round(Math.min(previewSubtotal, previewSubtotal * (discountRaw / 100)) * 100) / 100
      : discountRaw;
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
      if (!isPortal) {
        try {
          const payRes = await api.listBillingPayments(token, wsId);
          setPayments(payRes.payments);
        } catch {
          setPayments([]);
        }
      }
      if (canReconcile) {
        setReconcileLoading(true);
        try {
          const rep = await api.getBillingReconciliation(token, wsId);
          setReconcileReport(rep.report);
        } catch {
          setReconcileReport(null);
        } finally {
          setReconcileLoading(false);
        }
      }
      if (canViewReimbursements) {
        try {
          const reimb = await api.listReimbursements(token, wsId);
          setReimbursements(reimb.reimbursements);
        } catch {
          setReimbursements([]);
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
  }, [token, wsId, canManageClients, canReconcile, canViewReimbursements, isPortal]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if ((tab as string) === "unbilled") setTab("creator");
  }, [tab, setTab]);

  useEffect(() => {
    if (recordPaymentOnCreate && !payAmount.trim()) {
      setPayAmount(String(previewTotal));
    }
  }, [recordPaymentOnCreate, previewTotal, payAmount, setPayAmount]);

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
      discountMode,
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
      let invoice = result.invoice;
      if (recordPaymentOnCreate && canPayInvoices) {
        const amountNum = payAmount.trim() ? Number(payAmount) : previewTotal;
        if (Number.isFinite(amountNum) && amountNum > 0) {
          const paid = await api.recordInvoicePayment(token, wsId, invoice.id, {
            amount: amountNum,
            method: payMethod,
            reference: payReference.trim() || undefined,
            note: payNote.trim(),
            file: payFile,
          });
          invoice = paid.invoice;
        }
      }
      toast.created("Invoice", invoice.number);
      setSelectedIds([]);
      setNotes("");
      setDiscount("0");
      setRecordPaymentOnCreate(false);
      setInvoiceErrors({});
      setInvoiceDetail(invoice);
      setSelectedInvoiceId(invoice.id);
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
        const balance = result.invoice.balance_due ?? Math.max(0, result.invoice.amount - (result.invoice.amount_paid ?? 0));
        setPayAmount(String(balance));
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

  useEffect(() => {
    const fromQuery = searchParams.get("invoice");
    if (!fromQuery || !token || !wsId) return;
    setTab("invoices");
    setSelectedInvoiceId(fromQuery);
    const next = new URLSearchParams(searchParams);
    next.delete("invoice");
    setSearchParams(next, { replace: true });
  }, [searchParams, token, wsId, setSearchParams, setSelectedInvoiceId, setTab]);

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
    setTab("creator");
  };

  const quickPay = async (amount: number) => {
    if (!token || !wsId || !invoiceDetail) return;
    setSaving(true);
    try {
      const result = await api.recordInvoicePayment(token, wsId, invoiceDetail.id, {
        amount,
        method: payMethod,
        reference: payReference.trim() || undefined,
        note: payNote.trim() || `Quick payment ${money(amount)}`,
      });
      setInvoiceDetail(result.invoice);
      toast.updated("Invoice", result.invoice.status === "paid" ? "Invoice fully paid" : "Payment recorded");
      await load();
    } catch (err) {
      toast.fromError(err, "Could not record payment");
    } finally {
      setSaving(false);
    }
  };

  const submitRefund = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!token || !wsId || !invoiceDetail) return;
    const collected = invoiceDetail.amount_paid ?? 0;
    const amountNum = refundAmount.trim() ? Number(refundAmount) : collected;
    if (!Number.isFinite(amountNum) || amountNum < 0.01) {
      setRefundFormError("Enter a valid refund amount.");
      return;
    }
    if (amountNum > collected + 0.009) {
      setRefundFormError("Refund cannot exceed collected amount.");
      return;
    }
    setSaving(true);
    setRefundFormError("");
    try {
      const result = await api.recordInvoiceRefund(token, wsId, invoiceDetail.id, {
        amount: amountNum,
        method: refundMethod,
        reference: refundReference.trim() || undefined,
        note: refundNote.trim() || undefined,
      });
      setInvoiceDetail(result.invoice);
      setRefundOpen(false);
      toast.updated("Invoice", "Refund recorded");
      await load();
    } catch (err) {
      setRefundFormError((err as Error).message);
      toast.fromError(err, "Could not record refund");
    } finally {
      setSaving(false);
    }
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
      const balance = invoiceDetail.balance_due ?? Math.max(0, invoiceDetail.amount - (invoiceDetail.amount_paid ?? 0));
      const amountNum = payAmount.trim() ? Number(payAmount) : balance;
      const result = await api.recordInvoicePayment(token, wsId, invoiceDetail.id, {
        amount: amountNum,
        method: payMethod,
        reference: payReference.trim() || undefined,
        note: payNote.trim(),
        file: payFile,
      });
      setInvoiceDetail(result.invoice);
      setPayOpen(false);
      setPayFile(null);
      toast.updated("Invoice", result.invoice.status === "paid" ? "Invoice fully paid" : "Payment recorded");
      await load();
    } catch (err) {
      toast.fromError(err, "Could not record payment");
      setPayFormError((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const createReimbursement = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!token || !wsId) return;
    setSaving(true);
    try {
      await api.createReimbursement(token, wsId, {
        title: reimbTitle.trim(),
        category: reimbCategory,
        amount: Number(reimbAmount) || 0,
        expense_date: reimbDate,
        notes: reimbNotes.trim() || undefined,
        receipt: reimbReceipt,
      });
      toast.created("Reimbursement", reimbTitle.trim());
      setReimbTitle("");
      setReimbAmount("");
      setReimbNotes("");
      setReimbReceipt(null);
      await load();
    } catch (err) {
      toast.fromError(err, "Could not save reimbursement");
    } finally {
      setSaving(false);
    }
  };

  const submitReimbursementRequest = async (id: string) => {
    if (!token || !wsId) return;
    setSaving(true);
    try {
      await api.submitReimbursement(token, wsId, id);
      toast.success("Submitted", "Reimbursement sent for review");
      await load();
    } catch (err) {
      toast.fromError(err, "Could not submit");
    } finally {
      setSaving(false);
    }
  };

  const approveReimbursement = async (id: string) => {
    if (!token || !wsId) return;
    setSaving(true);
    try {
      await api.reviewReimbursement(token, wsId, id, { decision: "approved" });
      toast.success("Approved", "Reimbursement approved");
      await load();
    } catch (err) {
      toast.fromError(err, "Could not approve");
    } finally {
      setSaving(false);
    }
  };

  const rejectReimbursement = async (id: string) => {
    if (!token || !wsId) return;
    const note = window.prompt("Rejection reason (optional):") ?? "";
    setSaving(true);
    try {
      await api.reviewReimbursement(token, wsId, id, { decision: "rejected", note });
      toast.warning("Rejected", "Reimbursement rejected");
      await load();
    } catch (err) {
      toast.fromError(err, "Could not reject");
    } finally {
      setSaving(false);
    }
  };

  const markReimbursementPaid = async (id: string) => {
    if (!token || !wsId) return;
    setSaving(true);
    try {
      await api.payReimbursement(token, wsId, id);
      toast.success("Paid", "Reimbursement marked paid");
      await load();
    } catch (err) {
      toast.fromError(err, "Could not mark paid");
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
          : "Create invoices from accepted hours, apply discounts, and record payments."}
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
            <span className="muted">Ledger {money(summary.paymentsRecorded ?? summary.paidAmount)}</span>
          </div>
          {!isPortal && summary.reimbursementPending > 0 ? (
            <div className="stat-card">
              <span className="muted">Reimbursements</span>
              <strong>{money(summary.reimbursementPending)}</strong>
              <span className="muted">Pending payout</span>
            </div>
          ) : null}
        </div>
      )}

      <BillingRoleGuide
        isPortal={isPortal}
        canManage={canManageInvoices}
        canCreate={canCreateInvoice}
        canPay={canPayInvoices}
        canReimburse={canSubmitReimbursement || canManageReimbursements}
      />

      {!isPortal && (
        <ResourceTabs
          tabs={[
            { id: "creator", label: "Invoice creator", count: unbilled.length },
            { id: "invoices", label: "Invoicing", count: invoices.length },
            { id: "payments", label: "Payments", count: payments.length },
            ...(canReconcile ? [{ id: "reconciliation" as const, label: "Reconciliation" }] : []),
            ...(canViewReimbursements ? [{ id: "reimbursements" as const, label: "Reimbursements", count: reimbursements.length }] : []),
            { id: "clients", label: "Clients", count: activeClients.length },
          ]}
          active={tab}
          onChange={setTab}
        />
      )}

      {visibleTab === "creator" && (
        canCreateInvoice ? (
          <InvoiceCreatorPanel
            unbilled={unbilled}
            activeClients={activeClients}
            canManageClients={canManageClients}
            selectedIds={selectedIds}
            onToggleEntry={toggleEntry}
            onToggleAll={toggleAll}
            clientId={clientId}
            onSelectClient={onSelectClient}
            hourlyRate={hourlyRate}
            onHourlyRateChange={(value) => {
              setHourlyRate(value);
              setInvoiceErrors((prev) => ({ ...prev, hourlyRate: undefined }));
            }}
            discount={discount}
            onDiscountChange={(value) => {
              setDiscount(value);
              setInvoiceErrors((prev) => ({ ...prev, discount: undefined }));
            }}
            discountMode={discountMode}
            onDiscountModeChange={setDiscountMode}
            dueAt={dueAt}
            onDueAtChange={(value) => {
              setDueAt(value);
              setInvoiceErrors((prev) => ({ ...prev, dueAt: undefined }));
            }}
            notes={notes}
            onNotesChange={(value) => {
              setNotes(value);
              setInvoiceErrors((prev) => ({ ...prev, notes: undefined }));
            }}
            invoiceErrors={invoiceErrors}
            invoiceFormError={invoiceFormError}
            saving={saving}
            canRecordPayment={canPayInvoices}
            recordPayment={recordPaymentOnCreate}
            onRecordPaymentChange={setRecordPaymentOnCreate}
            payAmount={payAmount}
            onPayAmountChange={setPayAmount}
            payMethod={payMethod}
            onPayMethodChange={setPayMethod}
            payReference={payReference}
            onPayReferenceChange={setPayReference}
            payNote={payNote}
            onPayNoteChange={setPayNote}
            onSubmit={createInvoice}
          />
        ) : (
          <section className="card">
            <h3 className="card-title">Accepted hours ready to invoice</h3>
            <p className="resource-section-hint muted">
              You can view unbilled hours here. Ask someone with billing create or manage access to run the invoice
              creator.
            </p>
            <div className="card-table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Date</th>
                    <th>Item</th>
                    <th>Person</th>
                    <th>Hours</th>
                  </tr>
                </thead>
                <tbody>
                  {unbilled.map((entry) => (
                    <tr key={entry.id}>
                      <td>{entry.work_date}</td>
                      <td>{entry.entity_title}</td>
                      <td>{entry.username}</td>
                      <td>{entry.hours.toFixed(2)}</td>
                    </tr>
                  ))}
                  {unbilled.length === 0 && (
                    <tr>
                      <td colSpan={4} className="muted">
                        No accepted unbilled hours.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </section>
        )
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
                      <td>{invoiceBadge(invoice.status, invoice.amount_paid ?? 0, invoice.amount)}</td>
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
                  <div className="resource-meta-item"><dt>Status</dt><dd>{invoiceBadge(invoiceDetail.status, invoiceDetail.amount_paid ?? 0, invoiceDetail.amount)}</dd></div>
                  <div className="resource-meta-item"><dt>Hours</dt><dd>{invoiceDetail.billable_hours.toFixed(2)}</dd></div>
                  <div className="resource-meta-item"><dt>Rate</dt><dd>{money(invoiceDetail.hourly_rate)}/h</dd></div>
                  <div className="resource-meta-item"><dt>Total</dt><dd>{money(invoiceDetail.amount)}</dd></div>
                  <div className="resource-meta-item"><dt>Paid</dt><dd>{money(invoiceDetail.amount_paid ?? 0)}</dd></div>
                  <div className="resource-meta-item"><dt>Balance</dt><dd>{money(invoiceDetail.balance_due ?? 0)}</dd></div>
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
                {invoiceDetail.payments?.length ? (
                  <div className="billing-payment-history">
                    <h4 className="billing-proof-title">Payment history</h4>
                    <ul className="timesheet-drawer-list">
                      {invoiceDetail.payments.map((p) => (
                        <li key={p.id} className="timesheet-drawer-item">
                          <strong>
                            {(p.kind ?? "payment") === "refund" ? "−" : ""}
                            {money(p.amount)}
                          </strong>
                          {(p.kind ?? "payment") === "refund" ? (
                            <span className="badge badge-warning">Refund</span>
                          ) : (
                            <span className="badge badge-success">Payment</span>
                          )}
                          <span className="muted">
                            {" "}
                            · {new Date(p.paid_at).toLocaleDateString()} · {p.method.toUpperCase()}
                            {p.reference ? ` · ${p.reference}` : ""}
                            {p.username ? ` · ${p.username}` : ""}
                          </span>
                          {p.note ? <p className="muted">{p.note}</p> : null}
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : null}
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
                {(invoiceDetail.balance_due ?? 0) > 0.009 && canPayInvoices && !payOpen && invoiceDetail.status !== "void" && (
                  <BillingEasyPayBar
                    balance={invoiceDetail.balance_due ?? 0}
                    isPortal={isPortal}
                    disabled={saving}
                    onPayFull={() => {
                      const balance = invoiceDetail.balance_due ?? 0;
                      void quickPay(balance);
                    }}
                    onPayHalf={() => {
                      const balance = invoiceDetail.balance_due ?? 0;
                      void quickPay(Math.round((balance / 2) * 100) / 100);
                    }}
                    onCustom={() => {
                      setPayOpen(true);
                      setPayFormError("");
                      const balance = invoiceDetail.balance_due ?? Math.max(0, invoiceDetail.amount - (invoiceDetail.amount_paid ?? 0));
                      setPayAmount(String(balance));
                    }}
                  />
                )}
                {canPayInvoices && invoiceDetail.status !== "void" && (
                  <div className="billing-invoice-actions">
                    {(invoiceDetail.balance_due ?? 0) > 0.009 && !payOpen && (
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        disabled={saving}
                        onClick={() => {
                          setPayOpen(true);
                          setPayFormError("");
                          const balance = invoiceDetail.balance_due ?? Math.max(0, invoiceDetail.amount - (invoiceDetail.amount_paid ?? 0));
                          setPayAmount(String(balance));
                        }}
                      >
                        Advanced payment…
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
                    {canManageInvoices && (invoiceDetail.amount_paid ?? 0) > 0.009 && !refundOpen && (
                      <button
                        type="button"
                        className="btn btn-warning btn-sm"
                        disabled={saving}
                        onClick={() => {
                          setRefundOpen(true);
                          setRefundFormError("");
                          setRefundAmount(String(invoiceDetail.amount_paid ?? 0));
                        }}
                      >
                        Issue refund
                      </button>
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
                {canManageInvoices && (
                  <BillingRefundForm
                    open={refundOpen}
                    maxRefund={invoiceDetail.amount_paid ?? 0}
                    saving={saving}
                    amount={refundAmount}
                    method={refundMethod}
                    reference={refundReference}
                    note={refundNote}
                    error={refundFormError}
                    onAmountChange={setRefundAmount}
                    onMethodChange={setRefundMethod}
                    onReferenceChange={setRefundReference}
                    onNoteChange={setRefundNote}
                    onClose={() => setRefundOpen(false)}
                    onSubmit={submitRefund}
                  />
                )}
                {canPayInvoices && payOpen && invoiceDetail.status !== "void" && (
                  <form className="billing-pay-form" onSubmit={submitPayment} noValidate>
                    <h4 className="billing-proof-title">Record payment</h4>
                    <FormField label="Amount (USD)" required>
                      <input
                        className={inputClass("input")}
                        type="number"
                        min="0.01"
                        step="0.01"
                        value={payAmount}
                        onChange={(e) => setPayAmount(e.target.value)}
                      />
                    </FormField>
                    <FormField label="Method">
                      <select className={inputClass("select")} value={payMethod} onChange={(e) => setPayMethod(e.target.value as PaymentMethod)}>
                        {(["wire", "ach", "card", "check", "cash", "other"] as PaymentMethod[]).map((m) => (
                          <option key={m} value={m}>
                            {m.toUpperCase()}
                          </option>
                        ))}
                      </select>
                    </FormField>
                    <FormField label="Reference">
                      <input
                        className={inputClass("input")}
                        value={payReference}
                        onChange={(e) => setPayReference(e.target.value)}
                        placeholder="Transaction id, check number…"
                        maxLength={120}
                      />
                    </FormField>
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
                        {saving ? "Saving…" : "Save payment"}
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

      {tab === "payments" && (
        <BillingPaymentsPanel
          payments={payments}
          canRefund={canManageInvoices}
          onOpenInvoice={(invoiceId) => {
            setTab("invoices");
            void openInvoice(invoiceId);
          }}
        />
      )}

      {tab === "reconciliation" && canReconcile && (
        <BillingReconciliationPanel report={reconcileReport} loading={reconcileLoading} />
      )}

      {tab === "reimbursements" && canViewReimbursements && (
        <BillingReimbursementsPanel
          items={reimbursements}
          canManage={canManageReimbursements}
          canSubmit={canSubmitReimbursement}
          saving={saving}
          form={{
            title: reimbTitle,
            category: reimbCategory,
            amount: reimbAmount,
            expenseDate: reimbDate,
            notes: reimbNotes,
            receipt: reimbReceipt,
          }}
          onFormChange={(patch) => {
            if (patch.title !== undefined) setReimbTitle(patch.title);
            if (patch.category !== undefined) setReimbCategory(patch.category);
            if (patch.amount !== undefined) setReimbAmount(patch.amount);
            if (patch.expenseDate !== undefined) setReimbDate(patch.expenseDate);
            if (patch.notes !== undefined) setReimbNotes(patch.notes);
            if (patch.receipt !== undefined) setReimbReceipt(patch.receipt);
          }}
          onCreate={createReimbursement}
          onSubmit={submitReimbursementRequest}
          onApprove={approveReimbursement}
          onReject={rejectReimbursement}
          onMarkPaid={markReimbursementPaid}
        />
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

      {!isPortal && wsId ? (
        <ActivityTimeline
          workspaceId={wsId}
          entityType="invoice"
          title="Recent billing activity"
        />
      ) : null}
    </div>
  );
}
