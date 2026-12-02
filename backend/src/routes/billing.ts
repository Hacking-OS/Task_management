import { Router } from "express";
import multer from "multer";
import { authMiddleware } from "../middleware/auth.js";
import { handleServiceError, requireAnyWorkspacePerm, requireWorkspaceOwnerOrAdmin, requireWorkspacePerm } from "../middleware/workspaceAuth.js";
import { paramString, workspaceIdParam } from "../utils/params.js";
import * as billingService from "../services/billing.js";
import * as billingPayments from "../services/billingPayments.js";
import * as billingReconciliation from "../services/billingReconciliation.js";
import * as reimbursements from "../services/reimbursements.js";
import * as clientService from "../services/clients.js";
import * as clientPortal from "../services/clientPortal.js";
import { PAYMENT_PROOF_MAX_BYTES } from "../validation/common.js";

const proofUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: PAYMENT_PROOF_MAX_BYTES },
});

const router = Router({ mergeParams: true });
router.use(authMiddleware);

router.get("/clients", requireWorkspacePerm("billing.view"), (req, res) => {
  try {
    const status = req.query.status as "active" | "archived" | "all" | undefined;
    const clients = clientService.listClients(req.userId!, workspaceIdParam(req.params), { status });
    res.json({ clients });
  } catch (error) {
    handleServiceError(res, error, req);
  }
});

router.post("/clients", requireWorkspaceOwnerOrAdmin(), (req, res) => {
  try {
    const client = clientService.createClient(req.userId!, workspaceIdParam(req.params), req.body);
    res.status(201).json({ client });
  } catch (error) {
    handleServiceError(res, error, req);
  }
});

router.patch("/clients/:clientId", requireWorkspaceOwnerOrAdmin(), (req, res) => {
  try {
    const client = clientService.updateClient(
      req.userId!,
      workspaceIdParam(req.params),
      paramString(req.params.clientId),
      req.body
    );
    res.json({ client });
  } catch (error) {
    handleServiceError(res, error, req);
  }
});

router.delete("/clients/:clientId", requireWorkspaceOwnerOrAdmin(), (req, res) => {
  try {
    clientService.deleteClient(req.userId!, workspaceIdParam(req.params), paramString(req.params.clientId));
    res.status(204).send();
  } catch (error) {
    handleServiceError(res, error, req);
  }
});

router.get("/portal", requireWorkspacePerm("workspace.view"), (req, res) => {
  try {
    const portal = clientPortal.getPortalProfile(req.userId!, workspaceIdParam(req.params));
    res.json({ portal });
  } catch (error) {
    handleServiceError(res, error, req);
  }
});

router.get("/client-contacts", requireWorkspaceOwnerOrAdmin(), (req, res) => {
  try {
    const contacts = clientPortal.listClientContacts(req.userId!, workspaceIdParam(req.params));
    res.json({ contacts });
  } catch (error) {
    handleServiceError(res, error, req);
  }
});

router.post("/clients/:clientId/portal-access", requireWorkspaceOwnerOrAdmin(), (req, res) => {
  try {
    const contact = clientPortal.linkClientContact(req.userId!, workspaceIdParam(req.params), {
      client_id: paramString(req.params.clientId),
      email: req.body.email,
    });
    res.status(201).json({ contact });
  } catch (error) {
    handleServiceError(res, error, req);
  }
});

router.delete("/client-contacts/:contactId", requireWorkspaceOwnerOrAdmin(), (req, res) => {
  try {
    clientPortal.unlinkClientContact(
      req.userId!,
      workspaceIdParam(req.params),
      paramString(req.params.contactId)
    );
    res.status(204).send();
  } catch (error) {
    handleServiceError(res, error, req);
  }
});

router.get("/billing/summary", requireWorkspacePerm("billing.view"), (req, res) => {
  try {
    const summary = billingService.getBillingSummary(req.userId!, workspaceIdParam(req.params));
    res.json({ summary });
  } catch (error) {
    handleServiceError(res, error, req);
  }
});

router.get("/billing/unbilled", requireWorkspacePerm("billing.view"), (req, res) => {
  try {
    const entries = billingService.listUnbilledEntries(req.userId!, workspaceIdParam(req.params), {
      from: req.query.from as string | undefined,
      to: req.query.to as string | undefined,
    });
    res.json({ entries });
  } catch (error) {
    handleServiceError(res, error, req);
  }
});

router.get("/billing/invoices", requireWorkspacePerm("billing.view"), (req, res) => {
  try {
    const invoices = billingService.listInvoices(req.userId!, workspaceIdParam(req.params));
    res.json({ invoices });
  } catch (error) {
    handleServiceError(res, error, req);
  }
});

router.post("/billing/invoices", requireAnyWorkspacePerm("billing.create", "billing.manage"), (req, res) => {
  try {
    const invoice = billingService.createInvoice(req.userId!, workspaceIdParam(req.params), req.body);
    res.status(201).json({ invoice });
  } catch (error) {
    handleServiceError(res, error, req);
  }
});

router.get("/billing/invoices/:invoiceId", requireWorkspacePerm("billing.view"), (req, res) => {
  try {
    const invoice = billingService.getInvoice(
      req.userId!,
      workspaceIdParam(req.params),
      paramString(req.params.invoiceId)
    );
    res.json({ invoice });
  } catch (error) {
    handleServiceError(res, error, req);
  }
});

router.patch("/billing/invoices/:invoiceId", requireWorkspacePerm("billing.manage"), (req, res) => {
  try {
    const invoice = billingService.updateInvoiceStatus(
      req.userId!,
      workspaceIdParam(req.params),
      paramString(req.params.invoiceId),
      req.body.status
    );
    res.json({ invoice });
  } catch (error) {
    handleServiceError(res, error, req);
  }
});

router.post(
  "/billing/invoices/:invoiceId/refund",
  requireWorkspacePerm("billing.manage"),
  (req, res) => {
    try {
      const amountRaw = req.body?.amount;
      const amount =
        typeof amountRaw === "string" || typeof amountRaw === "number" ? Number(amountRaw) : undefined;
      const invoice = billingService.recordInvoiceRefund(
        req.userId!,
        workspaceIdParam(req.params),
        paramString(req.params.invoiceId),
        {
          amount: Number.isFinite(amount) ? amount : undefined,
          method: typeof req.body?.method === "string" ? req.body.method : undefined,
          reference: typeof req.body?.reference === "string" ? req.body.reference : undefined,
          note: typeof req.body?.note === "string" ? req.body.note : undefined,
          paid_at: typeof req.body?.paid_at === "string" ? req.body.paid_at : undefined,
        }
      );
      res.json({ invoice });
    } catch (error) {
      handleServiceError(res, error, req);
    }
  }
);

router.post(
  "/billing/invoices/:invoiceId/pay",
  requireAnyWorkspacePerm("billing.manage", "billing.pay"),
  proofUpload.single("proof"),
  (req, res) => {
    try {
      const amountRaw = req.body?.amount;
      const amount =
        typeof amountRaw === "string" || typeof amountRaw === "number" ? Number(amountRaw) : undefined;
      const invoice = billingService.recordInvoicePayment(
        req.userId!,
        workspaceIdParam(req.params),
        paramString(req.params.invoiceId),
        {
          amount: Number.isFinite(amount) ? amount : undefined,
          method: typeof req.body?.method === "string" ? req.body.method : undefined,
          reference: typeof req.body?.reference === "string" ? req.body.reference : undefined,
          note: typeof req.body?.note === "string" ? req.body.note : undefined,
          paid_at: typeof req.body?.paid_at === "string" ? req.body.paid_at : undefined,
          file: req.file
            ? {
                filename: req.file.originalname,
                mimeType: req.file.mimetype,
                content: req.file.buffer,
              }
            : undefined,
        }
      );
      res.json({ invoice });
    } catch (error) {
      handleServiceError(res, error, req);
    }
  }
);

router.get("/billing/payments", requireWorkspacePerm("billing.view"), (req, res) => {
  try {
    const payments = billingPayments.listWorkspacePayments(req.userId!, workspaceIdParam(req.params));
    res.json({ payments });
  } catch (error) {
    handleServiceError(res, error, req);
  }
});

router.get(
  "/billing/payments/:paymentId/proof",
  requireWorkspacePerm("billing.view"),
  (req, res) => {
    try {
      const proof = billingPayments.readPaymentProof(
        req.userId!,
        workspaceIdParam(req.params),
        paramString(req.params.paymentId)
      );
      res.setHeader("Content-Type", proof.mimeType);
      res.setHeader("Content-Disposition", `inline; filename="${proof.filename}"`);
      res.send(proof.buffer);
    } catch (error) {
      handleServiceError(res, error, req);
    }
  }
);

router.get("/billing/reconciliation", requireWorkspacePerm("billing.reconcile"), (req, res) => {
  try {
    const report = billingReconciliation.getBillingReconciliation(req.userId!, workspaceIdParam(req.params));
    res.json({ report });
  } catch (error) {
    handleServiceError(res, error, req);
  }
});

router.get("/billing/reimbursements", requireWorkspacePerm("reimbursement.view"), (req, res) => {
  try {
    const items = reimbursements.listReimbursements(req.userId!, workspaceIdParam(req.params));
    res.json({ reimbursements: items });
  } catch (error) {
    handleServiceError(res, error, req);
  }
});

router.post(
  "/billing/reimbursements",
  requireWorkspacePerm("reimbursement.submit"),
  proofUpload.single("receipt"),
  (req, res) => {
    try {
      const amount = Number(req.body?.amount);
      const item = reimbursements.createReimbursement(req.userId!, workspaceIdParam(req.params), {
        title: req.body?.title,
        category: req.body?.category,
        amount,
        expense_date: req.body?.expense_date,
        notes: req.body?.notes,
        file: req.file
          ? { filename: req.file.originalname, mimeType: req.file.mimetype, content: req.file.buffer }
          : undefined,
      });
      res.status(201).json({ reimbursement: item });
    } catch (error) {
      handleServiceError(res, error, req);
    }
  }
);

router.post(
  "/billing/reimbursements/:reimbursementId/submit",
  requireWorkspacePerm("reimbursement.submit"),
  (req, res) => {
    try {
      const item = reimbursements.submitReimbursement(
        req.userId!,
        workspaceIdParam(req.params),
        paramString(req.params.reimbursementId)
      );
      res.json({ reimbursement: item });
    } catch (error) {
      handleServiceError(res, error, req);
    }
  }
);

router.post(
  "/billing/reimbursements/:reimbursementId/review",
  requireWorkspacePerm("reimbursement.manage"),
  (req, res) => {
    try {
      const decision = req.body?.decision === "rejected" ? "rejected" : "approved";
      const item = reimbursements.reviewReimbursement(
        req.userId!,
        workspaceIdParam(req.params),
        paramString(req.params.reimbursementId),
        { decision, note: req.body?.note }
      );
      res.json({ reimbursement: item });
    } catch (error) {
      handleServiceError(res, error, req);
    }
  }
);

router.post(
  "/billing/reimbursements/:reimbursementId/pay",
  requireWorkspacePerm("reimbursement.manage"),
  (req, res) => {
    try {
      const item = reimbursements.markReimbursementPaid(
        req.userId!,
        workspaceIdParam(req.params),
        paramString(req.params.reimbursementId)
      );
      res.json({ reimbursement: item });
    } catch (error) {
      handleServiceError(res, error, req);
    }
  }
);

router.get(
  "/billing/reimbursements/:reimbursementId/receipt",
  requireWorkspacePerm("reimbursement.view"),
  (req, res) => {
    try {
      const receipt = reimbursements.readReimbursementReceipt(
        req.userId!,
        workspaceIdParam(req.params),
        paramString(req.params.reimbursementId)
      );
      res.setHeader("Content-Type", receipt.mimeType);
      res.setHeader("Content-Disposition", `inline; filename="${receipt.filename}"`);
      res.send(receipt.buffer);
    } catch (error) {
      handleServiceError(res, error, req);
    }
  }
);

router.get("/billing/invoices/:invoiceId/proof", requireWorkspacePerm("billing.view"), (req, res) => {
  try {
    const proof = billingService.readInvoicePaymentProof(
      req.userId!,
      workspaceIdParam(req.params),
      paramString(req.params.invoiceId)
    );
    res.setHeader("Content-Type", proof.mimeType);
    res.setHeader("Content-Disposition", `inline; filename="${proof.filename}"`);
    res.send(proof.buffer);
  } catch (error) {
    handleServiceError(res, error, req);
  }
});

export default router;
