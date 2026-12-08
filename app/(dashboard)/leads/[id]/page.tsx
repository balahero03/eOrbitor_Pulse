'use client';

// A line item cannot be worth a negative amount, and paise beyond two
// decimals silently skew every total downstream. parseFloat did neither.
function clampMoney(raw: string): number {
  const n = parseFloat(raw);
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.round(n * 100) / 100;
}

import { toLineQuantity, toLinePrice } from '@/lib/money';
import { useState, useEffect, useRef } from 'react';
import { downloadAuthedFile } from '@/lib/downloadFile';
import { useRouter, useParams } from 'next/navigation';
import Link from 'next/link';
import { SOLUTION_AREAS, OEM_LIST } from '@/lib/eorbitor-constants';
import { useNotificationHighlight } from '@/lib/hooks/useNotificationHighlight';
import { highlightRingClass } from '@/lib/notificationHighlight';
import { useToast } from '@/components/Toast';
import { useConfirm } from '@/components/ConfirmDialog';
import SectionHeader from '@/components/SectionHeader';
import Modal, { ModalHeader, ModalBody, ModalFooter } from '@/components/Modal';
import { buttonClasses } from '@/components/Button';
import NumberField from '@/components/NumberField';
import CustomerAutocomplete, { primaryContact } from '@/components/CustomerAutocomplete';
import { InlineLoader } from '@/components/BrandedLoader';
import {
  StageIcon, StatusIcon, QuotationIcon, UploadIcon, SuccessIcon, WarningIcon, LockIcon,
  CalendarIcon, ClipboardIcon, TrophyIcon2, ErrorIcon, BlockedIcon, IdeaIcon, AttachmentIcon,
  AnnouncementIcon, CheckGlyph, BackIcon, CloseIcon, TargetIcon, ThumbUpIcon,
} from '@/components/icons';

interface PersonRef { id: string; firstName: string; lastName: string }

/** One completed ownership change, newest first on the lead's People panel. */
interface LeadTransferRecord {
  id: string;
  fromUser?: PersonRef | null;
  toUser: PersonRef;
  actedBy: PersonRef;
  reason?: string | null;
  /** Set when the change went through a request rather than being applied directly. */
  viaApprovalId?: string | null;
  createdAt: string;
}

/** A transfer awaiting the recipient's (or an admin's) decision. */
interface PendingTransfer {
  id: string;
  reason?: string | null;
  createdAt: string;
  requestedByUser: PersonRef;
  targetUser?: PersonRef | null;
}

interface LeadCollaboratorRecord {
  id: string;
  createdAt: string;
  user: { id: string; firstName: string; lastName: string; email?: string; role?: string };
  addedBy?: { id: string; firstName: string; lastName: string };
}

interface LeadDetail {
  id: string;
  name: string;
  email: string;
  phone?: string;
  company: string;
  address?: string;
  gstNumber?: string;
  source: string;
  status: string;
  leadScore: number;
  qualificationNotes?: string;
  remarks?: string;
  quoteNo?: string;
  quoteValue?: number;
  rfqDate?: string;
  followUpDate?: string;
  expectedClosureDate?: string;
  closedAt?: string;
  closureReason?: string;
  closureDetails?: any;
  solutionAreas?: string[];
  oemNames?: string[];
  presalesIds?: string[];
  presalesUsers?: Array<{ id: string; firstName: string; lastName: string }>;
  assignedTo: { id: string; firstName: string; lastName: string };
  broughtBy?: { id: string; firstName: string; lastName: string };
  collaborators?: LeadCollaboratorRecord[];
  transfers?: LeadTransferRecord[];
  pendingTransfer?: PendingTransfer | null;
  linkedCustomerId?: string;
  linkedCustomer?: { id: string; companyName: string };
  followUps?: Array<{ id: string; type: string; scheduledDate: string; outcome?: string; notes?: string }>;
  createdAt: string;
}

// S P A N C — the 5 active pipeline stages (ORDER is post-closure, not a kanban column)
const SPANCO = [
  {
    key: 'SUSPECT',
    label: 'Suspect',
    abbr: 'S',
    headerBg: 'bg-slate-600',
    cardBg: 'bg-slate-50 border-slate-300',
    badge: 'bg-slate-100 text-slate-700',
    desc: 'Potential — not yet contacted',
  },
  {
    key: 'PROSPECT',
    label: 'Prospect',
    abbr: 'P',
    headerBg: 'bg-cyan-600',
    cardBg: 'bg-cyan-50 border-cyan-300',
    badge: 'bg-cyan-100 text-cyan-700',
    desc: 'Qualified and interested',
  },
  {
    key: 'PROPOSAL',
    label: 'Proposal',
    abbr: 'P',
    headerBg: 'bg-indigo-600',
    cardBg: 'bg-indigo-50 border-indigo-300',
    badge: 'bg-indigo-100 text-indigo-700',
    desc: 'Demo or presentation given',
  },
  {
    key: 'NEGOTIATION',
    label: 'Negotiation',
    abbr: 'N',
    headerBg: 'bg-orange-500',
    cardBg: 'bg-orange-50 border-orange-300',
    badge: 'bg-orange-100 text-orange-700',
    desc: 'Price & terms discussed',
  },
  {
    key: 'CLOSURE',
    label: 'Closure',
    abbr: 'C',
    headerBg: 'bg-blue-600',
    cardBg: 'bg-blue-50 border-blue-300',
    badge: 'bg-blue-100 text-blue-700',
    desc: 'Ready — click Close Deal to finalise',
  },
];

// Statuses that are closed / off the kanban
const CLOSED_STATUSES: Record<string, { label: string; style: string }> = {
  ORDER: { label: 'Won → Order', style: 'bg-green-100 text-green-800 border-green-300' },
  LOST: { label: 'Lost', style: 'bg-red-100 text-red-700 border-red-200' },
  DROPPED: { label: 'Dropped', style: 'bg-gray-100 text-gray-600 border-gray-200' },
  ON_HOLD: { label: 'On Hold', style: 'bg-amber-100 text-amber-700 border-amber-200' },
};

const FOLLOWUP_TYPES = ['CALL', 'EMAIL', 'MEETING', 'WHATSAPP', 'SITE_VISIT'];

const fmt = (v: number) =>
  new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 0 }).format(v);

// ─── Quotations Section ───────────────────────────────────────────────────────
interface LineItem {
  productId?: string;
  productName: string;
  description: string;
  quantity: number;
  unitPrice: number;
  taxRate: number;
}

interface QuotationRecord {
  id: string;
  quotationNumber: string;
  status: string;
  totalAmount: string;
  subtotal: string;
  taxAmount: string;
  discountAmount: string;
  issueDate: string;
  expiryDate?: string;
  sentAt?: string;
  approvedAt?: string;
  priceValidity?: string;
  taxDetails?: string;
  warranty?: string;
  amcPeriod?: string;
  deliveryEstimate?: string;
  paymentTerms?: string;
  notes?: string;
  rejectionReason?: string;
  items: any[];
  customer: { id: string; companyName: string };
  createdBy: { id: string; firstName: string; lastName: string; role: string };
  createdAt: string;
}

function QuotationsSection({ leadId, lead, canEdit, currentUser }: { leadId: string; lead: LeadDetail; canEdit: boolean; currentUser: any }) {
  const toast = useToast();
  const confirm = useConfirm();
  const isManagerOrAdmin = !!(currentUser && ['SUPER_ADMIN', 'ADMIN', 'BACKEND_TEAM'].includes(currentUser.role));
  const isAdminUser = !!(currentUser && ['SUPER_ADMIN', 'ADMIN'].includes(currentUser.role));
  const [quotations, setQuotations] = useState<QuotationRecord[]>([]);
  const [downloadingId, setDownloadingId] = useState<string | null>(null);

  const handleDownloadDocx = async (e: React.MouseEvent, q: QuotationRecord) => {
    e.stopPropagation();
    e.preventDefault();
    setDownloadingId(q.id);
    try {
      await downloadAuthedFile(`/api/quotations/${q.id}/docx`, `${q.quotationNumber}.docx`);
      toast.success(`Downloaded ${q.quotationNumber}.docx`);
    } catch (err: any) {
      toast.error(err.message || 'Failed to download proposal');
    } finally {
      setDownloadingId(null);
    }
  };

  // Admin can globally disable quotation-creation restrictions — when active,
  // anyone can create a quotation for any lead, not just canEdit owners.
  const [quotaRestrictionsDisabled, setQuotaRestrictionsDisabled] = useState(false);
  const [quotaPolicyLoaded, setQuotaPolicyLoaded] = useState(false);
  const [togglingQuotaPolicy, setTogglingQuotaPolicy] = useState(false);

  const fetchQuotaPolicy = async () => {
    const token = localStorage.getItem('token');
    const res = await fetch('/api/quotation-policy', { headers: { Authorization: `Bearer ${token}` } });
    if (res.ok) { const d = await res.json(); setQuotaRestrictionsDisabled(!!d.restrictionsDisabled); }
    setQuotaPolicyLoaded(true);
  };
  useEffect(() => { fetchQuotaPolicy(); }, []);

  const toggleQuotaPolicy = async () => {
    setTogglingQuotaPolicy(true);
    try {
      const token = localStorage.getItem('token');
      const res = await fetch('/api/quotation-policy', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ restrictionsDisabled: !quotaRestrictionsDisabled }),
      });
      if (res.ok) { const d = await res.json(); setQuotaRestrictionsDisabled(!!d.restrictionsDisabled); }
      else toast.error('Failed to update the setting. Please try again.');
    } catch { toast.error('Failed to update the setting. Please try again.'); }
    finally { setTogglingQuotaPolicy(false); }
  };

  const canCreateQuotation = canEdit || quotaRestrictionsDisabled;

  const [loadingQ, setLoadingQ] = useState(true);
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  // Deep-linked from a quotation notification — the shared hook scrolls to
  // and rings quotation-<id>; we also expand that card so its detail shows.
  const flashId = useNotificationHighlight('quotation');
  useEffect(() => { if (flashId) setExpandedId(flashId); }, [flashId]);

  // Product search
  const [productSearch, setProductSearch] = useState('');
  const [productResults, setProductResults] = useState<any[]>([]);
  const [showProductDrop, setShowProductDrop] = useState(false);

  // Line items + terms
  const [items, setItems] = useState<LineItem[]>([]);
  const [terms, setTerms] = useState({
    priceValidity: '', taxDetails: '', warranty: '',
    amcPeriod: '', deliveryEstimate: '', paymentTerms: '',
    notes: '', discountAmount: '',
  });
  const [submittingQ, setSubmittingQ] = useState(false);
  const [qError, setQError] = useState('');

  // PDF import
  const importInputRef = useRef<HTMLInputElement>(null);
  const [importing, setImporting] = useState(false);
  const [importWarnings, setImportWarnings] = useState<string[]>([]);
  const [importMeta, setImportMeta] = useState<{ refNumber?: string; customerName?: string } | null>(null);

  // Action states
  const [actionId, setActionId] = useState<string | null>(null);
  const [rejectTarget, setRejectTarget] = useState<string | null>(null);
  const [rejectReason, setRejectReason] = useState('');
  const [rejecting, setRejecting] = useState(false);

  const fetchQuotations = async () => {
    try {
      const token = localStorage.getItem('token');
      const res = await fetch(`/api/quotations?leadId=${leadId}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (res.ok) { const d = await res.json(); setQuotations(d.quotations || []); }
    } catch { /* silent */ }
    finally { setLoadingQ(false); }
  };

  useEffect(() => { fetchQuotations(); }, [leadId]);

  const fetchQProducts = async (q: string) => {
    const token = localStorage.getItem('token');
    const url = q.trim() ? `/api/products?search=${encodeURIComponent(q)}&limit=15` : `/api/products?limit=15`;
    const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
    if (res.ok) { const d = await res.json(); setProductResults(d.products || []); }
  };

  useEffect(() => {
    const t = setTimeout(() => fetchQProducts(productSearch), productSearch.trim() ? 250 : 0);
    return () => clearTimeout(t);
  }, [productSearch]);

  const addProduct = (p: any) => {
    setItems(prev => [...prev, {
      productId: p.id, productName: p.name, description: '',
      quantity: 1, unitPrice: parseFloat(p.basePrice), taxRate: 0,
    }]);
    setProductSearch(''); setProductResults([]); setShowProductDrop(false);
  };

  const addBlank = () => setItems(prev => [...prev, { productName: '', description: '', quantity: 1, unitPrice: 0, taxRate: 0 }]);
  const updateItem = (idx: number, field: keyof LineItem, val: any) =>
    setItems(prev => prev.map((it, i) => i === idx ? { ...it, [field]: val } : it));
  const removeItem = (idx: number) => setItems(prev => prev.filter((_, i) => i !== idx));

  const subtotal = items.reduce((s, i) => s + i.quantity * i.unitPrice, 0);
  const discount = parseFloat(terms.discountAmount || '0') || 0;
  const grandTotal = subtotal - discount;

  // Upload a company quotation (PDF or Word .docx), extract its contents on the
  // server, and pre-fill the create form for review. Never saves directly — the
  // person confirms every figure (and any parser warnings) before hitting save.
  const handleImportFile = async (file: File) => {
    setQError('');
    setImportWarnings([]);
    setImportMeta(null);
    setImporting(true);
    try {
      const token = localStorage.getItem('token');
      const fd = new FormData();
      fd.append('file', file);
      const res = await fetch('/api/quotations/extract', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
        body: fd,
      });
      const data = await res.json();
      if (!res.ok) { setQError(data.message || 'Could not read that file.'); return; }

      setItems(
        (data.items || []).map((i: any) => ({
          productName: i.productName || '',
          description: i.description || '',
          quantity: toLineQuantity(i.quantity),
          unitPrice: toLinePrice(i.unitPrice),
          taxRate: 0,
        }))
      );
      setTerms(t => ({
        ...t,
        priceValidity: data.terms?.priceValidity || '',
        taxDetails: data.terms?.taxDetails || '',
        warranty: data.terms?.warranty || '',
        amcPeriod: data.terms?.amcPeriod || '',
        deliveryEstimate: data.terms?.deliveryEstimate || '',
        paymentTerms: data.terms?.paymentTerms || '',
        notes: data.terms?.notes || '',
      }));
      setImportWarnings(data.warnings || []);
      setImportMeta(data.meta || null);
      setShowCreateForm(true);
    } catch {
      setQError('An error occurred while importing the file.');
    } finally {
      setImporting(false);
    }
  };

  const handleCreateQuotation = async () => {
    setQError('');
    if (items.length === 0) { setQError('Add at least one line item.'); return; }
    if (items.some(i => !i.productName.trim())) { setQError('All items must have a name.'); return; }
    setSubmittingQ(true);
    try {
      const token = localStorage.getItem('token');
      const res = await fetch('/api/quotations', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          leadId,
          // customerId omitted on purpose — the API auto-creates/links a customer
          // from the lead when quoting before the deal is won.
          ...(lead.linkedCustomerId && { customerId: lead.linkedCustomerId }),
          items: items.map(i => ({
            productId: i.productId, productName: i.productName,
            description: i.description, quantity: i.quantity,
            unitPrice: i.unitPrice, taxRate: i.taxRate,
          })),
          ...terms,
          discountAmount: discount,
        }),
      });
      if (!res.ok) { const e = await res.json(); throw new Error(e.message || 'Failed'); }
      closeForm();
      fetchQuotations();
    } catch (err: any) { setQError(err.message || 'An error occurred'); }
    finally { setSubmittingQ(false); }
  };

  const closeForm = () => {
    setShowCreateForm(false);
    setEditingId(null);
    setQError('');
    setItems([]);
    setTerms({ priceValidity: '', taxDetails: '', warranty: '', amcPeriod: '', deliveryEstimate: '', paymentTerms: '', notes: '', discountAmount: '' });
    setImportWarnings([]);
    setImportMeta(null);
  };

  // Only a still-draft quote's items/terms can be revised — once sent, the
  // pricing on record is what the customer saw (mirrors the backend rule).
  const startEdit = (q: QuotationRecord) => {
    setEditingId(q.id);
    setQError('');
    setItems((q.items || []).map((i: any) => ({
      productId: i.productId, productName: i.productName || '', description: i.description || '',
      quantity: toLineQuantity(i.quantity), unitPrice: toLinePrice(i.unitPrice), taxRate: i.taxRate || 0,
    })));
    setTerms({
      priceValidity: q.priceValidity || '', taxDetails: q.taxDetails || '', warranty: q.warranty || '',
      amcPeriod: q.amcPeriod || '', deliveryEstimate: q.deliveryEstimate || '', paymentTerms: q.paymentTerms || '',
      notes: q.notes || '', discountAmount: q.discountAmount || '',
    });
    setExpandedId(null);
    setShowCreateForm(true);
  };

  const handleSaveEdit = async () => {
    if (!editingId) return;
    setQError('');
    if (items.length === 0) { setQError('Add at least one line item.'); return; }
    if (items.some(i => !i.productName.trim())) { setQError('All items must have a name.'); return; }
    setSubmittingQ(true);
    try {
      const token = localStorage.getItem('token');
      const res = await fetch(`/api/quotations/${editingId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          items: items.map(i => ({
            productId: i.productId, productName: i.productName,
            description: i.description, quantity: i.quantity,
            unitPrice: i.unitPrice, taxRate: i.taxRate,
          })),
          ...terms,
          discountAmount: discount,
        }),
      });
      if (!res.ok) { const e = await res.json(); throw new Error(e.message || 'Failed'); }
      closeForm();
      fetchQuotations();
    } catch (err: any) { setQError(err.message || 'An error occurred'); }
    finally { setSubmittingQ(false); }
  };

  const handleAction = async (qId: string, action: 'send' | 'approve' | 'delete') => {
    if (action === 'delete' && !(await confirm('This quotation will be permanently deleted.', { title: 'Delete this quotation?', danger: true }))) return;

    setActionId(qId);
    try {
      const token = localStorage.getItem('token');
      if (action === 'delete') {
        await fetch(`/api/quotations/${qId}`, { method: 'DELETE', headers: { Authorization: `Bearer ${token}` } });
      } else {
        await fetch(`/api/quotations/${qId}/${action}`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`
          },
        });
      }
      fetchQuotations();
    } catch { toast.error('Action failed.'); }
    finally { setActionId(null); }
  };

  // Rejection needs a typed reason, so it gets its own in-page modal rather
  // than window.prompt() — native browser dialogs are unreliable inside some
  // embedded/dev preview environments (they can flash and auto-dismiss).
  const openRejectModal = (qId: string) => { setRejectTarget(qId); setRejectReason(''); };

  const submitReject = async () => {
    if (!rejectTarget || !rejectReason.trim()) return;
    setRejecting(true);
    try {
      const token = localStorage.getItem('token');
      await fetch(`/api/quotations/${rejectTarget}/reject`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ rejectionReason: rejectReason.trim() }),
      });
      setRejectTarget(null);
      setRejectReason('');
      fetchQuotations();
    } catch { toast.error('Action failed.'); }
    finally { setRejecting(false); }
  };

  const statusColor: Record<string, string> = {
    DRAFT: 'bg-gray-100 text-gray-700 border-gray-300',
    SENT: 'bg-blue-100 text-blue-800 border-blue-300',
    ACCEPTED: 'bg-green-100 text-green-800 border-green-300',
    REJECTED: 'bg-red-100 text-red-800 border-red-300',
    EXPIRED: 'bg-orange-100 text-orange-800 border-orange-300',
  };

  return (
    <div className="bg-white rounded-xl border p-3.5 sm:p-5 shadow-sm">
      <SectionHeader
        icon={<QuotationIcon className="w-5 h-5 flex-shrink-0" />}
        title="Quotations"
        actions={
          <>
            {isAdminUser && quotaPolicyLoaded && !showCreateForm && (
              <button
                onClick={toggleQuotaPolicy}
                disabled={togglingQuotaPolicy}
                title={quotaRestrictionsDisabled
                  ? 'Currently OFF — any user can create a quotation for any lead. Click to restore normal permissions.'
                  : 'Currently ON — only admins, managers, or a lead\'s assigned owner can create its quotation. Click to allow every user to create quotations for any lead.'}
                className={`inline-flex items-center gap-1.5 whitespace-nowrap text-xs px-2.5 sm:px-3 py-1.5 min-h-[32px] sm:min-h-0 rounded-lg font-medium border transition-colors disabled:opacity-50 ${quotaRestrictionsDisabled
                  ? 'bg-amber-50 border-amber-300 text-amber-800 hover:bg-amber-100'
                  : 'bg-white border-gray-300 text-gray-600 hover:bg-gray-50'
                  }`}
              >
                <span className={`w-1.5 h-1.5 rounded-full flex-shrink-0 ${quotaRestrictionsDisabled ? 'bg-amber-500' : 'bg-green-500'}`} />
                {togglingQuotaPolicy ? 'Updating…' : (
                  <>
                    {/* The full phrase is four words wide and was the single
                        worst offender in this toolbar; a phone gets the part
                        that actually varies, with the rest in the tooltip. */}
                    <span className="hidden sm:inline">Creation Restrictions:</span>
                    <span className="sm:hidden">Restrictions</span>
                    {quotaRestrictionsDisabled ? ' OFF' : ' ON'}
                  </>
                )}
              </button>
            )}
            {canCreateQuotation && !showCreateForm && (
              <>
                <Link href="/products" className={buttonClasses({ variant: 'secondary', size: 'xs' })}>
                  + <span className="hidden xs:inline">Add </span>Product
                </Link>
                <input ref={importInputRef} type="file"
                  accept="application/pdf,.pdf,.docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
                  className="hidden"
                  onChange={e => { const f = e.target.files?.[0]; if (f) handleImportFile(f); e.target.value = ''; }} />
                <button onClick={() => importInputRef.current?.click()} disabled={importing}
                  className="inline-flex items-center justify-center gap-1.5 whitespace-nowrap text-xs px-2.5 sm:px-3 py-1.5 min-h-[32px] sm:min-h-0 border border-blue-300 text-blue-700 rounded-lg font-medium hover:bg-blue-50 disabled:opacity-50">
                  {importing ? 'Reading…' : (
                    <>
                      <UploadIcon className="w-4 h-4 flex-shrink-0" />
                      Import<span className="hidden sm:inline"> PDF / Word</span>
                    </>
                  )}
                </button>
                <button onClick={() => setShowCreateForm(true)} className={buttonClasses({ size: 'xs' })}>
                  + New<span className="hidden xs:inline"> Quotation</span>
                </button>
              </>
            )}
            {showCreateForm && (
              <button onClick={closeForm} className="text-xs text-gray-500 hover:text-gray-700 px-2 py-1.5 min-h-[32px] sm:min-h-0">Cancel</button>
            )}
          </>
        }
      />


      {/* Create Form */}
      {showCreateForm && (
        <div className="border border-blue-100 rounded-xl p-4 mb-5 space-y-4 bg-blue-50/30">
          <p className="text-xs font-semibold text-gray-600 uppercase">
            {editingId ? 'Edit Draft Quotation' : 'New Quotation'}
          </p>
          {qError && <p className="text-xs text-red-600 bg-red-50 border border-red-200 rounded p-2">{qError}</p>}

          {importMeta && (importMeta.customerName || importMeta.refNumber) && (
            <div className="text-xs text-emerald-800 bg-emerald-50 border border-emerald-200 rounded p-2 flex items-start gap-1.5">
              <SuccessIcon className="w-4 h-4 shrink-0 mt-px" />
              <span>Imported{importMeta.customerName ? ` — ${importMeta.customerName}` : ''}{importMeta.refNumber ? ` (Ref: ${importMeta.refNumber})` : ''}.
                <span className="text-emerald-700"> Review every figure below before saving.</span></span>
            </div>
          )}

          {importWarnings.length > 0 && (
            <div className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded p-2 space-y-1">
              <p className="font-semibold flex items-center gap-1.5"><WarningIcon className="w-4 h-4" /> Please double-check these before saving:</p>
              <ul className="list-disc list-inside space-y-0.5">
                {importWarnings.map((w, i) => <li key={i}>{w}</li>)}
              </ul>
            </div>
          )}

          {!editingId && !lead.linkedCustomerId && (
            <p className="text-xs text-blue-700 bg-blue-50 border border-blue-200 rounded p-2">
              ℹ A customer record will be auto-created from this lead’s company when you save the first quotation.
            </p>
          )}

          {/* Product search + line items */}
          <div>
            <div className="flex items-center gap-2 mb-2">
              <span className="text-xs font-semibold text-gray-600 uppercase">Line Items</span>
              <div className="relative flex-1">
                <input type="text" value={productSearch}
                  onChange={e => { setProductSearch(e.target.value); setShowProductDrop(true); }}
                  onFocus={() => { setShowProductDrop(true); fetchQProducts(productSearch); }}
                  onBlur={() => setTimeout(() => setShowProductDrop(false), 150)}
                  placeholder="Search or browse products…"
                  className="w-full border rounded-lg px-3 py-1.5 text-xs focus:outline-none focus:ring-2 focus:ring-blue-200" />
                {showProductDrop && (
                  <div className="absolute z-30 top-full mt-1 left-0 right-0 bg-white border rounded-xl shadow-xl max-h-56 overflow-y-auto">
                    {productResults.length > 0 ? (
                      <>
                        {productResults.map((p: any) => (
                          <button key={p.id} type="button" onMouseDown={() => addProduct(p)}
                            className="w-full text-left px-3 py-2.5 hover:bg-blue-50 border-b border-gray-50 last:border-0">
                            <div className="flex items-start justify-between gap-2">
                              <div>
                                <p className="text-xs font-medium text-gray-900">{p.name}</p>
                                <p className="text-[10px] text-gray-400">{p.sku} · {fmt(parseFloat(p.basePrice))}</p>
                              </div>
                              {p.category && <span className="text-[10px] text-blue-600 bg-blue-50 px-1.5 py-0.5 rounded flex-shrink-0">{p.category}</span>}
                            </div>
                          </button>
                        ))}
                        {productSearch.trim() && (
                          <button type="button" onMouseDown={() => {
                            setItems(prev => [...prev, { productName: productSearch.trim(), description: '', quantity: 1, unitPrice: 0, taxRate: 0 }]);
                            setProductSearch(''); setProductResults([]); setShowProductDrop(false);
                          }} className="w-full text-left px-3 py-2 hover:bg-gray-50 border-t text-xs text-blue-600 font-medium">
                            + Add &quot;{productSearch.trim()}&quot; as custom item
                          </button>
                        )}
                      </>
                    ) : (
                      <div className="px-3 py-3 text-center">
                        <p className="text-xs text-gray-400 mb-2">{productSearch.trim() ? `No products found for "${productSearch}"` : 'No products in catalog yet'}</p>
                        {productSearch.trim() && (
                          <button type="button" onMouseDown={() => {
                            setItems(prev => [...prev, { productName: productSearch.trim(), description: '', quantity: 1, unitPrice: 0, taxRate: 0 }]);
                            setProductSearch(''); setProductResults([]); setShowProductDrop(false);
                          }} className="text-xs px-3 py-1.5 bg-blue-600 text-white rounded-lg hover:bg-blue-700">
                            + Add &quot;{productSearch.trim()}&quot; as custom item
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </div>
              <button type="button" onClick={addBlank}
                className="min-h-[36px] sm:min-h-0 text-xs px-2.5 py-1.5 border border-gray-300 text-gray-600 rounded-lg hover:bg-gray-50 flex-shrink-0 inline-flex items-center justify-center whitespace-nowrap">
                + Blank
              </button>
            </div>

            {items.length === 0 ? (
              <p className="text-xs text-gray-400 text-center py-4 border border-dashed rounded-lg">No items yet — search product or add blank row</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="bg-gray-50 border-b">
                      <th className="text-left px-2 py-1.5 text-gray-500 uppercase font-semibold">Item</th>
                      <th className="text-right px-2 py-1.5 text-gray-500 uppercase font-semibold w-14">Qty</th>
                      <th className="text-right px-2 py-1.5 text-gray-500 uppercase font-semibold w-24">Price ₹</th>
                      <th className="text-right px-2 py-1.5 text-gray-500 uppercase font-semibold w-24">Amount</th>
                      <th className="w-6"></th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-50">
                    {items.map((item, idx) => {
                      const lineAmt = item.quantity * item.unitPrice;
                      return (
                        <tr key={idx}>
                          <td className="px-2 py-1.5">
                            <input type="text" value={item.productName}
                              onChange={e => updateItem(idx, 'productName', e.target.value)}
                              placeholder="Item name" className="w-full border-b border-gray-200 text-xs focus:outline-none focus:border-blue-400 bg-transparent py-0.5" />
                          </td>
                          <td className="px-2 py-1.5">
                            <input type="number"
                              value={item.quantity === 0 ? '' : item.quantity}
                              placeholder="1" min="1"
                              onFocus={e => e.target.select()}
                              onChange={e => {
                                const cleaned = e.target.value.replace(/^0+(?=\d)/, '');
                                updateItem(idx, 'quantity', Math.max(1, parseInt(cleaned) || 1));
                              }}
                              className="w-full text-right border-b border-gray-200 text-xs focus:outline-none focus:border-blue-400 bg-transparent py-0.5" />
                          </td>
                          <td className="px-2 py-1.5">
                            <input type="number"
                              value={item.unitPrice === 0 ? '' : item.unitPrice}
                              placeholder="0" step="0.01" min="0"
                              onFocus={e => e.target.select()}
                              onChange={e => {
                                const cleaned = e.target.value.replace(/^0+(?=\d)/, '');
                                updateItem(idx, 'unitPrice', clampMoney(cleaned));
                              }}
                              className="w-full text-right border-b border-gray-200 text-xs focus:outline-none focus:border-blue-400 bg-transparent py-0.5" />
                          </td>
                          <td className="px-2 py-1.5 text-right font-medium text-gray-800">{fmt(lineAmt)}</td>
                          <td className="px-1 py-1.5">
                            <button type="button" onClick={() => removeItem(idx)}
                              className="text-gray-300 hover:text-red-500 text-base leading-none">×</button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}

            {/* Totals */}
            {items.length > 0 && (
              <div className="flex justify-end mt-3">
                <div className="w-full sm:w-64 space-y-1.5 text-xs">
                  <div className="flex justify-between text-gray-600"><span>Subtotal</span><span className="font-medium">{fmt(subtotal)}</span></div>
                  <div className="flex justify-between items-center text-gray-600">
                    <span>Discount ₹</span>
                    <input type="number"
                      value={terms.discountAmount}
                      onFocus={e => e.target.select()}
                      onChange={e => {
                        const cleaned = e.target.value.replace(/^0+(?=\d)/, '');
                        setTerms(t => ({ ...t, discountAmount: cleaned }));
                      }}
                      placeholder="0" min="0" className="w-20 text-right border rounded px-2 py-0.5 text-xs" />
                  </div>
                  <div className="flex justify-between border-t pt-1.5 text-sm font-bold text-gray-900">
                    <span>Grand Total</span><span className="text-green-700">{fmt(grandTotal)}</span>
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* Terms */}
          <div className="border-t pt-4">
            <p className="text-xs font-semibold text-gray-600 uppercase mb-3">Terms &amp; Conditions</p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {[
                { key: 'priceValidity', label: 'Price Validity', placeholder: 'e.g. 30 days from quotation date' },
                { key: 'taxDetails', label: 'Taxes', placeholder: 'e.g. GST 18% extra as applicable' },
                { key: 'warranty', label: 'Warranty', placeholder: 'e.g. 1 year onsite warranty' },
                { key: 'amcPeriod', label: 'AMC Period', placeholder: 'e.g. 1 year post-warranty' },
                { key: 'deliveryEstimate', label: 'Delivery Estimate', placeholder: 'e.g. 7–10 working days after PO' },
                { key: 'paymentTerms', label: 'Payment Terms', placeholder: 'e.g. 50% advance, 50% on delivery' },
              ].map(({ key, label, placeholder }) => (
                <div key={key}>
                  <label className="block text-xs font-medium text-gray-500 uppercase mb-1">{label}</label>
                  <input type="text" value={(terms as any)[key]}
                    onChange={e => setTerms(t => ({ ...t, [key]: e.target.value }))}
                    placeholder={placeholder}
                    className="w-full border rounded-lg px-2.5 py-1.5 text-xs focus:outline-none focus:ring-2 focus:ring-blue-200" />
                </div>
              ))}
              <div className="col-span-2">
                <label className="block text-xs font-medium text-gray-500 uppercase mb-1">Additional Notes</label>
                <textarea value={terms.notes} onChange={e => setTerms(t => ({ ...t, notes: e.target.value }))}
                  placeholder="Any other terms or conditions…" rows={2}
                  className="w-full border rounded-lg px-2.5 py-1.5 text-xs focus:outline-none focus:ring-2 focus:ring-blue-200" />
              </div>
            </div>
          </div>

          <button onClick={editingId ? handleSaveEdit : handleCreateQuotation} disabled={submittingQ}
            className="w-full py-2.5 bg-blue-600 text-white rounded-lg text-sm font-semibold hover:bg-blue-700 disabled:opacity-50">
            {editingId
              ? (submittingQ ? 'Saving…' : 'Save Changes')
              : (submittingQ ? 'Creating…' : 'Create Quotation')}
          </button>
        </div>
      )}

      {/* Quotations list */}
      {loadingQ ? (
        <InlineLoader size="sm" />
      ) : quotations.length === 0 ? (
        <p className="text-sm text-gray-400 text-center py-4">No quotations yet</p>
      ) : (
        <div className="space-y-3">
          {quotations.map(q => {
            const isCreator = !!(currentUser && q.createdBy.id === currentUser.id);
            // Mirrors the server-side rules: approving is a spending-authority
            // decision the creator can never make for their own quote; deleting
            // a non-draft quote would erase settled deal history.
            const canApprove = isManagerOrAdmin && !isCreator;
            const canSendOrReject = isCreator || isManagerOrAdmin;
            const canDeleteQ = (isCreator || isAdminUser) && q.status === 'DRAFT';
            // A non-admin's "Send" is really a request for a manager/admin's
            // sign-off, not a real dispatch to the customer — label the SENT
            // status accordingly rather than implying it already went out.
            const isPendingApproval = q.status === 'SENT' && !['SUPER_ADMIN', 'ADMIN'].includes(q.createdBy.role);
            return (
              <div key={q.id} id={`quotation-${q.id}`}
                className={`border rounded-xl overflow-hidden ${highlightRingClass(flashId === q.id)}`}>
                {/* Row header */}
                {/* Five inline items do not fit a phone. Squeezed into one row,
                  the quotation number was the only shrinkable item and broke at
                  its hyphens into four lines. On mobile it becomes two rows:
                  identity on top, money and date below. */}
                <div className="flex flex-col sm:flex-row sm:items-center gap-1.5 sm:gap-3 px-3 sm:px-4 py-2.5 sm:py-3 bg-gray-50 cursor-pointer hover:bg-gray-100 transition-colors"
                  onClick={() => setExpandedId(expandedId === q.id ? null : q.id)}>
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="font-mono text-xs font-bold text-gray-700 whitespace-nowrap truncate">{q.quotationNumber}</span>
                    <span className={`text-[10px] px-2 py-0.5 rounded-full border font-medium whitespace-nowrap flex-shrink-0 ${isPendingApproval ? 'bg-amber-100 text-amber-800 border-amber-300' : (statusColor[q.status] || statusColor.DRAFT)}`}>
                      {isPendingApproval ? 'Pending Approval' : q.status}
                    </span>
                    <span className="text-gray-400 text-xs ml-auto sm:hidden flex-shrink-0">{expandedId === q.id ? '▲' : '▼'}</span>
                  </div>
                  <span className="sm:ml-auto text-sm font-bold text-green-700 whitespace-nowrap">{fmt(parseFloat(q.totalAmount))}</span>
                  <span className="text-xs text-gray-400 whitespace-nowrap">{new Date(q.issueDate).toLocaleDateString('en-IN')}</span>
                  <button
                    type="button"
                    onClick={e => handleDownloadDocx(e, q)}
                    disabled={downloadingId === q.id}
                    title="Download Proposal Word (.docx)"
                    className="px-2 py-0.5 text-[11px] font-semibold text-blue-700 bg-white hover:bg-blue-50 border border-blue-200 rounded-md transition-colors inline-flex items-center gap-1 shadow-2xs disabled:opacity-50 flex-shrink-0"
                  >
                    {downloadingId === q.id ? (
                      <span className="w-2.5 h-2.5 border-2 border-blue-700 border-t-transparent rounded-full animate-spin" />
                    ) : (
                      <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" />
                      </svg>
                    )}
                    <span>Word</span>
                  </button>
                  <span className="hidden sm:inline text-gray-400 text-xs flex-shrink-0">{expandedId === q.id ? '▲' : '▼'}</span>
                </div>

                {/* Expanded detail */}
                {expandedId === q.id && (
                  <div className="px-4 pb-4 pt-3 space-y-4 border-t border-gray-100">
                    {/* Items table */}
                    {q.items && q.items.length > 0 && (
                      <div className="overflow-x-auto">
                        <table className="w-full text-xs">
                          <thead>
                            <tr className="bg-gray-50 border-b">
                              <th className="text-left px-2 py-1.5 text-gray-500 uppercase font-semibold">Product</th>
                              <th className="text-right px-2 py-1.5 text-gray-500 uppercase font-semibold w-14">Qty</th>
                              <th className="text-right px-2 py-1.5 text-gray-500 uppercase font-semibold w-28">Unit Price</th>
                              <th className="text-right px-2 py-1.5 text-gray-500 uppercase font-semibold w-28">Total</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-gray-50">
                            {q.items.map((item: any, idx: number) => (
                              <tr key={idx}>
                                <td className="px-2 py-1.5 text-gray-800">{item.productName || item.productId || '—'}</td>
                                <td className="px-2 py-1.5 text-right text-gray-600">{item.quantity}</td>
                                <td className="px-2 py-1.5 text-right text-gray-600">{fmt(item.unitPrice)}</td>
                                <td className="px-2 py-1.5 text-right font-medium text-gray-800">
                                  {fmt(item.quantity * item.unitPrice)}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}

                    {/* Totals summary */}
                    <div className="flex justify-end">
                      <div className="w-56 space-y-1 text-xs">
                        <div className="flex justify-between text-gray-500"><span>Subtotal</span><span>{fmt(parseFloat(q.subtotal))}</span></div>
                        {parseFloat(q.discountAmount) > 0 && (
                          <div className="flex justify-between text-gray-500"><span>Discount</span><span>-{fmt(parseFloat(q.discountAmount))}</span></div>
                        )}
                        <div className="flex justify-between border-t pt-1 text-sm font-bold text-gray-900"><span>Total</span><span className="text-green-700">{fmt(parseFloat(q.totalAmount))}</span></div>
                      </div>
                    </div>

                    {/* Terms */}
                    {[
                      { l: 'Price Validity', v: q.priceValidity },
                      { l: 'Taxes', v: q.taxDetails },
                      { l: 'Warranty', v: q.warranty },
                      { l: 'AMC Period', v: q.amcPeriod },
                      { l: 'Delivery Estimate', v: q.deliveryEstimate },
                      { l: 'Payment Terms', v: q.paymentTerms },
                    ].filter(f => f.v).length > 0 && (
                        <div className="grid grid-cols-2 gap-2 pt-2 border-t">
                          {[
                            { l: 'Price Validity', v: q.priceValidity },
                            { l: 'Taxes', v: q.taxDetails },
                            { l: 'Warranty', v: q.warranty },
                            { l: 'AMC Period', v: q.amcPeriod },
                            { l: 'Delivery Estimate', v: q.deliveryEstimate },
                            { l: 'Payment Terms', v: q.paymentTerms },
                          ].filter(f => f.v).map(f => (
                            <div key={f.l}>
                              <p className="text-[10px] text-gray-400 uppercase font-semibold mb-0.5">{f.l}</p>
                              <p className="text-xs text-gray-700">{f.v}</p>
                            </div>
                          ))}
                        </div>
                      )}

                    {q.notes && (
                      <div className="pt-2 border-t">
                        <p className="text-[10px] text-gray-400 uppercase font-semibold mb-0.5">Notes</p>
                        <p className="text-xs text-gray-700">{q.notes}</p>
                      </div>
                    )}

                    {q.rejectionReason && (
                      <div className="pt-2 border-t">
                        <p className="text-[10px] text-red-500 uppercase font-semibold mb-0.5">Rejection Reason</p>
                        <p className="text-xs text-red-700 font-medium bg-red-50 p-2 rounded-lg border border-red-100">{q.rejectionReason}</p>
                      </div>
                    )}

                    {/* Actions */}
                    <div className="flex gap-2 pt-2 border-t flex-wrap items-center">
                      <button
                        type="button"
                        onClick={e => handleDownloadDocx(e, q)}
                        disabled={downloadingId === q.id}
                        className="text-xs px-3 py-1.5 border border-blue-200 text-blue-700 bg-blue-50/60 hover:bg-blue-100 rounded-lg inline-flex items-center gap-1.5 disabled:opacity-50 font-medium transition-colors"
                      >
                        {downloadingId === q.id ? (
                          <span className="w-3 h-3 border-2 border-blue-700 border-t-transparent rounded-full animate-spin" />
                        ) : (
                          <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" />
                          </svg>
                        )}
                        <span>{downloadingId === q.id ? 'Downloading…' : 'Download Word'}</span>
                      </button>

                      {q.status === 'DRAFT' && canSendOrReject && (
                        <>
                          <button onClick={() => startEdit(q)}
                            disabled={actionId === q.id}
                            className="text-xs px-3 py-1.5 border border-gray-300 text-gray-700 rounded-lg hover:bg-gray-50 disabled:opacity-50">
                            Edit
                          </button>
                          <button onClick={() => handleAction(q.id, 'send')}
                            disabled={actionId === q.id}
                            className="text-xs px-3 py-1.5 bg-blue-600 text-white rounded-lg hover:bg-blue-700 disabled:opacity-50">
                            {actionId === q.id ? '…' : (isAdminUser ? 'Send' : 'Request Approval')}
                          </button>
                        </>
                      )}
                      {q.status === 'SENT' && (
                        <>
                          {canApprove && (
                            <button onClick={() => handleAction(q.id, 'approve')}
                              disabled={actionId === q.id}
                              className="text-xs px-3 py-1.5 bg-green-600 text-white rounded-lg hover:bg-green-700 disabled:opacity-50">
                              {actionId === q.id ? '…' : 'Accept'}
                            </button>
                          )}
                          {canSendOrReject && (
                            <button onClick={() => openRejectModal(q.id)}
                              disabled={actionId === q.id}
                              className="text-xs px-3 py-1.5 bg-orange-600 text-white rounded-lg hover:bg-orange-700 disabled:opacity-50">
                              Reject
                            </button>
                          )}
                          {isCreator && !canApprove && (
                            <span className="text-[10px] text-gray-400 italic">
                              Awaiting a manager/admin to accept — you can&apos;t approve your own quote
                            </span>
                          )}
                        </>
                      )}
                      {canDeleteQ && (
                        <button onClick={() => handleAction(q.id, 'delete')}
                          disabled={actionId === q.id}
                          className="text-xs px-3 py-1.5 border border-red-200 text-red-600 rounded-lg hover:bg-red-50 disabled:opacity-50">
                          {actionId === q.id ? '…' : 'Delete'}
                        </button>
                      )}
                      <span className="ml-auto text-[10px] text-gray-400 self-center">
                        By {q.createdBy.firstName} {q.createdBy.lastName} · {new Date(q.createdAt).toLocaleDateString('en-IN')}
                        {q.sentAt && ` · Sent ${new Date(q.sentAt).toLocaleDateString('en-IN')}`}
                        {q.approvedAt && ` · Accepted ${new Date(q.approvedAt).toLocaleDateString('en-IN')}`}
                      </span>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {rejectTarget && (
        <div className="fixed inset-0 bg-black/50 flex items-end sm:items-center justify-center z-50 p-0 sm:p-4 animate-fade-in">
          <div className="bg-white rounded-t-2xl sm:rounded-2xl p-4 sm:p-6 w-full max-w-sm shadow-xl max-h-[92vh] sm:max-h-[85vh] overflow-y-auto animate-slide-up sm:animate-scale-in">
            <h2 className="text-lg font-bold text-orange-600 mb-1">Reject Quotation</h2>
            <p className="text-sm text-gray-500 mb-4">Let the team know why this quotation is being rejected.</p>
            <textarea
              value={rejectReason}
              onChange={e => setRejectReason(e.target.value)}
              placeholder="Reason for rejection (required)…"
              autoFocus
              className="w-full border rounded-lg px-3 py-2 text-sm h-24 mb-4 focus:outline-none focus:ring-2 focus:ring-orange-200"
            />
            <div className="flex gap-3">
              <button onClick={() => { setRejectTarget(null); setRejectReason(''); }}
                disabled={rejecting}
                className="flex-1 py-2 border border-gray-300 text-gray-700 rounded-lg text-sm font-medium hover:bg-gray-50">
                Cancel
              </button>
              <button onClick={submitReject} disabled={rejecting || !rejectReason.trim()}
                className="flex-1 py-2 bg-orange-600 text-white rounded-lg text-sm font-semibold hover:bg-orange-700 disabled:opacity-50">
                {rejecting ? 'Rejecting…' : 'Reject Quotation'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// ─── Kanban Board ────────────────────────────────────────────────────────────
function SpancoKanban({
  lead,
  canEdit,
  onStageChange,
  changing,
  onClosureClick,
  onRequestReopen,
  onShowConvertModal,
  isAdmin,
}: {
  lead: LeadDetail;
  canEdit: boolean;
  onStageChange: (stage: string) => void;
  changing: boolean;
  onClosureClick: () => void;
  onRequestReopen?: () => void;
  onShowConvertModal?: () => void;
  isAdmin?: boolean;
}) {
  const [dragOver, setDragOver] = useState<string | null>(null);

  const isClosed = lead.status in CLOSED_STATUSES;
  const activeStageKey = (isClosed && lead.closureDetails?.lastActiveStage)
    ? lead.closureDetails.lastActiveStage
    : (isClosed && (lead.status === 'ORDER' || lead.status === 'LOST'))
      ? 'CLOSURE'
      : lead.status;
  const activeIdx = SPANCO.findIndex(s => s.key === activeStageKey);
  // The only forward move the board allows. `undefined` at CLOSURE (the last
  // stage — closing is a separate action) and for statuses that aren't on the
  // board at all, e.g. a lead still sitting at NEW.
  const nextStage = activeIdx >= 0 ? SPANCO[activeIdx + 1] : undefined;
  const activeStage = activeIdx >= 0 ? SPANCO[activeIdx] : undefined;

  const handleDragStart = (e: React.DragEvent) => {
    e.dataTransfer.effectAllowed = 'move';
  };

  const handleDrop = (e: React.DragEvent, stageKey: string) => {
    e.preventDefault();
    setDragOver(null);
    if (isClosed || stageKey === lead.status || !canEdit || changing) return;

    const stageIdx = SPANCO.findIndex(s => s.key === stageKey);
    const isNextStage = stageIdx === activeIdx + 1;
    const isAllowedReversal = (lead.status === 'CLOSURE' && stageKey === 'NEGOTIATION') || (lead.status === 'NEGOTIATION' && stageKey === 'CLOSURE');

    if (!isNextStage && !isAllowedReversal) return;
    onStageChange(stageKey);
  };

  return (
    <div className="bg-white rounded-xl border shadow-sm overflow-hidden">
      {/* Board title bar */}
      <div className="flex items-center justify-between px-4 py-2.5 bg-gray-50 border-b border-gray-100">
        <div className="flex items-center gap-2">
          <span className="text-sm font-bold text-gray-700 tracking-widest">S · P · A · N · C · O</span>
          {isClosed && (
            <span className={`inline-flex items-center gap-1 text-xs px-2.5 py-0.5 rounded-full border font-medium ${CLOSED_STATUSES[lead.status]?.style}`}>
              <StatusIcon status={lead.status} className="w-3.5 h-3.5" /> {CLOSED_STATUSES[lead.status]?.label}
            </span>
          )}
        </div>
        {/* The drag half of this hint is desktop-only — HTML5 drag events
            never fire on touch — so on a phone it advertised an interaction
            that could not work. */}
        <span className="text-xs text-gray-400">
          {changing ? 'Moving…' : (canEdit && !isClosed) ? <span className="hidden md:inline">Click stage or drag card</span> : ''}
        </span>
      </div>

      {/* Kanban columns — desktop only, see the stage rail below */}
      <div className="hidden md:flex divide-x divide-gray-100 overflow-x-auto max-w-full scrollbar-none snap-x snap-mandatory" style={{ minHeight: 200 }}>
        {SPANCO.map((stage, idx) => {
          const isActive = stage.key === activeStageKey;
          const isPast = activeIdx > idx;
          const isNextStage = idx === activeIdx + 1;
          const isAllowedReversal = (activeStageKey === 'CLOSURE' && stage.key === 'NEGOTIATION') || (activeStageKey === 'NEGOTIATION' && stage.key === 'CLOSURE');
          const isClickable = !isClosed && canEdit && !isActive && !changing && (isNextStage || isAllowedReversal);
          const isDropTarget = !isClosed && canEdit && dragOver === stage.key && stage.key !== lead.status && (isNextStage || isAllowedReversal);

          return (
            <div
              key={stage.key}
              onDragOver={e => { e.preventDefault(); !isClosed && canEdit && setDragOver(stage.key); }}
              onDragLeave={() => setDragOver(null)}
              onDrop={e => !isClosed && canEdit && handleDrop(e, stage.key)}
              onClick={() => {
                if (!isClickable) return;
                // For SUSPECT → PROSPECT conversion, show modal instead of direct change
                if (lead.status === 'SUSPECT' && stage.key === 'PROSPECT') {
                  onShowConvertModal?.();
                  return;
                }
                onStageChange(stage.key);
              }}
              className={`
                flex flex-col transition-all duration-300 snap-start
                ${isActive ? 'min-w-[160px] sm:min-w-[120px] flex-[2]' : 'min-w-[110px] flex-1'}
                ${isDropTarget ? 'ring-2 ring-inset ring-blue-400 bg-blue-50' : ''}
                ${isClickable ? 'cursor-pointer hover:bg-gray-50' : ''}
              `}
            >
              {/* Column header */}
              <div className={`${isPast ? 'bg-green-600' : stage.headerBg} px-2 py-1.5 flex items-center justify-between transition-colors`}>
                <span className="inline-flex items-center gap-1 text-white text-xs font-semibold truncate"><StageIcon stage={stage.key} className="w-3.5 h-3.5 shrink-0" /> {stage.label}</span>
                {isPast && <span className="inline-flex items-center gap-1 text-white text-xs font-bold flex-shrink-0"><CheckGlyph className="w-3.5 h-3.5" /> Completed</span>}
                {isActive && <span className="text-white font-black text-xs flex-shrink-0">● Active</span>}
              </div>

              {/* Column body */}
              <div className={`flex-1 flex flex-col items-center p-2 gap-1 ${isPast ? 'bg-green-50' : ''}`}>
                <p className="text-[10px] text-gray-400 text-center leading-tight mt-0.5 inline-flex items-center gap-1 justify-center">{isPast && <CheckGlyph className="w-3 h-3" color="text-green-600" />}{stage.desc}</p>

                {/* Lead card in active column */}
                {isActive && (
                  <div
                    draggable={canEdit && !isClosed}
                    onDragStart={handleDragStart}
                    className={`
                      w-full rounded-lg border-2 p-2.5 shadow-md mt-1 select-none
                      ${stage.cardBg}
                      ${(canEdit && !isClosed) ? 'cursor-grab active:cursor-grabbing' : ''}
                      ${changing ? 'opacity-50 animate-pulse' : ''}
                    `}
                  >
                    <div className="flex items-start gap-1 mb-1.5">
                      <span className={`text-[10px] px-1.5 py-0.5 rounded font-bold flex-shrink-0 ${stage.badge}`}>
                        {stage.abbr}
                      </span>
                      <p className="text-xs font-bold text-gray-900 leading-tight truncate">{lead.name}</p>
                    </div>
                    <p className="text-[10px] text-gray-500 truncate">{lead.company}</p>
                    {lead.quoteValue ? (
                      <p className="text-xs font-bold text-green-700 mt-1">{fmt(lead.quoteValue)}</p>
                    ) : null}
                    {lead.followUpDate && (
                      <p className={`text-[10px] mt-1 inline-flex items-center gap-1 ${new Date(lead.followUpDate) < new Date() ? 'text-red-500 font-semibold' : 'text-gray-400'}`}>
                        <CalendarIcon className="w-3 h-3" color="text-current" /> {new Date(lead.followUpDate).toLocaleDateString('en-IN', { day: '2-digit', month: 'short' })}
                      </p>
                    )}
                    {canEdit && !isClosed && <p className="text-[10px] text-gray-300 mt-1.5">⠿ drag</p>}
                  </div>
                )}

                {/* Drop-zone hint */}
                {!isActive && isDropTarget && (
                  <div className="w-full mt-1 rounded-lg border-2 border-dashed border-blue-400 p-3 text-center text-xs text-blue-500 font-medium">
                    Drop here
                  </div>
                )}
              </div>
            </div>
          );
        })}
      </div>

      {/* ── Mobile stage rail (< 640px) ──────────────────────────────────
          The kanban above is a desktop control. Six columns need ~900px to
          read, so a phone showed three at a time — and since the completed
          ones come first, the stage you are actually on was usually scrolled
          off-screen. Worse, its drag-and-drop is HTML5 DnD, which no touch
          browser fires, leaving "tap the next column" as an undiscoverable
          way to advance.

          So on a phone the pipeline collapses to a rail that fits one screen,
          and the single legal move becomes a full-width button. Same rules as
          the board: one step forward, Suspect→Prospect still routes through
          the convert modal, and Closure↔Negotiation stays reversible. */}
      <div className="md:hidden">
        <div className="flex items-start px-2 pt-3 pb-1">
          {SPANCO.map((stage, idx) => {
            const isActive = stage.key === activeStageKey;
            const isPast = activeIdx > idx;
            return (
              <div key={stage.key} className="flex-1 flex flex-col items-center min-w-0">
                <div className="flex items-center w-full">
                  {/* Connector into this node: filled once the previous node
                      is behind us, so the green run ends at the active node. */}
                  <span className={`h-0.5 flex-1 ${idx === 0 ? 'bg-transparent' : activeIdx >= idx ? 'bg-green-500' : 'bg-gray-200'}`} />
                  <span
                    className={`w-7 h-7 rounded-full flex items-center justify-center text-[11px] font-bold border-2 flex-shrink-0 transition-colors ${isPast
                      ? 'bg-green-500 border-green-500 text-white'
                      : isActive
                        ? `${stage.headerBg} border-transparent text-white ring-2 ring-offset-1 ring-gray-300`
                        : 'bg-white border-gray-300 text-gray-400'
                      }`}
                  >
                    {isPast ? <CheckGlyph className="w-3.5 h-3.5 text-white" /> : stage.abbr}
                  </span>
                  <span className={`h-0.5 flex-1 ${idx === SPANCO.length - 1 ? 'bg-transparent' : activeIdx > idx ? 'bg-green-500' : 'bg-gray-200'}`} />
                </div>
                <span className={`text-[9px] mt-1 text-center leading-tight truncate w-full px-0.5 ${isActive ? 'font-bold text-gray-800' : 'text-gray-400'}`}>
                  {stage.label}
                </span>
              </div>
            );
          })}
        </div>

        <div className="px-3 pb-3 pt-2 space-y-2.5">
          {activeStage && (
            <div className={`rounded-xl border-2 p-3 ${activeStage.cardBg}`}>
              <div className="flex items-center gap-2 mb-1">
                <span className={`text-[10px] px-1.5 py-0.5 rounded font-bold flex-shrink-0 ${activeStage.badge}`}>
                  {activeStage.abbr}
                </span>
                <p className="text-sm font-bold text-gray-900 truncate">{activeStage.label}</p>
                {!isClosed && (
                  <span className="ml-auto text-[10px] font-bold text-gray-500 flex-shrink-0 tracking-wide">● CURRENT</span>
                )}
              </div>
              <p className="text-xs text-gray-600 leading-snug">{activeStage.desc}</p>
              {(lead.quoteValue || lead.followUpDate) && (
                <div className="flex items-center gap-3 mt-2 pt-2 border-t border-black/5">
                  {lead.quoteValue ? (
                    <p className="text-sm font-bold text-green-700">{fmt(lead.quoteValue)}</p>
                  ) : null}
                  {lead.followUpDate && (
                    <p className={`text-[11px] inline-flex items-center gap-1 ${new Date(lead.followUpDate) < new Date() ? 'text-red-500 font-semibold' : 'text-gray-400'}`}>
                      <CalendarIcon className="w-3 h-3" color="text-current" />
                      {new Date(lead.followUpDate).toLocaleDateString('en-IN', { day: '2-digit', month: 'short' })}
                    </p>
                  )}
                </div>
              )}
            </div>
          )}

          {canEdit && !isClosed && nextStage && (
            <button
              onClick={() => {
                if (lead.status === 'SUSPECT' && nextStage.key === 'PROSPECT') {
                  onShowConvertModal?.();
                  return;
                }
                onStageChange(nextStage.key);
              }}
              disabled={changing}
              className={`w-full py-3 rounded-xl text-white text-sm font-bold shadow-sm active:scale-[0.98] transition-transform disabled:opacity-40 inline-flex items-center justify-center gap-2 ${nextStage.headerBg}`}
            >
              {changing ? 'Moving…' : <>Move to {nextStage.label} <span aria-hidden>→</span></>}
            </button>
          )}

          {/* At Closure the forward move is closing the deal, not a stage hop. */}
          {canEdit && !isClosed && activeStageKey === 'CLOSURE' && (
            <>
              <button
                onClick={onClosureClick}
                disabled={changing}
                className="w-full py-3 rounded-xl bg-green-600 text-white text-sm font-bold shadow-sm active:scale-[0.98] transition-transform disabled:opacity-40 inline-flex items-center justify-center gap-2"
              >
                <CheckGlyph className="w-4 h-4 text-white" /> Close Deal
              </button>
              <button
                onClick={() => onStageChange('NEGOTIATION')}
                disabled={changing}
                className="w-full py-2 rounded-lg border border-gray-200 text-gray-600 text-xs font-semibold active:scale-[0.98] transition-transform disabled:opacity-40"
              >
                ← Back to Negotiation
              </button>
            </>
          )}
        </div>
      </div>

      {/* Quick-action footer */}
      {canEdit && !isClosed && (
        <div className="px-3 sm:px-4 py-2.5 bg-gray-50 border-t border-gray-100 flex items-center gap-2 flex-wrap">
          <span className="hidden md:inline text-xs text-gray-500 font-semibold uppercase tracking-wider">Action:</span>
          {/* Convert and Close Deal are the mobile rail's primary button, so
              they would otherwise appear twice on a phone. */}
          {lead.status === 'SUSPECT' && (
            <button onClick={() => onShowConvertModal?.()} disabled={changing}
              className="hidden md:inline-flex items-center gap-1.5 text-xs px-3.5 py-1.5 rounded-lg border bg-cyan-50 text-cyan-700 border-cyan-200 hover:bg-cyan-100 active:scale-95 disabled:opacity-40 font-semibold shadow-sm transition-all">
              <ClipboardIcon className="w-3.5 h-3.5" color="text-cyan-600" /> Convert to Prospect
            </button>
          )}
          {lead.status !== 'ON_HOLD' && lead.status !== 'SUSPECT' && (
            <button onClick={() => onStageChange('ON_HOLD')} disabled={changing}
              className="flex-1 md:flex-none justify-center inline-flex items-center gap-1.5 text-xs px-3.5 py-2 md:py-1.5 rounded-lg border bg-amber-50 text-amber-700 border-amber-200 hover:bg-amber-100 active:scale-95 disabled:opacity-40 font-semibold shadow-sm transition-all">
              <StatusIcon status="ON_HOLD" className="w-3.5 h-3.5" color="text-amber-600" /> On Hold
            </button>
          )}
          {isAdmin && lead.status !== 'DROPPED' && (
            <button onClick={() => onStageChange('DROPPED')} disabled={changing}
              className="flex-1 md:flex-none justify-center inline-flex items-center gap-1.5 text-xs px-3.5 py-2 md:py-1.5 rounded-lg border bg-red-50 text-red-700 border-red-200 hover:bg-red-100 active:scale-95 disabled:opacity-40 font-semibold shadow-sm transition-all">
              <StatusIcon status="DROPPED" className="w-3.5 h-3.5" color="text-red-600" /> Drop Lead
            </button>
          )}
          {lead.status === 'CLOSURE' && (
            <button onClick={onClosureClick} disabled={changing}
              className="hidden md:inline-flex items-center gap-1.5 text-xs px-4 py-1.5 rounded-lg bg-green-600 text-white hover:bg-green-700 active:scale-95 disabled:opacity-40 font-bold shadow-sm transition-all">
              <CheckGlyph className="w-4 h-4 text-white" /> Close Deal
            </button>
          )}
        </div>
      )}

      {isClosed && (
        <div className="px-3 sm:px-4 py-2.5 bg-amber-50 border-t border-amber-100 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <span className="text-xs text-amber-800 font-medium inline-flex items-center gap-1.5">
            <LockIcon className="w-4 h-4 flex-shrink-0" />
            {isAdmin
              ? 'This lead is closed. As admin you can re-open it directly.'
              : 'This lead is closed and cannot be moved. Request admin approval to re-open.'}
          </span>
          <div className="flex gap-2 flex-shrink-0">
            {onRequestReopen && (
              <button onClick={onRequestReopen}
                className="min-h-[36px] sm:min-h-0 text-xs px-3.5 py-1.5 bg-amber-600 text-white rounded-lg font-semibold hover:bg-amber-700 shadow-sm transition-all inline-flex items-center justify-center whitespace-nowrap">
                {isAdmin ? 'Re-open Lead' : 'Request Re-open'}
              </button>
            )}
            {isAdmin && lead.status === 'ON_HOLD' && (
              <button onClick={() => onStageChange('DROPPED')} disabled={changing}
                className="inline-flex items-center gap-1.5 text-xs px-3.5 py-1.5 bg-red-600 text-white rounded-lg font-semibold hover:bg-red-700 disabled:opacity-40 shadow-sm transition-all">
                <StatusIcon status="DROPPED" className="w-3.5 h-3.5" color="text-white" /> Drop Lead
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

// Shared field styling for this page's modals. These had drifted into a dozen
// near-identical class strings with three different focus ring colours, which
// is what made the closure form read as assembled rather than designed.
const F_FIELD =
  'w-full border border-gray-300 rounded-lg px-3 py-2 text-sm text-gray-900 placeholder:text-gray-400 ' +
  'transition-shadow focus:outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20';
const F_LABEL = 'block text-[11px] font-bold text-gray-400 uppercase tracking-wide mb-1.5';

// ─── Closure Outcome Modal ────────────────────────────────────────────────────
interface ClosureFormData {
  outcome: 'WON' | 'LOST' | 'DROPPED';
  // WON fields
  /** Chosen from the lead's quotations; '' means "not from a quotation". */
  quotationId: string;
  quoteRef: string;
  poNumber: string;
  reasonOfWin: string;
  whatWentWell: string;
  // Closure stage details (WON)
  finalDealValue: string;
  finalTerms: string;
  contractDetails: string;
  paymentTermsFinal: string;
  deliveryDateFinal: string;
  contractSignedDate: string;
  specialConditions: string;
  // LOST / DROPPED fields
  reason: string;
  competitor: string;
  whatToImprove: string;
  // Attachments (max 3)
  files: (File | null)[];
}

interface QuoteOption {
  id: string;
  quotationNumber: string;
  status: string;
  totalAmount: string;
}

function ClosureModal({
  lead,
  onClose,
  onSubmit,
  closing,
}: {
  lead: LeadDetail;
  onClose: () => void;
  onSubmit: (form: ClosureFormData) => void;
  closing: boolean;
}) {
  // A won lead becomes an order, and the order is worth whatever the customer
  // actually accepted. Choosing that quotation here is what removes the two
  // hand-typed fields this modal used to demand (quote reference and final
  // value) and what lets the resulting order link back to its source.
  const [quotes, setQuotes] = useState<QuoteOption[]>([]);
  const [quotesLoading, setQuotesLoading] = useState(true);

  useEffect(() => {
    const token = localStorage.getItem('token');
    fetch(`/api/quotations?leadId=${lead.id}&limit=50`, { headers: { Authorization: `Bearer ${token}` } })
      .then(r => (r.ok ? r.json() : { quotations: [] }))
      .then(d => {
        const list: QuoteOption[] = d.quotations || d.data || [];
        setQuotes(list);
        // Pre-select the one the customer accepted; if exactly one quotation
        // exists, that is unambiguously the deal.
        const preferred = list.find(q => q.status === 'ACCEPTED') ?? (list.length === 1 ? list[0] : undefined);
        if (preferred) {
          setForm(f => ({
            ...f,
            quotationId: preferred.id,
            quoteRef: preferred.quotationNumber,
            finalDealValue: String(Number(preferred.totalAmount)),
          }));
        }
      })
      .catch(() => setQuotes([]))
      .finally(() => setQuotesLoading(false));
  }, [lead.id]);

  const pickQuote = (quotationId: string) => {
    const q = quotes.find(x => x.id === quotationId);
    setForm(f => ({
      ...f,
      quotationId,
      // Selecting a quote fills both derived fields; clearing it leaves
      // whatever was already there so a manual entry isn't wiped.
      quoteRef: q ? q.quotationNumber : f.quoteRef,
      finalDealValue: q ? String(Number(q.totalAmount)) : f.finalDealValue,
    }));
  };

  const [form, setForm] = useState<ClosureFormData>({
    outcome: 'WON',
    quotationId: '',
    quoteRef: lead.quoteNo || '',
    poNumber: '',
    reasonOfWin: '',
    whatWentWell: '',
    finalDealValue: lead.quoteValue ? String(lead.quoteValue) : '',
    finalTerms: '',
    contractDetails: '',
    paymentTermsFinal: '',
    deliveryDateFinal: '',
    contractSignedDate: '',
    specialConditions: '',
    reason: '',
    competitor: '',
    whatToImprove: '',
    files: [null, null, null],
  });

  const set = (k: keyof ClosureFormData, v: any) => setForm(f => ({ ...f, [k]: v }));

  const setFile = (idx: number, file: File | null) =>
    setForm(f => { const files = [...f.files]; files[idx] = file; return { ...f, files }; });

  const fileInputRefs = [
    useRef<HTMLInputElement>(null),
    useRef<HTMLInputElement>(null),
    useRef<HTMLInputElement>(null),
  ];

  const outcomeConfig = {
    WON: { label: 'Won', btnColor: 'bg-green-600 hover:bg-green-700', border: 'border-green-400 bg-green-50 text-green-800' },
    LOST: { label: 'Lost', btnColor: 'bg-red-600 hover:bg-red-700', border: 'border-red-400 bg-red-50 text-red-800' },
    DROPPED: { label: 'Dropped', btnColor: 'bg-gray-600 hover:bg-gray-700', border: 'border-gray-400 bg-gray-50 text-gray-700' },
  };

  const cfg = outcomeConfig[form.outcome];

  // The confirm button used to be disabled by a long inline boolean with no
  // indication of *what* was missing, so a half-filled form just looked broken.
  const missing: string[] = form.outcome === 'WON'
    ? [
      !form.quoteRef.trim() && 'final quote',
      !form.poNumber.trim() && 'PO number',
      !form.reasonOfWin.trim() && 'reason of win',
      !form.whatWentWell.trim() && 'what went well',
      !form.finalDealValue && 'final deal value',
      !form.contractSignedDate && 'contract signed date',
    ].filter(Boolean) as string[]
    : [
      !form.reason.trim() && 'reason',
      !form.whatToImprove.trim() && 'what to improve',
      form.outcome === 'LOST' && !form.competitor.trim() && 'competitor',
    ].filter(Boolean) as string[];

  return (
    <Modal open onClose={onClose} size="lg">
      <ModalHeader
        title="Close this Deal"
        subtitle={<><strong>{lead.name}</strong> · {lead.company}{lead.quoteValue ? ` · ${fmt(lead.quoteValue)}` : ''}</>}
        onClose={onClose}
        accent={form.outcome === 'WON' ? 'success' : 'danger'}
        icon={<StatusIcon status={form.outcome} className="w-5 h-5" />}
      />
      <ModalBody className="space-y-5">

        {/* Outcome selector */}
        <div>
          <p className="text-xs font-semibold text-gray-400 uppercase mb-2">Outcome</p>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            {(['WON', 'LOST', 'DROPPED'] as const).map(o => {
              const c = outcomeConfig[o];
              return (
                <button key={o} onClick={() => set('outcome', o)}
                  className={`flex flex-col items-center gap-1 py-3 rounded-xl border-2 font-medium text-sm transition-all
                      ${form.outcome === o ? c.border + ' shadow-sm ring-2 ring-offset-1 ring-gray-200' : 'border-gray-200 text-gray-400 hover:border-gray-300 hover:bg-gray-50'}`}>
                  <StatusIcon status={o} className="w-6 h-6" />
                  <span>{c.label}</span>
                </button>
              );
            })}
          </div>
        </div>

        {/* ── WON FIELDS ── */}
        {form.outcome === 'WON' && (
          <div className="space-y-4">
            <div className="p-3 bg-green-50 border border-green-200 rounded-lg text-xs text-green-800">
              Lead moves to <strong>Orders</strong> at this value · Manager &amp; Admin notified in the app
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className={F_LABEL}>
                  Final Quote <span className="text-red-400">*</span>
                </label>
                {quotesLoading ? (
                  <div className="w-full border rounded-lg px-3 py-2 text-sm text-gray-400">Loading quotations…</div>
                ) : quotes.length > 0 ? (
                  <>
                    <select value={form.quotationId} onChange={e => pickQuote(e.target.value)}
                      className={F_FIELD}>
                      <option value="">— Not from a quotation —</option>
                      {quotes.map(q => (
                        <option key={q.id} value={q.id}>
                          {q.quotationNumber} · {q.status} · {fmt(Number(q.totalAmount))}
                        </option>
                      ))}
                    </select>
                    <p className="text-xs text-gray-400 mt-1">
                      {form.quotationId
                        ? 'The order will be created at this value and linked to this quote.'
                        : 'Pick the quote the customer accepted — its value becomes the order.'}
                    </p>
                  </>
                ) : (
                  // No quotations on this lead at all — fall back to the
                  // original free-text reference rather than blocking the close.
                  <>
                    <input type="text" value={form.quoteRef} onChange={e => set('quoteRef', e.target.value)}
                      placeholder="e.g. QT-2026-00123"
                      className={F_FIELD} />
                    <p className="text-xs text-amber-600 mt-1">No quotations on this lead — enter the reference manually.</p>
                  </>
                )}
              </div>
              <div>
                <label className={F_LABEL}>PO Number <span className="text-red-400">*</span></label>
                <input type="text" value={form.poNumber} onChange={e => set('poNumber', e.target.value)}
                  placeholder="Customer PO #"
                  className={F_FIELD} />
              </div>
            </div>
            <div>
              <label className="flex items-center gap-1.5 text-xs font-semibold text-gray-500 uppercase mb-1">
                <TargetIcon className="w-4 h-4" /> Reason of Win <span className="text-red-400">*</span>
              </label>
              <textarea value={form.reasonOfWin} onChange={e => set('reasonOfWin', e.target.value)}
                rows={3} placeholder="Why did we win? e.g. Best price, quick delivery, strong relationship…"
                className={F_FIELD} />
            </div>
            <div>
              <label className="flex items-center gap-1.5 text-xs font-semibold text-gray-500 uppercase mb-1"><ThumbUpIcon className="w-4 h-4" /> What Went Well <span className="text-red-400">*</span></label>
              <textarea value={form.whatWentWell} onChange={e => set('whatWentWell', e.target.value)}
                rows={2} placeholder="Key actions, strategies, or team efforts that made the difference…"
                className={F_FIELD} />
            </div>

            {/* ── CLOSURE STAGE DETAILS ── */}
            <div className="border-t pt-4">
              <p className="flex items-center gap-1.5 text-xs font-semibold text-gray-500 uppercase mb-3"><LockIcon className="w-4 h-4" /> Closure Stage Details</p>
              <div className="space-y-3">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className={F_LABEL}>Final Deal Value <span className="text-red-400">*</span></label>
                    <NumberField prefix="₹" value={form.finalDealValue} onChange={v => set('finalDealValue', v)}
                      placeholder="Final agreed value" min="0" step="0.01" />
                    {form.quotationId && (
                      <p className="text-xs text-green-700 mt-1 inline-flex items-center gap-1">
                        <CheckGlyph className="w-3.5 h-3.5" />
                        Filled from {form.quoteRef} — override only if the final figure differs.
                      </p>
                    )}
                  </div>
                  <div>
                    <label className={F_LABEL}>Contract Signed Date <span className="text-red-400">*</span></label>
                    <input type="date" value={form.contractSignedDate} onChange={e => set('contractSignedDate', e.target.value)}
                      className={F_FIELD} />
                  </div>
                </div>
                <div>
                  <label className={F_LABEL}>PO / Contract Details</label>
                  <input type="text" value={form.contractDetails} onChange={e => set('contractDetails', e.target.value)}
                    placeholder="PO number, contract reference…"
                    className={F_FIELD} />
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className={F_LABEL}>Payment Terms (Final)</label>
                    <input type="text" value={form.paymentTermsFinal} onChange={e => set('paymentTermsFinal', e.target.value)}
                      placeholder="e.g. 50% advance, 50% on delivery"
                      className={F_FIELD} />
                  </div>
                  <div>
                    <label className={F_LABEL}>Delivery Date (Final)</label>
                    <input type="date" value={form.deliveryDateFinal} onChange={e => set('deliveryDateFinal', e.target.value)}
                      className={F_FIELD} />
                  </div>
                </div>
                <div>
                  <label className={F_LABEL}>Final Terms Agreed</label>
                  <textarea value={form.finalTerms} onChange={e => set('finalTerms', e.target.value)}
                    rows={2} placeholder="Summary of final agreed terms…"
                    className={F_FIELD} />
                </div>
                <div>
                  <label className={F_LABEL}>Special Conditions / Clauses</label>
                  <textarea value={form.specialConditions} onChange={e => set('specialConditions', e.target.value)}
                    rows={2} placeholder="Any special conditions, warranty clauses, SLA terms…"
                    className={F_FIELD} />
                </div>
              </div>
            </div>
          </div>
        )}

        {/* ── LOST / DROPPED FIELDS ── */}
        {(form.outcome === 'LOST' || form.outcome === 'DROPPED') && (
          <div className="space-y-4">
            <div className={`p-3 rounded-lg border text-xs ${form.outcome === 'LOST' ? 'bg-red-50 border-red-200 text-red-800' : 'bg-gray-50 border-gray-200 text-gray-700'}`}>
              Lead archived in Closed Leads · Manager &amp; Admin notified by email with attachments
            </div>
            <div>
              <label className="flex items-center gap-1.5 text-xs font-semibold text-gray-500 uppercase mb-1">
                {form.outcome === 'LOST' ? <><ErrorIcon className="w-4 h-4" /> Reason of Loss</> : <><BlockedIcon className="w-4 h-4" /> Reason for Drop</>} <span className="text-red-400">*</span>
              </label>
              <textarea value={form.reason} onChange={e => set('reason', e.target.value)}
                rows={3} placeholder={
                  form.outcome === 'LOST'
                    ? 'e.g. Competitor offered 15% lower price, customer chose domestic vendor…'
                    : 'e.g. Customer paused procurement for 6 months due to budget freeze…'
                }
                className={F_FIELD} />
            </div>
            {form.outcome === 'LOST' && (
              <div>
                <label className={F_LABEL}>Competitor <span className="text-red-400">*</span></label>
                <input type="text" value={form.competitor} onChange={e => set('competitor', e.target.value)}
                  placeholder="e.g. HP India, local vendor…"
                  className={F_FIELD} />
              </div>
            )}
            <div>
              <label className="flex items-center gap-1.5 text-xs font-semibold text-gray-500 uppercase mb-1"><IdeaIcon className="w-4 h-4" /> What to Improve <span className="text-red-400">*</span></label>
              <textarea value={form.whatToImprove} onChange={e => set('whatToImprove', e.target.value)}
                rows={2} placeholder="What could we do better next time? Pricing, approach, speed…"
                className={F_FIELD} />
            </div>
          </div>
        )}

        {/* ── ATTACHMENTS ── */}
        <div>
          <p className="flex items-center gap-1.5 text-xs font-semibold text-gray-400 uppercase mb-2">
            <AttachmentIcon className="w-4 h-4" /> Attachments
            <span className="ml-1 text-gray-300 font-normal normal-case">Quote / Proposal / PO — up to 3 files</span>
          </p>
          <div className="space-y-2">
            {[0, 1, 2].map(idx => (
              <div key={idx} className="flex items-center gap-2">
                <label className="text-xs text-gray-400 w-5 text-center font-medium">{idx + 1}</label>
                <div
                  className="flex-1 flex items-center gap-2 border border-dashed rounded-lg px-3 py-2 cursor-pointer hover:border-blue-300 hover:bg-blue-50 transition-colors"
                  onClick={() => fileInputRefs[idx].current?.click()}
                >
                  {form.files[idx] ? (
                    <>
                      <span className="text-blue-600 text-xs font-medium truncate flex-1">{form.files[idx]!.name}</span>
                      <span className="text-xs text-gray-400">{(form.files[idx]!.size / 1024).toFixed(0)} KB</span>
                      <button type="button" onClick={e => { e.stopPropagation(); setFile(idx, null); }}
                        className="text-gray-300 hover:text-red-400 text-lg leading-none flex-shrink-0">×</button>
                    </>
                  ) : (
                    <span className="text-xs text-gray-400">Click to attach file (PDF, DOC, XLS, IMG)</span>
                  )}
                </div>
                <input
                  ref={fileInputRefs[idx]}
                  type="file"
                  accept=".pdf,.doc,.docx,.xls,.xlsx,.png,.jpg,.jpeg"
                  className="hidden"
                  onChange={e => setFile(idx, e.target.files?.[0] || null)}
                />
              </div>
            ))}
          </div>
        </div>

      </ModalBody>

      <ModalFooter hint={missing.length > 0 ? `${missing.length} required field${missing.length > 1 ? 's' : ''} left` : 'Ready to close'}>
        <button onClick={onClose} disabled={closing}
          className={buttonClasses({ variant: 'secondary', size: 'lg', className: 'w-full sm:w-auto' })}>
          Cancel
        </button>
        <button
          onClick={() => onSubmit(form)}
          disabled={closing || missing.length > 0}
          // Won is a success action, Lost/Dropped are not — the confirm button
          // takes the colour of the outcome being committed.
          className={buttonClasses({
            variant: form.outcome === 'WON' ? 'success' : 'danger',
            size: 'lg',
            className: 'w-full sm:w-auto',
          })}
        >
          {closing ? 'Closing…' : <><span>Confirm</span><StatusIcon status={form.outcome} className="w-4 h-4" /><span>{cfg.label}</span></>}
        </button>
      </ModalFooter>
    </Modal>
  );
}

// ─── Proposal Stage Modal ─────────────────────────────────────────────────────
interface ProposalFormData {
  proposalDate: string;
  demoDate: string;
  demoLocation: string;
  clientAttendees: string;
  topicsCovered: string;
  clientFeedback: string;
  nextSteps: string;
  materialsProvided: string;
}

function ProposalModal({ lead, onClose, onSubmit, submitting, initialData, editMode }: {
  lead: LeadDetail; onClose: () => void;
  onSubmit: (data: ProposalFormData) => void; submitting: boolean;
  initialData?: Partial<ProposalFormData>; editMode?: boolean;
}) {
  const [form, setForm] = useState<ProposalFormData>({
    proposalDate: initialData?.proposalDate || '', demoDate: initialData?.demoDate || '',
    demoLocation: initialData?.demoLocation || 'On-site', clientAttendees: initialData?.clientAttendees || '',
    topicsCovered: initialData?.topicsCovered || '', clientFeedback: initialData?.clientFeedback || '',
    nextSteps: initialData?.nextSteps || '', materialsProvided: initialData?.materialsProvided || '',
  });
  const set = (k: keyof ProposalFormData, v: string) => setForm(f => ({ ...f, [k]: v }));
  const canSubmit = form.proposalDate && form.demoDate && form.clientAttendees && form.topicsCovered && form.clientFeedback && form.nextSteps && form.materialsProvided;

  return (
    <div className="fixed inset-0 bg-black/60 flex items-end sm:items-center justify-center z-50 p-0 sm:p-4 animate-fade-in">
      <div className="bg-white rounded-t-2xl sm:rounded-2xl shadow-2xl w-full max-w-lg flex flex-col max-h-[90dvh] sm:max-h-[92vh]">
        <div className="px-6 py-4 border-b flex items-center justify-between flex-shrink-0">
          <div>
            <h2 className="text-lg font-bold text-gray-900 flex items-center gap-2"><StageIcon stage="PROPOSAL" className="w-5 h-5 text-indigo-600" /> Proposal Stage Details</h2>
            <p className="text-xs text-gray-500 mt-0.5">{lead.name} · {lead.company}</p>
          </div>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-600 text-2xl leading-none">×</button>
        </div>
        <div className="overflow-y-auto flex-1 px-6 py-5 space-y-4">
          <div className="p-3 bg-indigo-50 border border-indigo-200 rounded-lg text-xs text-indigo-800">
            Fill in the proposal and presentation details before moving to Proposal stage. These fields are required.
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-semibold text-gray-500 uppercase mb-1">Proposal Date <span className="text-red-400">*</span></label>
              <input type="date" value={form.proposalDate} onChange={e => set('proposalDate', e.target.value)}
                className="w-full border rounded-lg px-3 py-2 text-sm" />
            </div>
            <div>
              <label className="block text-xs font-semibold text-gray-500 uppercase mb-1">Demo/Presentation Date <span className="text-red-400">*</span></label>
              <input type="date" value={form.demoDate} onChange={e => set('demoDate', e.target.value)}
                className="w-full border rounded-lg px-3 py-2 text-sm" />
            </div>
          </div>
          <div>
            <label className="block text-xs font-semibold text-gray-500 uppercase mb-1">Location</label>
            <select value={form.demoLocation} onChange={e => set('demoLocation', e.target.value)}
              className="w-full border rounded-lg px-3 py-2 text-sm">
              <option>On-site</option>
              <option>Virtual</option>
              <option>Hybrid</option>
            </select>
          </div>
          <div>
            <label className="block text-xs font-semibold text-gray-500 uppercase mb-1">Client Attendees <span className="text-red-400">*</span></label>
            <input type="text" value={form.clientAttendees} onChange={e => set('clientAttendees', e.target.value)}
              placeholder="e.g. CEO, CTO, IT Head" className="w-full border rounded-lg px-3 py-2 text-sm" />
          </div>
          <div>
            <label className="block text-xs font-semibold text-gray-500 uppercase mb-1">Topics Covered <span className="text-red-400">*</span></label>
            <textarea value={form.topicsCovered} onChange={e => set('topicsCovered', e.target.value)}
              rows={2} placeholder="e.g. Server Virtualisation, Cloud Migration roadmap…"
              className="w-full border rounded-lg px-3 py-2 text-sm" />
          </div>
          <div>
            <label className="block text-xs font-semibold text-gray-500 uppercase mb-1">Client Feedback / Response <span className="text-red-400">*</span></label>
            <textarea value={form.clientFeedback} onChange={e => set('clientFeedback', e.target.value)}
              rows={2} placeholder="Client's response, interest level, concerns…"
              className="w-full border rounded-lg px-3 py-2 text-sm" />
          </div>
          <div>
            <label className="block text-xs font-semibold text-gray-500 uppercase mb-1">Next Steps Discussed <span className="text-red-400">*</span></label>
            <textarea value={form.nextSteps} onChange={e => set('nextSteps', e.target.value)}
              rows={2} placeholder="e.g. Share proposal by Friday, schedule follow-up call…"
              className="w-full border rounded-lg px-3 py-2 text-sm" />
          </div>
          <div>
            <label className="block text-xs font-semibold text-gray-500 uppercase mb-1">Materials Provided <span className="text-red-400">*</span></label>
            <input type="text" value={form.materialsProvided} onChange={e => set('materialsProvided', e.target.value)}
              placeholder="e.g. Brochure, Case studies, Demo video link"
              className="w-full border rounded-lg px-3 py-2 text-sm" />
          </div>
        </div>
        <div className="px-6 py-4 border-t flex gap-3 flex-shrink-0">
          <button onClick={onClose} disabled={submitting}
            className="flex-1 py-2.5 border border-gray-300 text-gray-700 rounded-lg text-sm font-medium hover:bg-gray-50">Cancel</button>
          <button onClick={() => onSubmit(form)} disabled={submitting || !canSubmit}
            className="flex-1 py-2.5 bg-indigo-600 text-white rounded-lg text-sm font-semibold hover:bg-indigo-700 disabled:opacity-50">
            {submitting ? 'Saving…' : editMode ? 'Save Changes' : 'Move to Proposal →'}
          </button>
        </div>
      </div>
    </div>
  );
}

// ─── Negotiation Stage Modal ──────────────────────────────────────────────────
interface NegotiationFormData {
  quoteValue: string;
  discount: string;
  paymentTerms: string;
  deliveryTimeline: string;
  negotiationPoints: string;
  objections: string;
  decisionTimeline: string;
  competingVendors: string;
  // quotation line items + terms
  items: LineItem[];
  priceValidity: string;
  taxDetails: string;
  warranty: string;
  amcPeriod: string;
  deliveryEstimate: string;
  qNotes: string;
}

function NegotiationModal({ lead, onClose, onSubmit, onSkip, submitting, initialData, editMode }: {
  lead: LeadDetail; onClose: () => void;
  onSubmit: (data: NegotiationFormData) => void;
  onSkip?: () => void;
  submitting: boolean;
  initialData?: Partial<NegotiationFormData>; editMode?: boolean;
}) {
  const [meta, setMeta] = useState({
    discount: initialData?.discount || '', paymentTerms: initialData?.paymentTerms || '',
    deliveryTimeline: initialData?.deliveryTimeline || '',
    negotiationPoints: initialData?.negotiationPoints || '', objections: initialData?.objections || '',
    decisionTimeline: initialData?.decisionTimeline || '', competingVendors: initialData?.competingVendors || '',
  });
  const setM = (k: keyof typeof meta, v: string) => setMeta(m => ({ ...m, [k]: v }));

  // Inline quotation builder
  const [items, setItems] = useState<LineItem[]>([]);
  const [productSearch, setProductSearch] = useState('');
  const [productResults, setProductResults] = useState<any[]>([]);
  const [showDrop, setShowDrop] = useState(false);
  const [terms, setTerms] = useState({
    priceValidity: '', taxDetails: '', warranty: '',
    amcPeriod: '', deliveryEstimate: '', qNotes: '',
  });

  // Same document import the Quotations section offers, wired to this modal's
  // state. Worth having here because Negotiation is where a supplier's quote
  // usually lands, and re-keying its line items by hand is the slowest step in
  // the stage.
  const importInputRef = useRef<HTMLInputElement>(null);
  const [importing, setImporting] = useState(false);
  const [importError, setImportError] = useState('');
  const [importWarnings, setImportWarnings] = useState<string[]>([]);
  const [importMeta, setImportMeta] = useState<{ refNumber?: string; customerName?: string } | null>(null);

  const handleImportFile = async (file: File) => {
    setImportError('');
    setImportWarnings([]);
    setImportMeta(null);
    setImporting(true);
    try {
      const token = localStorage.getItem('token');
      const fd = new FormData();
      fd.append('file', file);
      const res = await fetch('/api/quotations/extract', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
        body: fd,
      });
      const data = await res.json();
      if (!res.ok) { setImportError(data.message || 'Could not read that file.'); return; }

      setItems(
        (data.items || []).map((i: any) => ({
          productName: i.productName || '',
          description: i.description || '',
          quantity: toLineQuantity(i.quantity),
          unitPrice: toLinePrice(i.unitPrice),
          taxRate: 0,
        }))
      );
      // This modal splits the parsed terms across two pieces of state: the
      // quotation terms live in `terms`, while Payment Terms is a required
      // Negotiation field and lives in `meta`. Only fill blanks, so an import
      // never wipes something already typed.
      setTerms(t => ({
        ...t,
        priceValidity: data.terms?.priceValidity || t.priceValidity,
        taxDetails: data.terms?.taxDetails || t.taxDetails,
        warranty: data.terms?.warranty || t.warranty,
        amcPeriod: data.terms?.amcPeriod || t.amcPeriod,
        deliveryEstimate: data.terms?.deliveryEstimate || t.deliveryEstimate,
        qNotes: data.terms?.notes || t.qNotes,
      }));
      if (data.terms?.paymentTerms) {
        setMeta(m => ({ ...m, paymentTerms: m.paymentTerms || data.terms.paymentTerms }));
      }
      setImportWarnings(data.warnings || []);
      setImportMeta(data.meta || null);
    } catch {
      setImportError('An error occurred while importing the file.');
    } finally {
      setImporting(false);
    }
  };

  const fetchNegProducts = async (q: string) => {
    const token = localStorage.getItem('token');
    const url = q.trim()
      ? `/api/products?search=${encodeURIComponent(q)}&limit=15`
      : `/api/products?limit=15`;
    const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
    if (res.ok) { const d = await res.json(); setProductResults(d.products || []); }
  };

  useEffect(() => {
    const t = setTimeout(() => fetchNegProducts(productSearch), productSearch.trim() ? 250 : 0);
    return () => clearTimeout(t);
  }, [productSearch]);

  const addProduct = (p: any) => {
    setItems(prev => [...prev, { productId: p.id, productName: p.name, description: '', quantity: 1, unitPrice: parseFloat(p.basePrice), taxRate: 0 }]);
    setProductSearch(''); setProductResults([]); setShowDrop(false);
  };
  const addBlank = () => setItems(prev => [...prev, { productName: '', description: '', quantity: 1, unitPrice: 0, taxRate: 0 }]);
  const updateItem = (idx: number, field: keyof LineItem, val: any) =>
    setItems(prev => prev.map((it, i) => i === idx ? { ...it, [field]: val } : it));
  const removeItem = (idx: number) => setItems(prev => prev.filter((_, i) => i !== idx));

  const subtotal = items.reduce((s, i) => s + i.quantity * i.unitPrice, 0);
  const discountAmt = parseFloat(meta.discount || '0') || 0;
  const grandTotal = subtotal - discountAmt;

  const canSubmit = meta.paymentTerms && meta.deliveryTimeline && meta.negotiationPoints && terms.priceValidity && terms.deliveryEstimate && items.every(i => i.productName.trim());

  const handleSubmit = () => {
    onSubmit({
      quoteValue: String(grandTotal),
      discount: meta.discount,
      paymentTerms: meta.paymentTerms,
      deliveryTimeline: meta.deliveryTimeline,
      negotiationPoints: meta.negotiationPoints,
      objections: meta.objections,
      decisionTimeline: meta.decisionTimeline,
      competingVendors: meta.competingVendors,
      items,
      priceValidity: terms.priceValidity,
      taxDetails: terms.taxDetails,
      warranty: terms.warranty,
      amcPeriod: terms.amcPeriod,
      deliveryEstimate: terms.deliveryEstimate,
      qNotes: terms.qNotes,
    });
  };

  return (
    <div className="fixed inset-0 bg-black/60 flex items-end sm:items-center justify-center z-50 p-0 sm:p-4 animate-fade-in">
      <div className="bg-white rounded-t-2xl sm:rounded-2xl shadow-2xl w-full max-w-2xl flex flex-col max-h-[90dvh] sm:max-h-[94vh]">
        <div className="px-6 py-4 border-b flex items-center justify-between flex-shrink-0">
          <div>
            <h2 className="text-lg font-bold text-gray-900 flex items-center gap-2"><StageIcon stage="NEGOTIATION" className="w-5 h-5 text-orange-600" /> Negotiation Stage Details</h2>
            <p className="text-xs text-gray-500 mt-0.5">{lead.name} · {lead.company}</p>
          </div>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-600 text-2xl leading-none">×</button>
        </div>

        <div className="overflow-y-auto flex-1 px-4 sm:px-6 py-4 sm:py-5 space-y-5">
          <div className="p-3 bg-orange-50 border border-orange-200 rounded-lg text-xs text-orange-800 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
            <span>
              Add line items to auto-calculate quote value. Quote number is generated automatically. Payment Terms is required.
            </span>
            {/* Import sits with the instruction it replaces: rather than keying
                the supplier's quote in by hand, drop the file and correct it. */}
            <div className="flex-shrink-0">
              <input ref={importInputRef} type="file"
                accept="application/pdf,.pdf,.docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
                className="hidden"
                onChange={e => { const f = e.target.files?.[0]; if (f) handleImportFile(f); e.target.value = ''; }} />
              <button type="button" onClick={() => importInputRef.current?.click()} disabled={importing}
                className="inline-flex items-center justify-center gap-1.5 whitespace-nowrap text-xs px-3 py-1.5 min-h-[32px] bg-white border border-orange-300 text-orange-800 rounded-lg font-semibold hover:bg-orange-100 disabled:opacity-50 transition-colors">
                {importing ? 'Reading…' : (<><UploadIcon className="w-4 h-4 flex-shrink-0" /> Import PDF / Word</>)}
              </button>
            </div>
          </div>

          {importError && (
            <p className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg p-2.5">{importError}</p>
          )}
          {importMeta && (importMeta.customerName || importMeta.refNumber) && (
            <div className="text-xs text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-lg p-2.5 flex items-start gap-1.5">
              <SuccessIcon className="w-4 h-4 shrink-0 mt-px" />
              <span>
                Imported{importMeta.customerName ? ` — ${importMeta.customerName}` : ''}
                {importMeta.refNumber ? ` (Ref: ${importMeta.refNumber})` : ''}. Check every figure before saving.
              </span>
            </div>
          )}
          {importWarnings.length > 0 && (
            <div className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg p-2.5 space-y-1">
              <p className="font-semibold inline-flex items-center gap-1.5">
                <WarningIcon className="w-3.5 h-3.5" /> The parser was unsure about:
              </p>
              <ul className="list-disc pl-5 space-y-0.5">
                {importWarnings.map((w, i) => <li key={i}>{w}</li>)}
              </ul>
            </div>
          )}

          {/* ── Line Items ── */}
          <div>
            <div className="flex items-center gap-2 mb-2">
              <span className="text-xs font-semibold text-gray-600 uppercase">Quotation Line Items</span>
              <div className="relative flex-1">
                <input type="text" value={productSearch}
                  onChange={e => { setProductSearch(e.target.value); setShowDrop(true); }}
                  onFocus={() => { setShowDrop(true); fetchNegProducts(productSearch); }}
                  onBlur={() => setTimeout(() => setShowDrop(false), 150)}
                  placeholder="Search or browse products…"
                  className="w-full border rounded-lg px-3 py-1.5 text-xs focus:outline-none focus:ring-2 focus:ring-orange-200" />
                {showDrop && (
                  <div className="absolute z-30 top-full mt-1 left-0 right-0 bg-white border rounded-xl shadow-xl max-h-56 overflow-y-auto">
                    {productResults.length > 0 ? (
                      <>
                        {productResults.map((p: any) => (
                          <button key={p.id} type="button" onMouseDown={() => addProduct(p)}
                            className="w-full text-left px-3 py-2.5 hover:bg-orange-50 border-b border-gray-50 last:border-0">
                            <div className="flex items-start justify-between gap-2">
                              <div>
                                <p className="text-xs font-medium text-gray-900">{p.name}</p>
                                <p className="text-[10px] text-gray-400">{p.sku} · {fmt(parseFloat(p.basePrice))}</p>
                              </div>
                              {p.category && <span className="text-[10px] text-blue-600 bg-blue-50 px-1.5 py-0.5 rounded flex-shrink-0">{p.category}</span>}
                            </div>
                          </button>
                        ))}
                        {productSearch.trim() && (
                          <button type="button" onMouseDown={() => {
                            setItems(prev => [...prev, { productName: productSearch.trim(), description: '', quantity: 1, unitPrice: 0, taxRate: 0 }]);
                            setProductSearch(''); setProductResults([]); setShowDrop(false);
                          }} className="w-full text-left px-3 py-2 hover:bg-gray-50 border-t text-xs text-blue-600 font-medium">
                            + Add &quot;{productSearch.trim()}&quot; as custom item
                          </button>
                        )}
                      </>
                    ) : (
                      <div className="px-3 py-3 text-center">
                        <p className="text-xs text-gray-400 mb-2">{productSearch.trim() ? `No products found for "${productSearch}"` : 'No products in catalog yet'}</p>
                        {productSearch.trim() && (
                          <button type="button" onMouseDown={() => {
                            setItems(prev => [...prev, { productName: productSearch.trim(), description: '', quantity: 1, unitPrice: 0, taxRate: 0 }]);
                            setProductSearch(''); setProductResults([]); setShowDrop(false);
                          }} className="text-xs px-3 py-1.5 bg-blue-600 text-white rounded-lg hover:bg-blue-700">
                            + Add &quot;{productSearch.trim()}&quot; as custom item
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </div>
              <button type="button" onClick={addBlank}
                className="min-h-[36px] sm:min-h-0 text-xs px-2.5 py-1.5 border border-gray-300 text-gray-600 rounded-lg hover:bg-gray-50 flex-shrink-0 inline-flex items-center justify-center whitespace-nowrap">
                + Blank
              </button>
            </div>

            {items.length === 0 ? (
              <p className="text-xs text-gray-400 text-center py-3 border border-dashed rounded-lg">Search a product or add blank row</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="bg-gray-50 border-b">
                      <th className="text-left px-2 py-1.5 text-gray-500 uppercase font-semibold">Item</th>
                      <th className="text-right px-2 py-1.5 text-gray-500 uppercase font-semibold w-14">Qty</th>
                      <th className="text-right px-2 py-1.5 text-gray-500 uppercase font-semibold w-24">Price ₹</th>
                      <th className="text-right px-2 py-1.5 text-gray-500 uppercase font-semibold w-24">Amount</th>
                      <th className="w-6"></th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-50">
                    {items.map((item, idx) => {
                      const lineAmt = item.quantity * item.unitPrice;
                      return (
                        <tr key={idx}>
                          <td className="px-2 py-1.5">
                            <input type="text" value={item.productName}
                              onChange={e => updateItem(idx, 'productName', e.target.value)}
                              placeholder="Item name" className="w-full border-b border-gray-200 text-xs focus:outline-none focus:border-orange-400 bg-transparent py-0.5" />
                          </td>
                          <td className="px-2 py-1.5">
                            <input type="number"
                              value={item.quantity === 0 ? '' : item.quantity}
                              placeholder="1" min="1"
                              onFocus={e => e.target.select()}
                              onChange={e => {
                                const cleaned = e.target.value.replace(/^0+(?=\d)/, '');
                                updateItem(idx, 'quantity', Math.max(1, parseInt(cleaned) || 1));
                              }}
                              className="w-full text-right border-b border-gray-200 text-xs focus:outline-none focus:border-orange-400 bg-transparent py-0.5" />
                          </td>
                          <td className="px-2 py-1.5">
                            <input type="number"
                              value={item.unitPrice === 0 ? '' : item.unitPrice}
                              placeholder="0" step="0.01" min="0"
                              onFocus={e => e.target.select()}
                              onChange={e => {
                                const cleaned = e.target.value.replace(/^0+(?=\d)/, '');
                                updateItem(idx, 'unitPrice', clampMoney(cleaned));
                              }}
                              className="w-full text-right border-b border-gray-200 text-xs focus:outline-none focus:border-orange-400 bg-transparent py-0.5" />
                          </td>
                          <td className="px-2 py-1.5 text-right font-medium text-gray-800">{fmt(lineAmt)}</td>
                          <td className="px-1 py-1.5">
                            <button type="button" onClick={() => removeItem(idx)} className="text-gray-300 hover:text-red-500 text-base leading-none">×</button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}

            {/* Totals */}
            {items.length > 0 && (
              <div className="flex justify-end mt-3">
                <div className="w-60 space-y-1.5 text-xs">
                  <div className="flex justify-between text-gray-500"><span>Subtotal</span><span>{fmt(subtotal)}</span></div>
                  <div className="flex justify-between text-gray-500 items-center">
                    <span>Discount (₹)</span>
                    <input type="number"
                      value={meta.discount}
                      onFocus={e => e.target.select()}
                      onChange={e => {
                        const cleaned = e.target.value.replace(/^0+(?=\d)/, '');
                        setM('discount', cleaned);
                      }}
                      placeholder="0" min="0" className="w-20 text-right border rounded px-2 py-0.5 text-xs" />
                  </div>
                  <div className="flex justify-between border-t pt-1.5 text-sm font-bold text-gray-900">
                    <span>Quote Value</span><span className="text-orange-700">{fmt(grandTotal)}</span>
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* ── Terms & Conditions ── */}
          <div className="border-t pt-4">
            <p className="text-xs font-semibold text-gray-600 uppercase mb-3">Terms &amp; Conditions</p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {[
                { key: 'priceValidity', label: 'Price Validity', ph: 'e.g. 30 days from quotation date', required: true },
                { key: 'taxDetails', label: 'Taxes', ph: 'e.g. GST 18% extra as applicable', required: false },
                { key: 'warranty', label: 'Warranty', ph: 'e.g. 1 year onsite warranty', required: false },
                { key: 'amcPeriod', label: 'AMC Period', ph: 'e.g. 1 year post-warranty', required: false },
                { key: 'deliveryEstimate', label: 'Delivery Estimate', ph: 'e.g. 7–10 working days after PO', required: true },
              ].map(({ key, label, ph, required }) => (
                <div key={key}>
                  <label className="block text-xs font-medium text-gray-500 uppercase mb-1">{label}{required && <span className="text-red-400">*</span>}</label>
                  <input type="text" value={(terms as any)[key]}
                    onChange={e => setTerms(t => ({ ...t, [key]: e.target.value }))}
                    placeholder={ph} className="w-full border rounded-lg px-2.5 py-1.5 text-xs focus:outline-none focus:ring-2 focus:ring-orange-200" />
                </div>
              ))}
              <div className="sm:col-span-2">
                <label className="block text-xs font-medium text-gray-500 uppercase mb-1">Additional Notes</label>
                <textarea value={terms.qNotes} onChange={e => setTerms(t => ({ ...t, qNotes: e.target.value }))}
                  placeholder="Any other terms or conditions…" rows={2}
                  className="w-full border rounded-lg px-2.5 py-1.5 text-xs focus:outline-none focus:ring-2 focus:ring-orange-200" />
              </div>
            </div>
          </div>

          {/* ── Negotiation Metadata ── */}
          <div className="border-t pt-4">
            <p className="text-xs font-semibold text-gray-600 uppercase mb-3">Negotiation Details</p>
            <div className="space-y-3">
              <div>
                <label className="block text-xs font-semibold text-gray-500 uppercase mb-1">Payment Terms <span className="text-red-400">*</span></label>
                <input type="text" value={meta.paymentTerms} onChange={e => setM('paymentTerms', e.target.value)}
                  placeholder="e.g. 30% advance, 70% on delivery" className="w-full border rounded-lg px-3 py-2 text-sm" />
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-gray-500 uppercase mb-1">Delivery Timeline <span className="text-red-400">*</span></label>
                  <input type="text" value={meta.deliveryTimeline} onChange={e => setM('deliveryTimeline', e.target.value)}
                    placeholder="e.g. 4-6 weeks from PO" className="w-full border rounded-lg px-3 py-2 text-sm" />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-gray-500 uppercase mb-1">Competing Vendors</label>
                  <input type="text" value={meta.competingVendors} onChange={e => setM('competingVendors', e.target.value)}
                    placeholder="e.g. HP India, Dell" className="w-full border rounded-lg px-3 py-2 text-sm" />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-gray-500 uppercase mb-1">Client Decision Timeline</label>
                  <input type="text" value={meta.decisionTimeline} onChange={e => setM('decisionTimeline', e.target.value)}
                    placeholder="e.g. End of Q2 2026" className="w-full border rounded-lg px-3 py-2 text-sm" />
                </div>
              </div>
              <div>
                <label className="block text-xs font-semibold text-gray-500 uppercase mb-1">Negotiation Points <span className="text-red-400">*</span></label>
                <textarea value={meta.negotiationPoints} onChange={e => setM('negotiationPoints', e.target.value)}
                  rows={2} placeholder="Key price/terms/timeline points being negotiated…"
                  className="w-full border rounded-lg px-3 py-2 text-sm" />
              </div>
              <div>
                <label className="block text-xs font-semibold text-gray-500 uppercase mb-1">Client Objections &amp; Resolutions</label>
                <textarea value={meta.objections} onChange={e => setM('objections', e.target.value)}
                  rows={2} placeholder="e.g. Price too high → offered 10% discount + extended warranty…"
                  className="w-full border rounded-lg px-3 py-2 text-sm" />
              </div>
            </div>
          </div>
        </div>

        {/* Three buttons carrying ~45 characters of label between them cannot
            share one row on a phone; flex would resolve that by wrapping each
            label instead. Stacked below `sm`, with the primary action last so
            it sits closest to the thumb. Unchanged from `sm` up. */}
        <div className="px-4 sm:px-6 py-3 sm:py-4 border-t flex flex-col-reverse sm:flex-row sm:items-center justify-between gap-2 sm:gap-3 flex-shrink-0">
          <button onClick={onClose} disabled={submitting}
            className="w-full sm:w-auto px-4 py-2.5 border border-gray-300 text-gray-700 rounded-lg text-sm font-medium hover:bg-gray-50 whitespace-nowrap">Cancel</button>
          <div className="flex flex-col sm:flex-row sm:items-center gap-2">
            {!editMode && onSkip && (
              <button
                type="button"
                onClick={onSkip}
                disabled={submitting}
                className="w-full sm:w-auto px-4 py-2.5 border border-amber-300 text-amber-800 bg-amber-50 rounded-lg text-sm font-semibold hover:bg-amber-100 transition-colors whitespace-nowrap"
                title="Skip negotiation phase and advance straight to Closure"
              >
                Skip Negotiation →
              </button>
            )}
            <button onClick={() => onSubmit({
              quoteValue: fmt(grandTotal), discount: meta.discount, paymentTerms: meta.paymentTerms,
              deliveryTimeline: meta.deliveryTimeline, negotiationPoints: meta.negotiationPoints,
              objections: meta.objections, decisionTimeline: meta.decisionTimeline,
              competingVendors: meta.competingVendors, items, priceValidity: terms.priceValidity,
              taxDetails: terms.taxDetails, warranty: terms.warranty, amcPeriod: terms.amcPeriod,
              deliveryEstimate: terms.deliveryEstimate, qNotes: terms.qNotes,
            })} disabled={submitting || !canSubmit}
              className="w-full sm:w-auto px-5 py-2.5 bg-orange-600 text-white rounded-lg text-sm font-semibold hover:bg-orange-700 disabled:opacity-50 transition-colors shadow-xs whitespace-nowrap">
              {submitting ? 'Saving…' : editMode ? 'Save Changes' : 'Move to Negotiation →'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

// ─── Main Page ────────────────────────────────────────────────────────────────
export default function LeadDetailPage() {
  const { id } = useParams() as { id: string };
  const router = useRouter();
  const toast = useToast();
  const confirm = useConfirm();
  const [lead, setLead] = useState<LeadDetail | null>(null);
  const [currentUser, setCurrentUser] = useState<any>(null);
  // Deep-linked from a lead notification (assignment / approval outcome) —
  // rings the lead's main info card (id `lead-<id>`). Quotation notifications
  // are handled separately inside QuotationsSection ('quotation' scope).
  const leadFlashId = useNotificationHighlight('lead');
  const [users, setUsers] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [editing, setEditing] = useState(false);
  const [converting, setConverting] = useState(false);
  const [stageChanging, setStageChanging] = useState(false);
  const [showClosureModal, setShowClosureModal] = useState(false);
  const [closureSubmitting, setClosureSubmitting] = useState(false);

  const [showReopenModal, setShowReopenModal] = useState(false);
  const [reopenReason, setReopenReason] = useState('');
  const [requestingReopen, setRequestingReopen] = useState(false);

  const [showConvertModal, setShowConvertModal] = useState(false);
  const [showDeleteModal, setShowDeleteModal] = useState(false);

  // Stage-specific modals
  const [showProposalModal, setShowProposalModal] = useState(false);
  const [showNegotiationModal, setShowNegotiationModal] = useState(false);
  const [editProposalModal, setEditProposalModal] = useState(false);
  const [editNegotiationModal, setEditNegotiationModal] = useState(false);
  const [stageSubmitting, setStageSubmitting] = useState(false);
  const [deleteReason, setDeleteReason] = useState('');
  const [deleting, setDeleting] = useState(false);
  const [showFollowUpModal, setShowFollowUpModal] = useState(false);
  const [followUpForm, setFollowUpForm] = useState({ type: 'CALL', scheduledDate: '', notes: '', outcome: '' });
  const [savingFollowUp, setSavingFollowUp] = useState(false);

  const [editData, setEditData] = useState({
    name: '', company: '', email: '', phone: '',
    qualificationNotes: '', remarks: '',
    quoteNo: '', quoteValue: '', rfqDate: '', followUpDate: '', expectedClosureDate: '',
    address: '', gstNumber: '',
    solutionAreas: [] as string[],
    oemNames: [] as string[],
    presalesIds: [] as string[],
    employeeCount: 0,
    industry: '',
    annualRevenue: 0,
    yearEstablished: 0,
    website: '',
    keyContacts: '',
    currentInfra: '',
    budgetStatus: '',
    prospectNotes: '',
  });

  const [oemSearch, setOemSearch] = useState('');
  const [teamSearch, setTeamSearch] = useState('');

  const [showTransferModal, setShowTransferModal] = useState(false);
  const [showAddPeopleModal, setShowAddPeopleModal] = useState(false);
  const [selectedPeopleIds, setSelectedPeopleIds] = useState<string[]>([]);
  const [peopleSearch, setPeopleSearch] = useState('');
  const [addingPeople, setAddingPeople] = useState(false);
  const [removingCollabId, setRemovingCollabId] = useState<string | null>(null);
  const [transferTo, setTransferTo] = useState('');
  const [transferReason, setTransferReason] = useState('');
  const [transferring, setTransferring] = useState(false);
  const [decidingTransfer, setDecidingTransfer] = useState(false);

  useEffect(() => {
    const token = localStorage.getItem('token');
    fetch('/api/auth/me', { headers: { Authorization: `Bearer ${token}` } })
      .then(r => r.json()).then(setCurrentUser).catch(console.error);
    fetch('/api/users?active=true', { headers: { Authorization: `Bearer ${token}` } })
      .then(r => r.json())
      .then(d => setUsers(Array.isArray(d.users) ? d.users : Array.isArray(d) ? d : []))
      .catch(console.error);
    fetchLead();
  }, [id]);

  const fetchLead = async () => {
    try {
      const token = localStorage.getItem('token');
      const res = await fetch(`/api/leads/${id}`, { headers: { Authorization: `Bearer ${token}` } });
      if (!res.ok) throw new Error();
      const data = await res.json();
      setLead(data);
      setEditData({
        name: data.name || '',
        company: data.company || '',
        email: data.email || '',
        phone: data.phone || '',
        qualificationNotes: data.qualificationNotes || '',
        remarks: data.remarks || '',
        quoteNo: data.quoteNo || '',
        quoteValue: data.quoteValue != null ? String(data.quoteValue) : '',
        rfqDate: data.rfqDate ? data.rfqDate.split('T')[0] : '',
        followUpDate: data.followUpDate ? data.followUpDate.split('T')[0] : '',
        expectedClosureDate: data.expectedClosureDate ? data.expectedClosureDate.split('T')[0] : '',
        address: data.address || '',
        gstNumber: data.gstNumber || '',
        solutionAreas: data.solutionAreas || [],
        oemNames: data.oemNames || [],
        presalesIds: data.presalesIds || [],
        employeeCount: 0,
        industry: '',
        annualRevenue: 0,
        yearEstablished: 0,
        website: '',
        keyContacts: '',
        currentInfra: '',
        budgetStatus: '',
        prospectNotes: '',
      });
    } catch {
      /* silent */
    } finally {
      setLoading(false);
    }
  };

  const isCollaborator = !!(currentUser && lead?.collaborators?.some(c => c.user.id === currentUser.id));
  const canEdit = !!(currentUser && (
    ['SUPER_ADMIN', 'ADMIN', 'BACKEND_TEAM'].includes(currentUser.role) ||
    lead?.assignedTo?.id === currentUser.id ||
    isCollaborator
  ));
  // Only the lead manager (owner/creator) or admin can add/remove collaborators
  const canManagePeople = !!(currentUser && (
    ['SUPER_ADMIN', 'ADMIN'].includes(currentUser.role) ||
    lead?.assignedTo?.id === currentUser.id ||
    lead?.broughtBy?.id === currentUser.id
  ));
  // Only managers/admins can open the Edit Details panel
  const canEditDetails = !!(currentUser && ['SUPER_ADMIN', 'ADMIN', 'BACKEND_TEAM'].includes(currentUser.role));

  const handleAddPeople = async () => {
    if (selectedPeopleIds.length === 0) {
      toast.warning('Select at least one person to add.');
      return;
    }
    setAddingPeople(true);
    try {
      const token = localStorage.getItem('token');
      const res = await fetch(`/api/leads/${id}/collaborators`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ userIds: selectedPeopleIds }),
      });
      const data = await res.json();
      if (!res.ok) {
        toast.error(data.message || 'Failed to add people');
        return;
      }
      setLead(prev => prev ? { ...prev, collaborators: data.collaborators } : prev);
      setShowAddPeopleModal(false);
      setSelectedPeopleIds([]);
      setPeopleSearch('');
      toast.success('People added to this lead.');
    } catch {
      toast.error('Failed to add people.');
    } finally {
      setAddingPeople(false);
    }
  };

  const handleRemoveCollaborator = async (userId: string) => {
    setRemovingCollabId(userId);
    try {
      const token = localStorage.getItem('token');
      const res = await fetch(`/api/leads/${id}/collaborators?userId=${encodeURIComponent(userId)}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` },
      });
      const data = await res.json();
      if (!res.ok) {
        toast.error(data.message || 'Failed to remove person');
        return;
      }
      setLead(prev => prev ? { ...prev, collaborators: data.collaborators } : prev);
      toast.success('Collaborator removed.');
    } catch {
      toast.error('Failed to remove collaborator.');
    } finally {
      setRemovingCollabId(null);
    }
  };

  // SPANCO stage order for reversal checks
  const STAGE_ORDER = ['SUSPECT', 'PROSPECT', 'PROPOSAL', 'NEGOTIATION', 'CLOSURE'];

  // Hand the lead to someone else. The API decides whether that happens now
  // (admins) or becomes a request the recipient answers — the UI just reports
  // back whichever it did, so the two paths need no branching here.
  const handleTransfer = async () => {
    if (!transferTo) {
      toast.warning('Choose who should take this lead.');
      return;
    }
    setTransferring(true);
    try {
      const token = localStorage.getItem('token');
      const res = await fetch(`/api/leads/${id}/transfer`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ toUserId: transferTo, reason: transferReason.trim() || undefined }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.message || data.error || 'Transfer failed');

      toast.success(
        data.status === 'TRANSFERRED'
          ? 'Lead transferred.'
          : 'Transfer requested — waiting for them to accept.'
      );
      setShowTransferModal(false);
      setTransferTo('');
      setTransferReason('');
      await fetchLead();
    } catch (err: any) {
      toast.error(err.message || 'Could not transfer this lead.');
    } finally {
      setTransferring(false);
    }
  };

  const decidePendingTransfer = async (approve: boolean) => {
    if (!lead?.pendingTransfer) return;
    if (!approve && !(await confirm('The lead stays with its current owner.', { title: 'Decline this transfer?' }))) return;
    setDecidingTransfer(true);
    try {
      const token = localStorage.getItem('token');
      const res = await fetch(`/api/approval-requests/${lead.pendingTransfer.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ status: approve ? 'APPROVED' : 'REJECTED' }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.message || data.error || 'Could not record your decision');
      toast.success(approve ? 'Transfer accepted — the lead is yours.' : 'Transfer declined.');
      await fetchLead();
    } catch (err: any) {
      toast.error(err.message || 'Could not record your decision.');
    } finally {
      setDecidingTransfer(false);
    }
  };

  const handleStageChange = async (newStatus: string) => {
    if (!lead || stageChanging) return;

    // ON_HOLD and DROPPED can be set from any pipeline stage — skip sequential validation
    if (newStatus !== 'ON_HOLD' && newStatus !== 'DROPPED') {
      const currentIdx = STAGE_ORDER.indexOf(lead.status);
      const newIdx = STAGE_ORDER.indexOf(newStatus);

      // Enforce sequential pipeline progression — no skipping stages
      // Exception: allow skipping Negotiation (moving from PROPOSAL / APPROACH to CLOSURE)
      const isSkipNegotiation = (lead.status === 'PROPOSAL' || lead.status === 'APPROACH') && newStatus === 'CLOSURE';
      if (newIdx < currentIdx) {
        const allowedBack = (lead.status === 'CLOSURE' && newStatus === 'NEGOTIATION') ||
          (lead.status === 'NEGOTIATION' && newStatus === 'CLOSURE');
        if (!allowedBack) {
          toast.warning(`Cannot revert from ${lead.status} back to ${newStatus}. The pipeline can only move forward.`);
          return;
        }
      } else if (newIdx > currentIdx && newIdx !== currentIdx + 1 && !isSkipNegotiation) {
        const nextStage = STAGE_ORDER[currentIdx + 1];
        toast.warning(`Cannot skip stages. You must move to ${nextStage} next. No stage skipping allowed.`);
        return;
      }
    }

    // Intercept forward moves that require data capture
    if (lead.status === 'PROSPECT' && newStatus === 'PROPOSAL') {
      setShowProposalModal(true);
      return;
    }
    if (lead.status === 'PROPOSAL' && newStatus === 'NEGOTIATION') {
      setShowNegotiationModal(true);
      return;
    }
    if (lead.status === 'NEGOTIATION' && newStatus === 'CLOSURE') {
      // Direct move — closure details captured in the Close Deal modal
      await doStageChange(newStatus);
      return;
    }

    await doStageChange(newStatus);
  };

  const doStageChange = async (newStatus: string, extra?: Record<string, any>) => {
    setStageChanging(true);
    try {
      const token = localStorage.getItem('token');
      let updatePayload: any = { status: newStatus, ...extra };
      const isClosedStatus = ['ON_HOLD', 'DROPPED', 'LOST', 'ORDER'].includes(newStatus);
      const isCurrentActive = lead && ['SUSPECT', 'PROSPECT', 'PROPOSAL', 'NEGOTIATION', 'CLOSURE'].includes(lead.status);
      if (lead && isClosedStatus && isCurrentActive) {
        updatePayload.closureDetails = {
          ...((lead.closureDetails as any) || {}),
          lastActiveStage: lead.status,
        };
      }

      const res = await fetch(`/api/leads/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify(updatePayload),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.message || `HTTP ${res.status}`);
      }
      await res.json();
      fetchLead();
    } catch (err: any) {
      toast.error(`Failed to update stage: ${err?.message || 'Unknown error'}`);
    } finally {
      setStageChanging(false);
    }
  };

  const handleProposalSubmit = async (data: ProposalFormData) => {
    setStageSubmitting(true);
    try {
      const token = localStorage.getItem('token');
      const proposalDetails = { ...data, capturedAt: new Date().toISOString() };
      const existing = (lead?.closureDetails as any) || {};
      const merged = { ...existing, proposal: proposalDetails };

      const res = await fetch(`/api/leads/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ status: 'PROPOSAL', closureDetails: merged }),
      });
      if (!res.ok) { const e = await res.json(); toast.error(e.message || 'Failed'); return; }
      setShowProposalModal(false);
      fetchLead();
    } catch { toast.error('An error occurred.'); }
    finally { setStageSubmitting(false); }
  };

  const handleNegotiationSubmit = async (data: NegotiationFormData) => {
    setStageSubmitting(true);
    try {
      const token = localStorage.getItem('token');

      // Always persist the line items as a real Quotation. If the lead has no
      // linked customer yet, the quotations API auto-creates one from the lead
      // (and links it back), so we don't need to pre-check linkedCustomerId.
      let quoteNumber: string | undefined;
      if (data.items.length > 0) {
        const qRes = await fetch('/api/quotations', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
          body: JSON.stringify({
            leadId: id,
            ...(lead?.linkedCustomerId && { customerId: lead.linkedCustomerId }),
            items: data.items.map(i => ({
              productId: i.productId, productName: i.productName,
              description: i.description, quantity: i.quantity,
              unitPrice: i.unitPrice, taxRate: i.taxRate,
            })),
            priceValidity: data.priceValidity,
            taxDetails: data.taxDetails,
            warranty: data.warranty,
            amcPeriod: data.amcPeriod,
            deliveryEstimate: data.deliveryEstimate,
            paymentTerms: data.paymentTerms,
            notes: data.qNotes,
            discountAmount: parseFloat(data.discount || '0') || 0,
          }),
        });
        if (qRes.ok) {
          const q = await qRes.json();
          quoteNumber = q.quotationNumber;
        } else {
          // Don't silently drop the itemized quotation — abort so the user can retry.
          const e = await qRes.json().catch(() => ({}));
          toast.error(e.message || 'Failed to save the quotation. Please try again.');
          return;
        }
      }

      const negotiationDetails = {
        quoteValue: data.quoteValue,
        discount: data.discount,
        paymentTerms: data.paymentTerms,
        deliveryTimeline: data.deliveryTimeline,
        negotiationPoints: data.negotiationPoints,
        objections: data.objections,
        decisionTimeline: data.decisionTimeline,
        competingVendors: data.competingVendors,
        quoteNumber,
        capturedAt: new Date().toISOString(),
      };
      const existing = (lead?.closureDetails as any) || {};
      const merged = { ...existing, negotiation: negotiationDetails };

      const res = await fetch(`/api/leads/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          status: 'NEGOTIATION',
          closureDetails: merged,
          quoteValue: data.quoteValue,
        }),
      });
      if (!res.ok) { const e = await res.json(); toast.error(e.message || 'Failed'); return; }
      setShowNegotiationModal(false);
      fetchLead();
    } catch { toast.error('An error occurred.'); }
    finally { setStageSubmitting(false); }
  };

  const handleSkipNegotiation = async () => {
    if (!(await confirm('This will move the lead directly to Closure stage.', { title: 'Skip Negotiation stage?' }))) return;
    setStageSubmitting(true);
    try {
      const token = localStorage.getItem('token');
      const existing = (lead?.closureDetails as any) || {};
      const merged = {
        ...existing,
        negotiation: {
          skipped: true,
          skippedAt: new Date().toISOString(),
          notes: 'Negotiation stage skipped per company workflow.',
        },
      };

      const res = await fetch(`/api/leads/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          status: 'CLOSURE',
          closureDetails: merged,
        }),
      });
      if (!res.ok) { const e = await res.json(); toast.error(e.message || 'Failed'); return; }
      setShowNegotiationModal(false);
      fetchLead();
    } catch { toast.error('An error occurred while skipping negotiation.'); }
    finally { setStageSubmitting(false); }
  };

  const handleEditProposalSubmit = async (data: ProposalFormData) => {
    setStageSubmitting(true);
    try {
      const token = localStorage.getItem('token');
      const existing = (lead?.closureDetails as any) || {};
      const merged = { ...existing, proposal: { ...data, capturedAt: new Date().toISOString() } };
      const res = await fetch(`/api/leads/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ closureDetails: merged }),
      });
      if (!res.ok) { const e = await res.json(); toast.error(e.message || 'Failed'); return; }
      setEditProposalModal(false);
      fetchLead();
    } catch { toast.error('An error occurred.'); }
    finally { setStageSubmitting(false); }
  };

  const handleEditNegotiationSubmit = async (data: NegotiationFormData) => {
    setStageSubmitting(true);
    try {
      const token = localStorage.getItem('token');

      // If the user added line items while editing, persist them as a new
      // Quotation (the edit modal opens with an empty items table, so a
      // non-empty list here means the user wants an itemized quote saved).
      let quoteNumber: string | undefined;
      if (data.items.length > 0) {
        const qRes = await fetch('/api/quotations', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
          body: JSON.stringify({
            leadId: id,
            ...(lead?.linkedCustomerId && { customerId: lead.linkedCustomerId }),
            items: data.items.map(i => ({
              productId: i.productId, productName: i.productName,
              description: i.description, quantity: i.quantity,
              unitPrice: i.unitPrice, taxRate: i.taxRate,
            })),
            priceValidity: data.priceValidity,
            taxDetails: data.taxDetails,
            warranty: data.warranty,
            amcPeriod: data.amcPeriod,
            deliveryEstimate: data.deliveryEstimate,
            paymentTerms: data.paymentTerms,
            notes: data.qNotes,
            discountAmount: parseFloat(data.discount || '0') || 0,
          }),
        });
        if (qRes.ok) {
          const q = await qRes.json();
          quoteNumber = q.quotationNumber;
        } else {
          const e = await qRes.json().catch(() => ({}));
          toast.error(e.message || 'Failed to save the quotation. Please try again.');
          return;
        }
      }

      const existingNeg = (lead?.closureDetails as any)?.negotiation || {};
      const negotiationDetails = {
        quoteValue: data.quoteValue, discount: data.discount,
        paymentTerms: data.paymentTerms, deliveryTimeline: data.deliveryTimeline,
        negotiationPoints: data.negotiationPoints, objections: data.objections,
        decisionTimeline: data.decisionTimeline, competingVendors: data.competingVendors,
        // Keep any prior quote number unless this edit created a new quotation
        quoteNumber: quoteNumber ?? existingNeg.quoteNumber,
        capturedAt: new Date().toISOString(),
      };
      const existing = (lead?.closureDetails as any) || {};
      const merged = { ...existing, negotiation: negotiationDetails };
      const res = await fetch(`/api/leads/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          closureDetails: merged,
          quoteValue: data.quoteValue,
        }),
      });
      if (!res.ok) { const e = await res.json(); toast.error(e.message || 'Failed'); return; }
      setEditNegotiationModal(false);
      fetchLead();
    } catch { toast.error('An error occurred.'); }
    finally { setStageSubmitting(false); }
  };

  // Was the only download in the app that did this correctly. Now shared, so
  // the orders page cannot drift back to a plain <a href> that 401s.
  const downloadAttachment = (fileId: string, filename: string) =>
    downloadAuthedFile(`/api/leads/${id}/attachments/${fileId}`, filename, toast.error);

  const handleClosureSumbit = async (form: ClosureFormData) => {
    setClosureSubmitting(true);
    try {
      const token = localStorage.getItem('token');

      // Convert files to base64 for JSON transport.
      //
      // Done by FileReader rather than accumulating `String.fromCharCode` per
      // byte: that loop allocated a new immutable string on every one of the
      // file's bytes, so a 5MB attachment meant ~5 million allocations. It
      // blocked the main thread for tens of seconds and could exhaust the JS
      // heap outright on a phone. FileReader encodes natively, off-thread.
      const attachments: { filename: string; contentType: string; dataBase64: string }[] = [];
      for (const file of form.files) {
        if (!file) continue;
        const dataBase64 = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => {
            const result = String(reader.result);
            // strip the "data:<mime>;base64," prefix — the API wants raw payload
            resolve(result.slice(result.indexOf(',') + 1));
          };
          reader.onerror = () => reject(reader.error);
          reader.readAsDataURL(file);
        });
        attachments.push({ filename: file.name, contentType: file.type || 'application/octet-stream', dataBase64 });
      }

      // Build closure stage details to merge into closureDetails
      const existingDetails = (lead?.closureDetails as any) || {};
      const closureStageDetails = form.outcome === 'WON' ? {
        finalDealValue: form.finalDealValue,
        finalTerms: form.finalTerms,
        contractDetails: form.contractDetails,
        paymentTermsFinal: form.paymentTermsFinal,
        deliveryDateFinal: form.deliveryDateFinal,
        contractSignedDate: form.contractSignedDate,
        specialConditions: form.specialConditions,
        capturedAt: new Date().toISOString(),
      } : undefined;

      const res = await fetch(`/api/leads/${id}/close`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          outcome: form.outcome,
          reason: form.reason,
          quoteRef: form.quoteRef,
          // Lets the server take the order's value from the accepted quote and
          // link the two, instead of re-deriving it from a typed number.
          quotationId: form.quotationId || undefined,
          poNumber: form.poNumber,
          reasonOfWin: form.reasonOfWin,
          whatWentWell: form.whatWentWell,
          competitor: form.competitor,
          whatToImprove: form.whatToImprove,
          attachments,
          closureDetails: closureStageDetails
            ? { ...existingDetails, closure: closureStageDetails }
            : existingDetails,
        }),
      });
      if (!res.ok) {
        const e = await res.json().catch(() => ({}));
        toast.error(e.message || `Server error ${res.status}`);
        return;
      }
      setShowClosureModal(false);
      if (form.outcome === 'WON') {
        router.push('/orders');
      } else {
        router.push('/closed-leads');
      }
    } catch (err: any) {
      toast.error(`Failed: ${err?.message || 'Unknown error'}`);
    } finally {
      setClosureSubmitting(false);
    }
  };

  const handleUpdate = async () => {
    try {
      const token = localStorage.getItem('token');
      const canEditCoreFields = currentUser && ['SUPER_ADMIN', 'ADMIN', 'BACKEND_TEAM'].includes(currentUser.role);
      const payload = {
        ...editData,
        // Strip core identity fields for ON_FIELD_TEAM — server enforces this too
        ...(canEditCoreFields ? {} : { name: undefined, company: undefined, email: undefined, phone: undefined }),
      };
      const res = await fetch(`/api/leads/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify(payload),
      });
      if (!res.ok) throw new Error();
      const updated = await res.json();
      setLead(prev => prev ? { ...prev, ...updated, followUps: prev.followUps } : null);
      setEditing(false);
    } catch {
      toast.error('Failed to save changes.');
    }
  };

  const handleReopenRequest = async () => {
    setRequestingReopen(true);
    try {
      const token = localStorage.getItem('token');

      if (isAdminUser) {
        // Admins reopen leads directly — no approval needed.
        const res = await fetch(`/api/leads/${id}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
          body: JSON.stringify({ status: 'CLOSURE', deletedAt: null, closedAt: null }),
        });
        if (res.ok) {
          toast.success('Lead re-opened successfully.');
          setShowReopenModal(false);
          fetchLead();
        } else {
          const e = await res.json();
          toast.error(e.message || 'Failed to re-open lead');
        }
      } else {
        // Non-admins must request approval.
        if (!reopenReason.trim()) { toast.warning('Please provide a reason for re-opening.'); setRequestingReopen(false); return; }
        const res = await fetch('/api/approval-requests', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
          body: JSON.stringify({
            type: 'LEAD_REOPEN',
            entityId: id,
            reason: reopenReason,
          }),
        });
        if (res.ok) {
          toast.success('Re-open request submitted. An admin will review and approve.');
          setShowReopenModal(false);
          setReopenReason('');
          router.push('/leads');
        } else {
          const e = await res.json();
          toast.error(e.message || 'Failed to submit request');
        }
      }
    } catch {
      toast.error('An error occurred.');
    } finally {
      setRequestingReopen(false);
    }
  };


  const handleConvertToProspect = async () => {
    if (!lead) return;
    setConverting(true);
    try {
      const token = localStorage.getItem('token');
      const prospectDetails = {
        employeeCount: editData.employeeCount || 0,
        industry: editData.industry || '',
        annualRevenue: editData.annualRevenue || 0,
        yearEstablished: editData.yearEstablished || 0,
        website: editData.website || '',
        keyContacts: editData.keyContacts || '',
        currentInfra: editData.currentInfra || '',
        budgetStatus: editData.budgetStatus || '',
        prospectNotes: editData.prospectNotes || '',
        convertedAt: new Date().toISOString(),
      };

      const payload = {
        status: 'PROSPECT',
        address: editData.address || '',
        gstNumber: editData.gstNumber || '',
        expectedClosureDate: editData.expectedClosureDate || null,
        solutionAreas: editData.solutionAreas || [],
        oemNames: editData.oemNames || [],
        presalesIds: editData.presalesIds || [],
        prospectDetails,
      };
      const res = await fetch(`/api/leads/${id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify(payload),
      });
      if (!res.ok) { const e = await res.json(); toast.error(`Failed: ${e.message}`); return; }
      setShowConvertModal(false);
      fetchLead();
    } catch { toast.error('An error occurred.'); }
    finally { setConverting(false); }
  };

  const isAdminUser = !!(currentUser && ['SUPER_ADMIN', 'ADMIN'].includes(currentUser.role));

  const handleDeleteRequest = async () => {
    // Admins don't need a reason — they delete directly.
    if (!isAdminUser && !deleteReason.trim()) {
      toast.warning('Please provide a reason for deletion.');
      return;
    }
    setDeleting(true);
    try {
      const token = localStorage.getItem('token');
      const res = await fetch(`/api/leads/${id}`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ reason: deleteReason || 'Admin deletion' }),
      });
      if (res.ok) {
        if (isAdminUser) {
          toast.success('Lead deleted successfully.');
        } else {
          const data = await res.json();
          toast.success(`Deletion request submitted for approval (Request ID: ${data.requestId}). An admin will review your request.`);
        }
        router.push('/leads');
      } else {
        const e = await res.json();
        toast.error(e.message || 'Failed to delete lead');
      }
    } catch (err: any) {
      toast.error(`An error occurred: ${err.message || 'Unknown error'}`);
    } finally {
      setDeleting(false);
      setShowDeleteModal(false);
    }
  };

  const handleAddFollowUp = async () => {
    if (!followUpForm.scheduledDate) { toast.warning('Please select a date.'); return; }
    setSavingFollowUp(true);
    try {
      const token = localStorage.getItem('token');
      const res = await fetch(`/api/leads/${id}/followups`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          type: followUpForm.type,
          scheduledDate: new Date(followUpForm.scheduledDate).toISOString(),
          notes: followUpForm.notes,
          outcome: followUpForm.outcome,
        }),
      });
      if (!res.ok) { const e = await res.json(); toast.error(`Failed: ${e.message}`); return; }
      setShowFollowUpModal(false);
      setFollowUpForm({ type: 'CALL', scheduledDate: '', notes: '', outcome: '' });
      fetchLead();
    } catch { toast.error('An error occurred.'); }
    finally { setSavingFollowUp(false); }
  };

  if (loading) return (
    <div className="flex items-center justify-center min-h-[400px]">
      <InlineLoader message="Loading lead…" />
    </div>
  );
  if (!lead) return <div className="p-6 text-center text-gray-500">Lead not found</div>;

  const isClosed = lead.status in CLOSED_STATUSES;

  return (
    <div className="flex flex-col min-h-full">
      {/* ── TOP HALF: kanban board (scrolls with the page) ──────────────── */}
      <div className="bg-gray-50 border-b border-gray-200 px-3 sm:px-4 py-3 sm:py-4 shadow-sm">

        {/* Header — the back link sits inline with the title on a phone rather
            than on its own row above it, which cost a full line of the fold. */}
        <div className="flex flex-row sm:items-start gap-2 sm:gap-3 mb-3 sm:mb-4">
          <Link href="/leads" className="mt-0.5 p-1.5 hover:bg-gray-200 rounded-lg text-gray-500 text-sm flex-shrink-0 self-start">
            ← <span className="hidden xs:inline">Back</span>
          </Link>
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <h1 className="text-lg sm:text-xl font-bold text-gray-900 break-words">{lead.name}</h1>
              {isClosed && (
                <Link href="/closed-leads" className="text-xs text-blue-600 hover:underline">
                  View in Closed Leads →
                </Link>
              )}
            </div>
            <p className="text-sm text-gray-500">{lead.company} · {lead.source}</p>
          </div>
          <div className="hidden sm:flex gap-2 flex-shrink-0">
            {!isClosed && lead.status === 'CLOSURE' && canEdit && (
              <button
                onClick={() => setShowClosureModal(true)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-blue-600 text-white text-sm rounded-lg font-semibold hover:bg-blue-700 shadow"
              >
                <LockIcon className="w-4 h-4" color="text-white" /> Close Deal
              </button>
            )}
            <button onClick={() => setShowFollowUpModal(true)}
              className="px-3 py-1.5 bg-white border border-gray-200 text-gray-600 text-sm rounded-lg font-medium hover:bg-gray-50 hover:border-gray-300 transition-colors">
              + Follow-up
            </button>
            {canEditDetails && (
              <button onClick={() => setEditing(!editing)}
                className={`px-3 py-1.5 border text-sm rounded-lg font-medium transition-colors ${editing ? 'border-blue-300 bg-blue-50 text-blue-700' : 'border-gray-300 text-gray-700 hover:bg-gray-100'}`}>
                {editing ? 'Cancel' : 'Edit'}
              </button>
            )}
          </div>
        </div>

        {/* Mobile Sticky Action Bar (< 640px) */}
        <div className="sm:hidden fixed bottom-14 inset-x-0 z-40 bg-white/95 backdrop-blur-md border-t border-gray-200 p-2.5 flex items-center gap-2 shadow-lg">
          {!isClosed && lead.status === 'CLOSURE' && canEdit && (
            <button
              onClick={() => setShowClosureModal(true)}
              className="flex-1 py-2 bg-blue-600 text-white text-xs rounded-lg font-bold hover:bg-blue-700 shadow-sm flex items-center justify-center gap-1"
            >
              <LockIcon className="w-3.5 h-3.5" color="text-white" /> Close Deal
            </button>
          )}
          <button onClick={() => setShowFollowUpModal(true)}
            className="flex-1 py-2 bg-white border border-gray-300 text-gray-800 text-xs rounded-lg font-semibold hover:bg-gray-50 shadow-xs text-center">
            + Follow-up
          </button>
          {canEditDetails && (
            <button onClick={() => setEditing(!editing)}
              className={`flex-1 py-2 border text-xs rounded-lg font-semibold transition-colors text-center ${editing ? 'border-blue-300 bg-blue-50 text-blue-700' : 'border-gray-300 text-gray-800 hover:bg-gray-100'}`}>
              {editing ? 'Cancel' : 'Edit'}
            </button>
          )}
        </div>

        {/* SPANCO Kanban Board */}
        <SpancoKanban
          lead={lead}
          canEdit={canEdit}
          onStageChange={handleStageChange}
          changing={stageChanging}
          onClosureClick={() => setShowClosureModal(true)}
          onRequestReopen={async () => {
            if (isAdminUser) {
              // Admins get a quick confirm instead of a modal
              if (await confirm('It will return to the Closure stage.', { title: 'Re-open this lead?' })) {
                handleReopenRequest();
              }
            } else {
              setShowReopenModal(true);
            }
          }}
          onShowConvertModal={() => setShowConvertModal(true)}
          isAdmin={isAdminUser}
        />
      </div>

      {/* ── BOTTOM HALF: details ─────────────────────────────────────────── */}
      {/* The extra bottom padding below `sm` clears the mobile action bar. The
          shell's `<main>` already reserves `pb-20` for the bottom nav, but this
          page stacks a second fixed bar at `bottom-14` on top of it, so without
          this the last stretch of the page sat underneath the buttons. */}
      <div className="flex-1 px-3 sm:px-6 py-3 sm:py-5 pb-24 sm:pb-5">
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-3 sm:gap-5">

          {/* Left 2/3 */}
          <div className="lg:col-span-2 space-y-3 sm:space-y-5">

            {/* Closed banner */}
            {isClosed && (
              <div className={`rounded-xl border p-4 ${lead.status === 'ORDER' ? 'bg-green-50 border-green-200' :
                lead.status === 'LOST' ? 'bg-red-50 border-red-200' :
                  'bg-gray-50 border-gray-200'
                }`}>
                <p className="text-sm font-semibold text-gray-800 flex items-center gap-1.5">
                  <StatusIcon status={lead.status} className="w-4 h-4" /> This lead is closed — {CLOSED_STATUSES[lead.status]?.label}
                </p>
                {lead.closedAt && (
                  <p className="text-xs text-gray-500 mt-0.5">
                    Closed on {new Date(lead.closedAt).toLocaleDateString('en-IN', { day: '2-digit', month: 'long', year: 'numeric' })}
                  </p>
                )}
                {lead.closureReason && (
                  <p className="text-xs text-gray-600 mt-1"><strong>Reason:</strong> {lead.closureReason}</p>
                )}
              </div>
            )}

            {/* Lead Info */}
            <div id={`lead-${lead.id}`} className={`bg-white rounded-xl border p-5 shadow-sm ${highlightRingClass(leadFlashId === lead.id)}`}>
              <h2 className="text-base font-semibold text-gray-800 mb-4">Lead Information</h2>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <p className="text-xs text-gray-400 uppercase font-semibold mb-1">Opportunity</p>
                  <p className="font-medium text-gray-800">{lead.name}</p>
                </div>
                <div>
                  <p className="text-xs text-gray-400 uppercase font-semibold mb-1">Company</p>
                  <p className="font-medium text-gray-800">{lead.company}</p>
                </div>
                <div>
                  <p className="text-xs text-gray-400 uppercase font-semibold mb-1">Email</p>
                  <p className="text-gray-700">{lead.email}</p>
                </div>
                <div>
                  <p className="text-xs text-gray-400 uppercase font-semibold mb-1">Phone</p>
                  <p className="text-gray-700">{lead.phone || '—'}</p>
                </div>
                {lead.address && (
                  <div className="col-span-2">
                    <p className="text-xs text-gray-400 uppercase font-semibold mb-1">Address</p>
                    <p className="text-gray-700">{lead.address}</p>
                  </div>
                )}
                <div>
                  <p className="text-xs text-gray-400 uppercase font-semibold mb-1">Source</p>
                  <p className="text-gray-700">{lead.source}</p>
                </div>
                <div>
                  <p className="text-xs text-gray-400 uppercase font-semibold mb-1">Lead Score</p>
                  <div className="flex items-center gap-2">
                    <div className="flex-1 bg-gray-200 rounded-full h-2">
                      <div className="bg-blue-500 h-2 rounded-full" style={{ width: `${lead.leadScore}%` }} />
                    </div>
                    <span className="text-sm font-bold text-blue-600">{lead.leadScore}</span>
                  </div>
                </div>
                {lead.remarks && (
                  <div className="col-span-2">
                    <p className="text-xs text-gray-400 uppercase font-semibold mb-1">Remarks</p>
                    <p className="text-gray-700 text-sm">{lead.remarks}</p>
                  </div>
                )}
              </div>
            </div>

            {/* Edit form */}
            {editing && (
              <div className="bg-white rounded-xl border border-blue-200 p-5 shadow-sm">
                <h2 className="text-base font-semibold mb-4">Edit Details</h2>
                <div className="space-y-4">
                  {/* Name & Company — restricted to ADMIN / SUPER_ADMIN / BACKEND_TEAM only */}
                  {currentUser && ['SUPER_ADMIN', 'ADMIN', 'BACKEND_TEAM'].includes(currentUser.role) && (
                    <>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                        <div>
                          <label className="block text-sm font-medium mb-1">Name *</label>
                          <input type="text" value={editData.name}
                            onChange={e => setEditData({ ...editData, name: e.target.value })}
                            required className="w-full border rounded-lg px-3 py-2 text-sm" />
                        </div>
                        <div>
                          <label className="block text-sm font-medium mb-1">Company *</label>
                          <CustomerAutocomplete
                            value={editData.company}
                            onChange={v => setEditData(d => ({ ...d, company: v }))}
                            onSelectCustomer={c => {
                              // Same rule as the create form: fill only what is
                              // still blank, so an edit already in progress is
                              // never silently overwritten.
                              const p = primaryContact(c);
                              setEditData(d => ({
                                ...d,
                                company: c.companyName,
                                email: d.email || p.email || '',
                                phone: d.phone || p.phone || '',
                              }));
                            }}
                            required
                            inputClassName="border rounded-lg px-3 py-2 text-sm"
                          />
                        </div>
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                        <div>
                          <label className="block text-sm font-medium mb-1">Email</label>
                          <input type="email" value={editData.email}
                            onChange={e => setEditData({ ...editData, email: e.target.value })}
                            className="w-full border rounded-lg px-3 py-2 text-sm" />
                        </div>
                        <div>
                          <label className="block text-sm font-medium mb-1">Phone</label>
                          <input type="tel" value={editData.phone}
                            onChange={e => setEditData({ ...editData, phone: e.target.value })}
                            className="w-full border rounded-lg px-3 py-2 text-sm" />
                        </div>
                      </div>
                    </>
                  )}
                  <div>
                    <label className="block text-sm font-medium mb-1">Qualification Notes</label>
                    <textarea value={editData.qualificationNotes}
                      onChange={e => setEditData({ ...editData, qualificationNotes: e.target.value })}
                      placeholder="Budget, Authority, Need, Timeline…"
                      className="w-full h-20 border rounded-lg px-3 py-2 text-sm" />
                  </div>
                  <div>
                    <label className="block text-sm font-medium mb-1">Address</label>
                    <input type="text" value={editData.address}
                      onChange={e => setEditData({ ...editData, address: e.target.value })}
                      placeholder="Full address" className="w-full border rounded-lg px-3 py-2 text-sm" />
                  </div>
                  <div>
                    <label className="block text-sm font-medium mb-1">Expected Closure Date</label>
                    <input type="date" value={editData.expectedClosureDate}
                      onChange={e => setEditData({ ...editData, expectedClosureDate: e.target.value })}
                      className="w-full border rounded-lg px-3 py-2 text-sm" />
                  </div>
                  <div>
                    <label className="block text-sm font-medium mb-1">Remarks</label>
                    <textarea value={editData.remarks}
                      onChange={e => setEditData({ ...editData, remarks: e.target.value })}
                      className="w-full h-16 border rounded-lg px-3 py-2 text-sm" />
                  </div>
                  <button onClick={handleUpdate}
                    className="w-full py-2 bg-blue-600 text-white rounded-lg font-medium text-sm hover:bg-blue-700">
                    Save Changes
                  </button>
                </div>
              </div>
            )}

            {/* Qualification Notes (view) */}
            {!editing && lead.qualificationNotes && (
              <div className="bg-white rounded-xl border p-5 shadow-sm">
                <h2 className="text-base font-semibold mb-2">Qualification Notes</h2>
                <p className="text-gray-700 text-sm">{lead.qualificationNotes}</p>
              </div>
            )}

            {/* Quotations */}
            <QuotationsSection leadId={lead.id} lead={lead} canEdit={canEdit} currentUser={currentUser} />

            {/* Follow-ups */}
            <div className="bg-white rounded-xl border p-5 shadow-sm">
              <div className="flex items-center justify-between mb-4">
                <h2 className="text-base font-semibold">Follow-up History</h2>
                <button onClick={() => setShowFollowUpModal(true)}
                  className="text-xs text-blue-600 hover:underline">+ Add</button>
              </div>
              {!lead.followUps?.length ? (
                <p className="text-sm text-gray-400 text-center py-4">No follow-ups yet</p>
              ) : (
                <div className="space-y-3">
                  {lead.followUps.map(fu => (
                    <div key={fu.id} className="flex items-start gap-3 p-3 bg-gray-50 rounded-lg">
                      <div className="w-8 h-8 bg-blue-100 rounded-full flex items-center justify-center text-blue-600 text-xs font-bold flex-shrink-0">
                        {fu.type.charAt(0)}
                      </div>
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="text-sm font-medium">{fu.type}</span>
                          <span className="text-xs text-gray-400">
                            {new Date(fu.scheduledDate).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' })}
                          </span>
                        </div>
                        {fu.notes && <p className="text-xs text-gray-500 mt-0.5">{fu.notes}</p>}
                      </div>
                      {fu.outcome && (
                        <span className="text-xs text-green-700 bg-green-50 px-2 py-0.5 rounded-full border border-green-100 flex-shrink-0">
                          {fu.outcome}
                        </span>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* Right sidebar */}
          <div className="space-y-4">

            {/* People */}
            <div className="bg-white rounded-xl border p-3.5 sm:p-5 shadow-sm">
              <div className="flex items-center justify-between gap-2 mb-3">
                <h3 className="text-sm font-semibold text-gray-600">People</h3>
                <div className="flex items-center gap-3">
                  {canManagePeople && !isClosed && (
                    <button
                      onClick={() => { setSelectedPeopleIds([]); setPeopleSearch(''); setShowAddPeopleModal(true); }}
                      className="text-xs font-semibold text-emerald-600 hover:text-emerald-700 hover:underline whitespace-nowrap"
                    >
                      + Add People
                    </button>
                  )}
                  {canEdit && !isClosed && !lead.pendingTransfer && (
                    <button
                      onClick={() => { setTransferTo(''); setTransferReason(''); setShowTransferModal(true); }}
                      className="text-xs font-semibold text-blue-600 hover:text-blue-700 hover:underline whitespace-nowrap"
                    >
                      {isAdminUser ? 'Transfer' : 'Request transfer'}
                    </button>
                  )}
                </div>
              </div>
              <div className="space-y-3">
                <div>
                  <p className="text-xs text-gray-400 uppercase mb-1">Assigned To</p>
                  {lead.assignedTo ? (
                    <div className="flex items-center gap-2">
                      <div className="w-7 h-7 bg-blue-500 rounded-full flex items-center justify-center text-white text-xs font-bold flex-shrink-0">
                        {lead.assignedTo.firstName.charAt(0)}{lead.assignedTo.lastName.charAt(0)}
                      </div>
                      <span className="text-sm font-medium">{lead.assignedTo.firstName} {lead.assignedTo.lastName}</span>
                    </div>
                  ) : (
                    <span className="text-sm text-gray-400 italic">Unassigned</span>
                  )}
                </div>

                {/* Pending transfer — the recipient gets the decision inline
                    here, which is why no separate inbox screen was needed. */}
                {lead.pendingTransfer && (
                  <div className="rounded-lg border border-amber-200 bg-amber-50 p-3">
                    <p className="text-xs font-semibold text-amber-800 flex items-center gap-1.5">
                      <span className="w-1.5 h-1.5 rounded-full bg-amber-500 animate-pulse flex-shrink-0" />
                      Transfer pending
                    </p>
                    <p className="text-xs text-amber-900 mt-1 leading-snug">
                      <span className="font-medium">
                        {lead.pendingTransfer.requestedByUser.firstName} {lead.pendingTransfer.requestedByUser.lastName}
                      </span>{' '}
                      asked to hand this lead to{' '}
                      <span className="font-medium">
                        {lead.pendingTransfer.targetUser
                          ? `${lead.pendingTransfer.targetUser.firstName} ${lead.pendingTransfer.targetUser.lastName}`
                          : 'someone'}
                      </span>.
                    </p>
                    {lead.pendingTransfer.reason && (
                      <p className="text-xs text-amber-700 mt-1 italic">“{lead.pendingTransfer.reason}”</p>
                    )}
                    {(currentUser?.id === lead.pendingTransfer.targetUser?.id || isAdminUser) &&
                      currentUser?.id !== lead.pendingTransfer.requestedByUser.id ? (
                      <div className="flex gap-2 mt-2.5">
                        <button
                          onClick={() => decidePendingTransfer(true)}
                          disabled={decidingTransfer}
                          className="flex-1 py-1.5 min-h-[32px] rounded-lg bg-green-600 text-white text-xs font-bold hover:bg-green-700 disabled:opacity-50 transition-colors"
                        >
                          {decidingTransfer ? '…' : 'Accept'}
                        </button>
                        <button
                          onClick={() => decidePendingTransfer(false)}
                          disabled={decidingTransfer}
                          className="flex-1 py-1.5 min-h-[32px] rounded-lg border border-amber-300 bg-white text-amber-800 text-xs font-semibold hover:bg-amber-100 disabled:opacity-50 transition-colors"
                        >
                          Decline
                        </button>
                      </div>
                    ) : (
                      <p className="text-[11px] text-amber-600 mt-2">
                        Waiting for{' '}
                        {lead.pendingTransfer.targetUser
                          ? `${lead.pendingTransfer.targetUser.firstName}`
                          : 'the recipient'}{' '}
                        to accept.
                      </p>
                    )}
                  </div>
                )}
                {lead.broughtBy && (
                  <div>
                    <p className="text-xs text-gray-400 uppercase mb-1">Sourced By</p>
                    <div className="flex items-center gap-2">
                      <div className="w-7 h-7 bg-green-500 rounded-full flex items-center justify-center text-white text-xs font-bold flex-shrink-0">
                        {lead.broughtBy.firstName.charAt(0)}{lead.broughtBy.lastName.charAt(0)}
                      </div>
                      <span className="text-sm font-medium">{lead.broughtBy.firstName} {lead.broughtBy.lastName}</span>
                    </div>
                  </div>
                )}

                {/* Collaborators added by the lead manager */}
                {((lead.collaborators && lead.collaborators.length > 0) || canManagePeople) && (
                  <div className="border-t border-gray-100 pt-3">
                    <div className="flex items-center justify-between mb-1.5">
                      <p className="text-xs text-gray-400 uppercase">Collaborators</p>
                      {lead.collaborators && lead.collaborators.length > 0 && (
                        <span className="text-[11px] font-semibold text-gray-400">{lead.collaborators.length}</span>
                      )}
                    </div>
                    {lead.collaborators && lead.collaborators.length > 0 ? (
                      <div className="space-y-2">
                        {lead.collaborators.map((c) => (
                          <div key={c.id} className="flex items-center justify-between gap-2">
                            <div className="flex items-center gap-2 min-w-0">
                              <div className="w-6 h-6 bg-purple-500 rounded-full flex items-center justify-center text-white text-[10px] font-bold flex-shrink-0">
                                {c.user.firstName.charAt(0)}{c.user.lastName?.charAt(0) || ''}
                              </div>
                              <div className="min-w-0">
                                <p className="text-xs font-medium text-gray-800 truncate">
                                  {c.user.firstName} {c.user.lastName}
                                </p>
                                {c.user.role && (
                                  <p className="text-[10px] text-gray-400">{c.user.role.replace(/_/g, ' ')}</p>
                                )}
                              </div>
                            </div>
                            {canManagePeople && !isClosed && (
                              <button
                                onClick={() => handleRemoveCollaborator(c.user.id)}
                                disabled={removingCollabId === c.user.id}
                                title="Remove collaborator"
                                className="text-xs text-gray-400 hover:text-red-600 px-1.5 py-0.5 rounded hover:bg-red-50 disabled:opacity-40"
                              >
                                {removingCollabId === c.user.id ? '…' : '×'}
                              </button>
                            )}
                          </div>
                        ))}
                      </div>
                    ) : (
                      <p className="text-xs text-gray-400 italic">No collaborators added yet</p>
                    )}
                  </div>
                )}

                {/* Ownership history. Collapsed behind a <details> because it
                    is reference material, not something you read on every
                    visit — and on a phone an always-open list of past owners
                    would push the panels below it off the screen. */}
                {lead.transfers && lead.transfers.length > 0 && (
                  <details className="group border-t border-gray-100 pt-3">
                    <summary className="flex items-center justify-between gap-2 cursor-pointer list-none text-xs text-gray-400 uppercase hover:text-gray-600 transition-colors">
                      <span>Transfer history ({lead.transfers.length})</span>
                      <span className="transition-transform group-open:rotate-180 text-gray-400">▾</span>
                    </summary>
                    <ol className="mt-2.5 space-y-2.5 border-l-2 border-gray-100 pl-3">
                      {lead.transfers.map(t => (
                        <li key={t.id} className="relative">
                          <span className="absolute -left-[19px] top-1.5 w-2 h-2 rounded-full bg-blue-400 ring-2 ring-white" />
                          <p className="text-xs text-gray-800 leading-snug">
                            <span className="font-medium">
                              {t.fromUser ? `${t.fromUser.firstName} ${t.fromUser.lastName}` : 'Unassigned'}
                            </span>
                            <span className="text-gray-400"> → </span>
                            <span className="font-medium">{t.toUser.firstName} {t.toUser.lastName}</span>
                          </p>
                          <p className="text-[11px] text-gray-400 mt-0.5">
                            {new Date(t.createdAt).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' })}
                            {' · '}
                            {/* "by" is who applied it: the admin who transferred
                                directly, or whoever accepted the request. */}
                            by {t.actedBy.firstName} {t.actedBy.lastName}
                            {t.viaApprovalId && ' · via request'}
                          </p>
                          {t.reason && (
                            <p className="text-[11px] text-gray-500 italic mt-0.5 break-words">“{t.reason}”</p>
                          )}
                        </li>
                      ))}
                    </ol>
                  </details>
                )}
              </div>
            </div>

            {/* Solution Profile */}
            {((lead.solutionAreas ?? []).length > 0 || (lead.oemNames ?? []).length > 0) && (
              <div className="bg-white rounded-xl border p-5 shadow-sm">
                <h3 className="text-sm font-semibold text-gray-600 mb-3">Solution Profile</h3>
                <div className="space-y-3">
                  {lead.solutionAreas && lead.solutionAreas.length > 0 && (
                    <div>
                      <p className="text-xs text-gray-400 uppercase mb-2">Solution Areas</p>
                      <div className="flex flex-wrap gap-2">
                        {lead.solutionAreas.map(areaId => {
                          const area = SOLUTION_AREAS.find(sa => sa.id === areaId);
                          return (
                            <span key={areaId} className="inline-block bg-blue-100 text-blue-800 px-2 py-1 rounded text-xs font-medium">
                              {area?.label || areaId}
                            </span>
                          );
                        })}
                      </div>
                    </div>
                  )}
                  {lead.oemNames && lead.oemNames.length > 0 && (
                    <div>
                      <p className="text-xs text-gray-400 uppercase mb-2">OEM Names</p>
                      <div className="flex flex-wrap gap-2">
                        {lead.oemNames.map((oem, i) => (
                          <span key={i} className="inline-block bg-purple-100 text-purple-800 px-2 py-1 rounded text-xs font-medium">
                            {oem}
                          </span>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* Presales Members */}
            {lead.presalesUsers && lead.presalesUsers.length > 0 && (
              <div className="bg-white rounded-xl border p-5 shadow-sm">
                <h3 className="text-sm font-semibold text-gray-600 mb-3">Presales Members</h3>
                <div className="space-y-2">
                  {lead.presalesUsers.map((user: any) => (
                    <div key={user.id} className="flex items-center gap-2 p-2 bg-gray-50 rounded">
                      <div className="w-6 h-6 bg-indigo-500 rounded-full flex items-center justify-center text-white text-xs font-bold">
                        {user.firstName.charAt(0)}{user.lastName.charAt(0)}
                      </div>
                      <span className="text-sm text-gray-700">{user.firstName} {user.lastName}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Prospect Details */}
            {lead.closureDetails && ((lead.closureDetails as any).employeeCount > 0 || (lead.closureDetails as any).industry) && (
              <div className="bg-white rounded-xl border p-5 shadow-sm">
                <div className="flex items-center justify-between mb-3">
                  <h3 className="text-sm font-semibold text-cyan-700 flex items-center gap-1.5"><StageIcon stage="PROSPECT" className="w-4 h-4 text-cyan-600" /> Prospect Information</h3>
                  {canEdit && !isClosed && lead.status === 'PROSPECT' && (
                    <button onClick={() => setShowConvertModal(true)}
                      className="text-xs px-2.5 py-1 border border-cyan-300 text-cyan-700 rounded-lg hover:bg-cyan-50 font-medium">
                      Edit
                    </button>
                  )}
                </div>
                <div className="space-y-2">
                  {(lead.closureDetails as any).employeeCount > 0 && (
                    <div>
                      <p className="text-xs text-gray-400 uppercase mb-0.5">Employees</p>
                      <p className="text-sm font-medium">{(lead.closureDetails as any).employeeCount}</p>
                    </div>
                  )}
                  {(lead.closureDetails as any).industry && (
                    <div>
                      <p className="text-xs text-gray-400 uppercase mb-0.5">Industry</p>
                      <p className="text-sm font-medium">{(lead.closureDetails as any).industry}</p>
                    </div>
                  )}
                  {(lead.closureDetails as any).annualRevenue > 0 && (
                    <div>
                      <p className="text-xs text-gray-400 uppercase mb-0.5">Company Worth</p>
                      <p className="text-sm font-medium">{((lead.closureDetails as any).annualRevenue / 10000000).toFixed(2)} Cr</p>
                    </div>
                  )}
                  {(lead.closureDetails as any).website && (
                    <div>
                      <p className="text-xs text-gray-400 uppercase mb-0.5">Website</p>
                      <p className="text-sm font-medium break-all">{(lead.closureDetails as any).website}</p>
                    </div>
                  )}
                  {(lead.closureDetails as any).budgetStatus && (
                    <div>
                      <p className="text-xs text-gray-400 uppercase mb-0.5">Budget Status</p>
                      <p className="text-sm font-medium">{(lead.closureDetails as any).budgetStatus}</p>
                    </div>
                  )}
                  {(lead.closureDetails as any).keyContacts && (
                    <div>
                      <p className="text-xs text-gray-400 uppercase mb-0.5">Key Contacts</p>
                      <p className="text-sm">{(lead.closureDetails as any).keyContacts}</p>
                    </div>
                  )}
                  {(lead.closureDetails as any).currentInfra && (
                    <div>
                      <p className="text-xs text-gray-400 uppercase mb-0.5">Current Infrastructure</p>
                      <p className="text-sm">{(lead.closureDetails as any).currentInfra}</p>
                    </div>
                  )}
                  {(lead.closureDetails as any).prospectNotes && (
                    <div>
                      <p className="text-xs text-gray-400 uppercase mb-0.5">Notes</p>
                      <p className="text-sm">{(lead.closureDetails as any).prospectNotes}</p>
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* Proposal Stage Details */}
            {lead.closureDetails && (lead.closureDetails as any).proposal && (
              <div className="bg-white rounded-xl border border-indigo-100 p-5 shadow-sm">
                <div className="flex items-center justify-between mb-3">
                  <h3 className="text-sm font-semibold text-indigo-700 flex items-center gap-1.5"><StageIcon stage="PROPOSAL" className="w-4 h-4 text-indigo-600" /> Proposal Details</h3>
                  {canEdit && !isClosed && lead.status === 'PROPOSAL' && (
                    <button onClick={() => setEditProposalModal(true)}
                      className="text-xs px-2.5 py-1 border border-indigo-300 text-indigo-700 rounded-lg hover:bg-indigo-50 font-medium">
                      Edit
                    </button>
                  )}
                </div>
                <div className="space-y-2">
                  {(lead.closureDetails as any).proposal.proposalDate && (
                    <div>
                      <p className="text-xs text-gray-400 uppercase mb-0.5">Proposal Date</p>
                      <p className="text-sm font-medium">{new Date((lead.closureDetails as any).proposal.proposalDate).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' })}</p>
                    </div>
                  )}
                  {(lead.closureDetails as any).proposal.demoDate && (
                    <div>
                      <p className="text-xs text-gray-400 uppercase mb-0.5">Demo Date</p>
                      <p className="text-sm font-medium">{new Date((lead.closureDetails as any).proposal.demoDate).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' })}</p>
                    </div>
                  )}
                  {(lead.closureDetails as any).proposal.demoLocation && (
                    <div>
                      <p className="text-xs text-gray-400 uppercase mb-0.5">Location</p>
                      <p className="text-sm font-medium">{(lead.closureDetails as any).proposal.demoLocation}</p>
                    </div>
                  )}
                  {(lead.closureDetails as any).proposal.clientAttendees && (
                    <div>
                      <p className="text-xs text-gray-400 uppercase mb-0.5">Client Attendees</p>
                      <p className="text-sm">{(lead.closureDetails as any).proposal.clientAttendees}</p>
                    </div>
                  )}
                  {(lead.closureDetails as any).proposal.topicsCovered && (
                    <div>
                      <p className="text-xs text-gray-400 uppercase mb-0.5">Topics Covered</p>
                      <p className="text-sm">{(lead.closureDetails as any).proposal.topicsCovered}</p>
                    </div>
                  )}
                  {(lead.closureDetails as any).proposal.clientFeedback && (
                    <div>
                      <p className="text-xs text-gray-400 uppercase mb-0.5">Client Feedback</p>
                      <p className="text-sm">{(lead.closureDetails as any).proposal.clientFeedback}</p>
                    </div>
                  )}
                  {(lead.closureDetails as any).proposal.nextSteps && (
                    <div>
                      <p className="text-xs text-gray-400 uppercase mb-0.5">Next Steps</p>
                      <p className="text-sm">{(lead.closureDetails as any).proposal.nextSteps}</p>
                    </div>
                  )}
                  {(lead.closureDetails as any).proposal.materialsProvided && (
                    <div>
                      <p className="text-xs text-gray-400 uppercase mb-0.5">Materials Provided</p>
                      <p className="text-sm">{(lead.closureDetails as any).proposal.materialsProvided}</p>
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* Negotiation Stage Details */}
            {lead.closureDetails && (lead.closureDetails as any).negotiation && (
              <div className="bg-white rounded-xl border border-orange-100 p-5 shadow-sm">
                <div className="flex items-center justify-between mb-3">
                  <h3 className="text-sm font-semibold text-orange-700 flex items-center gap-1.5"><StageIcon stage="NEGOTIATION" className="w-4 h-4 text-orange-600" /> Negotiation Details</h3>
                  {canEdit && !isClosed && lead.status === 'NEGOTIATION' && (
                    <button onClick={() => setEditNegotiationModal(true)}
                      className="text-xs px-2.5 py-1 border border-orange-300 text-orange-700 rounded-lg hover:bg-orange-50 font-medium">
                      Edit
                    </button>
                  )}
                </div>
                <div className="space-y-2">
                  {(lead.closureDetails as any).negotiation.quoteNumber && (
                    <div>
                      <p className="text-xs text-gray-400 uppercase mb-0.5">Quote / Proposal No.</p>
                      <p className="text-sm font-medium">{(lead.closureDetails as any).negotiation.quoteNumber}</p>
                    </div>
                  )}
                  {(lead.closureDetails as any).negotiation.quoteValue && (
                    <div>
                      <p className="text-xs text-gray-400 uppercase mb-0.5">Quote Value</p>
                      <p className="text-sm font-bold text-green-700">₹{Number((lead.closureDetails as any).negotiation.quoteValue).toLocaleString('en-IN')}</p>
                    </div>
                  )}
                  {(lead.closureDetails as any).negotiation.discount && (
                    <div>
                      <p className="text-xs text-gray-400 uppercase mb-0.5">Discount Offered</p>
                      <p className="text-sm font-medium">{(lead.closureDetails as any).negotiation.discount}%</p>
                    </div>
                  )}
                  {(lead.closureDetails as any).negotiation.paymentTerms && (
                    <div>
                      <p className="text-xs text-gray-400 uppercase mb-0.5">Payment Terms</p>
                      <p className="text-sm">{(lead.closureDetails as any).negotiation.paymentTerms}</p>
                    </div>
                  )}
                  {(lead.closureDetails as any).negotiation.deliveryTimeline && (
                    <div>
                      <p className="text-xs text-gray-400 uppercase mb-0.5">Delivery Timeline</p>
                      <p className="text-sm">{(lead.closureDetails as any).negotiation.deliveryTimeline}</p>
                    </div>
                  )}
                  {(lead.closureDetails as any).negotiation.objections && (
                    <div>
                      <p className="text-xs text-gray-400 uppercase mb-0.5">Objections &amp; Resolutions</p>
                      <p className="text-sm">{(lead.closureDetails as any).negotiation.objections}</p>
                    </div>
                  )}
                  {(lead.closureDetails as any).negotiation.competingVendors && (
                    <div>
                      <p className="text-xs text-gray-400 uppercase mb-0.5">Competing Vendors</p>
                      <p className="text-sm">{(lead.closureDetails as any).negotiation.competingVendors}</p>
                    </div>
                  )}
                  {(lead.closureDetails as any).negotiation.decisionTimeline && (
                    <div>
                      <p className="text-xs text-gray-400 uppercase mb-0.5">Client Decision Timeline</p>
                      <p className="text-sm">{(lead.closureDetails as any).negotiation.decisionTimeline}</p>
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* Closure Stage Details (shown after deal is closed WON) */}
            {lead.closureDetails && (lead.closureDetails as any).closure && (
              <div className="bg-white rounded-xl border border-green-100 p-5 shadow-sm">
                <h3 className="text-sm font-semibold text-green-700 mb-3 flex items-center gap-1.5"><LockIcon className="w-4 h-4" color="text-green-600" /> Closure Details</h3>
                <div className="space-y-2">
                  {(lead.closureDetails as any).closure.finalDealValue && (
                    <div>
                      <p className="text-xs text-gray-400 uppercase mb-0.5">Final Deal Value</p>
                      <p className="text-sm font-bold text-green-700">₹{Number((lead.closureDetails as any).closure.finalDealValue).toLocaleString('en-IN')}</p>
                    </div>
                  )}
                  {(lead.closureDetails as any).closure.contractDetails && (
                    <div>
                      <p className="text-xs text-gray-400 uppercase mb-0.5">PO / Contract Details</p>
                      <p className="text-sm font-medium">{(lead.closureDetails as any).closure.contractDetails}</p>
                    </div>
                  )}
                  {(lead.closureDetails as any).closure.paymentTermsFinal && (
                    <div>
                      <p className="text-xs text-gray-400 uppercase mb-0.5">Payment Terms (Final)</p>
                      <p className="text-sm">{(lead.closureDetails as any).closure.paymentTermsFinal}</p>
                    </div>
                  )}
                  {(lead.closureDetails as any).closure.deliveryDateFinal && (
                    <div>
                      <p className="text-xs text-gray-400 uppercase mb-0.5">Delivery Date</p>
                      <p className="text-sm font-medium">{new Date((lead.closureDetails as any).closure.deliveryDateFinal).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' })}</p>
                    </div>
                  )}
                  {(lead.closureDetails as any).closure.contractSignedDate && (
                    <div>
                      <p className="text-xs text-gray-400 uppercase mb-0.5">Contract Signed Date</p>
                      <p className="text-sm font-medium">{new Date((lead.closureDetails as any).closure.contractSignedDate).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' })}</p>
                    </div>
                  )}
                  {(lead.closureDetails as any).closure.finalTerms && (
                    <div>
                      <p className="text-xs text-gray-400 uppercase mb-0.5">Final Terms</p>
                      <p className="text-sm">{(lead.closureDetails as any).closure.finalTerms}</p>
                    </div>
                  )}
                  {(lead.closureDetails as any).closure.specialConditions && (
                    <div>
                      <p className="text-xs text-gray-400 uppercase mb-0.5">Special Conditions</p>
                      <p className="text-sm">{(lead.closureDetails as any).closure.specialConditions}</p>
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* Closure attachments (downloadable) */}
            {lead.closureDetails && Array.isArray((lead.closureDetails as any).attachments) && (lead.closureDetails as any).attachments.length > 0 && (
              <div className="bg-white rounded-xl border border-gray-200 p-5 shadow-sm">
                <h3 className="text-sm font-semibold text-gray-700 mb-3 flex items-center gap-1.5"><AttachmentIcon className="w-4 h-4" /> Attachments</h3>
                <div className="space-y-2">
                  {(lead.closureDetails as any).attachments.map((att: any) => (
                    <button
                      key={att.id}
                      onClick={() => downloadAttachment(att.id, att.filename)}
                      className="w-full flex items-center justify-between gap-3 px-3 py-2 border border-gray-200 rounded-lg hover:bg-gray-50 text-left transition-colors"
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <QuotationIcon className="w-4 h-4 flex-shrink-0" color="text-gray-400" />
                        <span className="text-sm text-gray-800 truncate">{att.filename}</span>
                      </div>
                      <span className="text-xs text-blue-600 flex-shrink-0">
                        {att.size ? `${(att.size / 1024).toFixed(0)} KB · ` : ''}Download
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            )}

            {/* Created */}
            <div className="bg-white rounded-xl border p-5 shadow-sm">
              <h3 className="text-sm font-semibold text-gray-600 mb-1">Created</h3>
              <p className="text-sm text-gray-700">
                {new Date(lead.createdAt).toLocaleDateString('en-IN', { day: '2-digit', month: 'long', year: 'numeric' })}
              </p>
            </div>

            {/* Actions */}
            <div className="space-y-2">

              {canEdit && !isClosed && (
                <button onClick={async () => {
                  if (isAdminUser) {
                    // Admins delete immediately — no approval modal needed
                    if (await confirm('This action cannot be undone.', { title: 'Permanently delete this lead?', danger: true })) {
                      setShowDeleteModal(true);
                    }
                  } else {
                    setShowDeleteModal(true);
                  }
                }}
                  className="w-full py-2 px-4 text-red-600 border border-red-200 rounded-lg text-sm font-medium hover:bg-red-50">
                  {isAdminUser ? 'Delete Lead' : 'Request Deletion'}
                </button>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* ── Modals ─────────────────────────────────────────────────────────── */}

      {showClosureModal && lead && (
        <ClosureModal
          lead={lead}
          onClose={() => setShowClosureModal(false)}
          onSubmit={handleClosureSumbit}
          closing={closureSubmitting}
        />
      )}

      {showProposalModal && lead && (
        <ProposalModal
          lead={lead}
          onClose={() => setShowProposalModal(false)}
          onSubmit={handleProposalSubmit}
          submitting={stageSubmitting}
        />
      )}

      {editProposalModal && lead && (
        <ProposalModal
          lead={lead}
          onClose={() => setEditProposalModal(false)}
          onSubmit={handleEditProposalSubmit}
          submitting={stageSubmitting}
          editMode
          initialData={(lead.closureDetails as any)?.proposal || {}}
        />
      )}

      {showNegotiationModal && lead && (
        <NegotiationModal
          lead={lead}
          onClose={() => setShowNegotiationModal(false)}
          onSubmit={handleNegotiationSubmit}
          onSkip={handleSkipNegotiation}
          submitting={stageSubmitting}
        />
      )}

      {editNegotiationModal && lead && (
        <NegotiationModal
          lead={lead}
          onClose={() => setEditNegotiationModal(false)}
          onSubmit={handleEditNegotiationSubmit}
          submitting={stageSubmitting}
          editMode
          initialData={(lead.closureDetails as any)?.negotiation || {}}
        />
      )}

      {showConvertModal && lead && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-end sm:items-center justify-center z-50 p-0 sm:p-4 animate-fade-in">
          <div className="bg-white rounded-t-2xl sm:rounded-xl w-full max-w-2xl shadow-xl max-h-[92vh] sm:max-h-[90vh] overflow-y-auto animate-slide-up sm:animate-scale-in">
            <div className="sticky top-0 bg-white border-b p-4 sm:p-6 rounded-t-2xl sm:rounded-t-xl">
              <h2 className="text-lg font-bold">Convert Suspect to Prospect</h2>
              <p className="text-sm text-gray-600 mt-1">{lead.company} • {lead.name}</p>
            </div>
            <div className="p-4 sm:p-6 space-y-4 sm:space-y-6">
              <div className="bg-cyan-50 border border-cyan-200 rounded-lg p-3 sm:p-4">
                <p className="text-sm text-cyan-800">
                  <strong>Prospect Stage:</strong> Add detailed information about solution requirements, OEM partners involved, and presales team.
                </p>
              </div>

              {/* Address */}
              <div>
                <label className="block text-sm font-medium mb-1">Address</label>
                <input
                  type="text"
                  defaultValue={lead.address || ''}
                  onChange={e => setEditData({ ...editData, address: e.target.value })}
                  placeholder="Full address of the customer"
                  className="w-full border rounded-lg px-3 py-2 text-sm"
                />
              </div>

              {/* GST Number */}
              <div>
                <label className="block text-sm font-medium mb-1">GST Number</label>
                <input
                  type="text"
                  value={editData.gstNumber || ''}
                  onChange={e => setEditData({ ...editData, gstNumber: e.target.value })}
                  placeholder="Enter GST registration number (e.g., 27AABCU9603R1Z5)"
                  className="w-full border rounded-lg px-3 py-2 text-sm"
                />
              </div>

              {/* Solution Areas */}
              <div>
                <label className="block text-sm font-medium mb-2">Solution Areas</label>
                <div className="space-y-2 max-h-48 overflow-y-auto border rounded-lg p-3">
                  {SOLUTION_AREAS.map(area => (
                    <label key={area.id} className="flex items-center gap-2 cursor-pointer">
                      <input
                        type="checkbox"
                        value={area.id}
                        checked={editData.solutionAreas?.includes(area.id) || false}
                        onChange={e => {
                          const checked = e.target.checked;
                          setEditData(prev => ({
                            ...prev,
                            solutionAreas: checked
                              ? [...(prev.solutionAreas || []), area.id]
                              : (prev.solutionAreas || []).filter(s => s !== area.id),
                          }));
                        }}
                        className="rounded"
                      />
                      <span className="text-sm text-gray-700">{area.label}</span>
                    </label>
                  ))}
                </div>
              </div>

              {/* OEM Names */}
              <div>
                <label className="block text-sm font-medium mb-2">OEM Partners Involved</label>
                <div className="space-y-3">
                  {/* Search input */}
                  <input
                    type="text"
                    placeholder="Search OEM partners..."
                    value={oemSearch}
                    onChange={e => setOemSearch(e.target.value)}
                    className="w-full border rounded-lg px-3 py-2 text-sm"
                  />

                  {/* Predefined OEM list as checkboxes */}
                  <div className="space-y-2 max-h-48 overflow-y-auto border rounded-lg p-3">
                    {OEM_LIST.filter(oem => oem.toLowerCase().includes(oemSearch.toLowerCase())).map(oem => (
                      <label key={oem} className="flex items-center gap-2 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={editData.oemNames?.includes(oem) || false}
                          onChange={e => {
                            const checked = e.target.checked;
                            setEditData(prev => ({
                              ...prev,
                              oemNames: checked
                                ? [...(prev.oemNames || []), oem]
                                : (prev.oemNames || []).filter(o => o !== oem),
                            }));
                          }}
                          className="rounded"
                        />
                        <span className="text-sm text-gray-700">{oem}</span>
                      </label>
                    ))}
                  </div>

                  {/* Custom OEM input */}
                  <div>
                    <label className="block text-xs font-medium text-gray-600 mb-1">Add Other OEM (if not in list)</label>
                    <div className="flex gap-2">
                      <input
                        type="text"
                        id="customOem"
                        placeholder="Enter custom OEM name..."
                        className="flex-1 border rounded-lg px-3 py-2 text-sm"
                      />
                      <button
                        type="button"
                        onClick={() => {
                          const input = document.getElementById('customOem') as HTMLInputElement;
                          const customOem = input?.value.trim();
                          if (!customOem) {
                            toast.warning('Please enter an OEM name');
                            return;
                          }
                          if (editData.oemNames?.includes(customOem)) {
                            toast.warning('This OEM is already added');
                            return;
                          }
                          setEditData(prev => ({
                            ...prev,
                            oemNames: [...(prev.oemNames || []), customOem],
                          }));
                          input.value = '';
                        }}
                        className="px-3 py-2 bg-blue-500 text-white rounded-lg text-sm font-medium hover:bg-blue-600"
                      >
                        + Add
                      </button>
                    </div>
                  </div>
                </div>

                {/* Selected OEMs display */}
                {editData.oemNames && editData.oemNames.length > 0 && (
                  <div className="mt-3 p-3 bg-blue-50 rounded-lg">
                    <p className="text-xs font-medium text-gray-600 mb-2">Selected OEMs:</p>
                    <div className="flex flex-wrap gap-2">
                      {editData.oemNames.map(oem => (
                        <div key={oem} className="flex items-center gap-1 bg-blue-100 text-blue-700 px-2 py-1 rounded text-xs">
                          <span>{oem}</span>
                          <button
                            type="button"
                            onClick={() => {
                              setEditData(prev => ({
                                ...prev,
                                oemNames: (prev.oemNames || []).filter(o => o !== oem),
                              }));
                            }}
                            className="ml-1 hover:text-blue-900 font-bold"
                          >
                            <CloseIcon className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>

              {/* Presales Members */}
              <div>
                <label className="block text-sm font-medium mb-2">Presales Team Members</label>
                <div className="space-y-3">
                  {/* Search input */}
                  <input
                    type="text"
                    placeholder="Search team members..."
                    value={teamSearch}
                    onChange={e => setTeamSearch(e.target.value)}
                    className="w-full border rounded-lg px-3 py-2 text-sm"
                  />

                  {/* Team members list */}
                  <div className="space-y-1 max-h-48 overflow-y-auto border rounded-lg p-3">
                    {users.filter(u => `${u.firstName} ${u.lastName}`.toLowerCase().includes(teamSearch.toLowerCase())).map(u => (
                      <label key={u.id} className="flex items-center gap-2 cursor-pointer">
                        <input
                          type="checkbox"
                          value={u.id}
                          checked={editData.presalesIds?.includes(u.id) || false}
                          onChange={e => {
                            const checked = e.target.checked;
                            setEditData(prev => ({
                              ...prev,
                              presalesIds: checked
                                ? [...(prev.presalesIds || []), u.id]
                                : (prev.presalesIds || []).filter(p => p !== u.id),
                            }));
                          }}
                          className="rounded"
                        />
                        <span className="text-sm text-gray-700">{u.firstName} {u.lastName}</span>
                      </label>
                    ))}
                  </div>
                </div>
              </div>

              {/* Expected Closure Date */}
              <div>
                <label className="block text-sm font-medium mb-1">Expected Closure Date</label>
                <input
                  type="date"
                  defaultValue={lead.expectedClosureDate ? lead.expectedClosureDate.split('T')[0] : ''}
                  onChange={e => setEditData({ ...editData, expectedClosureDate: e.target.value })}
                  className="w-full border rounded-lg px-3 py-2 text-sm"
                />
              </div>

              {/* Company Information */}
              <div className="border-t pt-4 sm:pt-6">
                <h4 className="text-sm font-semibold text-gray-800 mb-3 sm:mb-4">Company Information</h4>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label className="block text-sm font-medium mb-1">No. of Employees</label>
                    <input
                      type="number"
                      min="0"
                      placeholder="e.g. 500"
                      onChange={e => setEditData({ ...editData, employeeCount: parseInt(e.target.value) || 0 })}
                      className="w-full border rounded-lg px-3 py-2 text-sm"
                    />
                  </div>
                  <div>
                    <label className="block text-sm font-medium mb-1">Industry</label>
                    <input
                      type="text"
                      placeholder="e.g. IT, Manufacturing, Finance"
                      onChange={e => setEditData({ ...editData, industry: e.target.value })}
                      className="w-full border rounded-lg px-3 py-2 text-sm"
                    />
                  </div>
                  <div>
                    <label className="block text-sm font-medium mb-1">Total Company Worth (Cr)</label>
                    <input
                      type="number"
                      min="0"
                      step="0.01"
                      placeholder="e.g. 10.5"
                      onChange={e => setEditData({ ...editData, annualRevenue: (parseFloat(e.target.value) || 0) * 10000000 })}
                      className="w-full border rounded-lg px-3 py-2 text-sm"
                    />
                  </div>
                  <div>
                    <label className="block text-sm font-medium mb-1">Year Established</label>
                    <input
                      type="number"
                      min="1900"
                      max={new Date().getFullYear()}
                      placeholder="e.g. 2010"
                      onChange={e => setEditData({ ...editData, yearEstablished: parseInt(e.target.value) || 0 })}
                      className="w-full border rounded-lg px-3 py-2 text-sm"
                    />
                  </div>
                </div>
                <div className="mt-4">
                  <label className="block text-sm font-medium mb-1">Website</label>
                  <input
                    type="url"
                    placeholder="e.g. https://company.com"
                    onChange={e => setEditData({ ...editData, website: e.target.value })}
                    className="w-full border rounded-lg px-3 py-2 text-sm"
                  />
                </div>
              </div>

              {/* Other Attributes */}
              <div className="border-t pt-6">
                <h4 className="text-sm font-semibold text-gray-800 mb-4">Additional Attributes</h4>
                <div className="space-y-3">
                  <div>
                    <label className="block text-sm font-medium mb-1">Key Contacts</label>
                    <textarea
                      placeholder="e.g. CEO: John Doe, CTO: Jane Smith"
                      rows={2}
                      onChange={e => setEditData({ ...editData, keyContacts: e.target.value })}
                      className="w-full border rounded-lg px-3 py-2 text-sm"
                    />
                  </div>
                  <div>
                    <label className="block text-sm font-medium mb-1">Current IT Infrastructure</label>
                    <textarea
                      placeholder="e.g. AWS, Dell servers, Cisco networking"
                      rows={2}
                      onChange={e => setEditData({ ...editData, currentInfra: e.target.value })}
                      className="w-full border rounded-lg px-3 py-2 text-sm"
                    />
                  </div>
                  <div>
                    <label className="block text-sm font-medium mb-1">Budget Approval Status</label>
                    <select
                      onChange={e => setEditData({ ...editData, budgetStatus: e.target.value })}
                      className="w-full border rounded-lg px-3 py-2 text-sm"
                    >
                      <option value="">Select status...</option>
                      <option value="Not Allocated">Not Allocated</option>
                      <option value="Under Review">Under Review</option>
                      <option value="Approved">Approved</option>
                      <option value="In Use">In Use</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-sm font-medium mb-1">Any other notes</label>
                    <textarea
                      placeholder="Any additional information about the prospect..."
                      rows={3}
                      onChange={e => setEditData({ ...editData, prospectNotes: e.target.value })}
                      className="w-full border rounded-lg px-3 py-2 text-sm"
                    />
                  </div>
                </div>
              </div>

              {/* Actions */}
              <div className="flex gap-3 pt-4 border-t">
                <button
                  onClick={() => setShowConvertModal(false)}
                  disabled={converting}
                  className="flex-1 py-2.5 border border-gray-300 text-gray-700 rounded-lg text-sm font-medium hover:bg-gray-50 disabled:opacity-50"
                >
                  Cancel
                </button>
                <button
                  onClick={handleConvertToProspect}
                  disabled={converting}
                  className="flex-1 py-2.5 bg-cyan-600 text-white rounded-lg text-sm font-semibold hover:bg-cyan-700 disabled:opacity-50"
                >
                  {converting ? 'Converting…' : 'Convert to Prospect'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {showTransferModal && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-end sm:items-center justify-center z-50 p-0 sm:p-4 animate-fade-in">
          <div className="bg-white rounded-t-2xl sm:rounded-xl p-4 sm:p-6 w-full max-w-md shadow-xl max-h-[92vh] sm:max-h-[85vh] overflow-y-auto animate-slide-up sm:animate-scale-in">
            <h2 className="text-lg font-bold mb-1">
              {isAdminUser ? 'Transfer this lead' : 'Request a transfer'}
            </h2>
            <p className="text-sm text-gray-500 mb-4">
              {isAdminUser
                ? 'Ownership moves immediately, and both people are notified.'
                : 'They will be asked to accept before ownership moves.'}
            </p>

            <div className="space-y-4">
              <div>
                <label className="block text-sm font-medium mb-1">Transfer to *</label>
                <select
                  value={transferTo}
                  onChange={e => setTransferTo(e.target.value)}
                  className="w-full border rounded-lg px-3 py-2 text-sm"
                >
                  <option value="">Select a person…</option>
                  {/* The current owner is filtered out — "transfer to whoever
                      already has it" is not a real option, and the API rejects
                      it anyway. */}
                  {users
                    .filter(u => u.id !== lead.assignedTo?.id)
                    .map(u => (
                      <option key={u.id} value={u.id}>
                        {u.firstName} {u.lastName}{u.role ? ` · ${u.role.replace(/_/g, ' ')}` : ''}
                      </option>
                    ))}
                </select>
              </div>

              <div>
                <label className="block text-sm font-medium mb-1">
                  Reason {isAdminUser ? <span className="text-gray-400 font-normal">(optional)</span> : ''}
                </label>
                <textarea
                  value={transferReason}
                  onChange={e => setTransferReason(e.target.value)}
                  rows={3}
                  placeholder="Why is this moving? e.g. territory change, workload, leaving the team…"
                  className="w-full border rounded-lg px-3 py-2 text-sm"
                />
                <p className="text-xs text-gray-400 mt-1">Shown in this lead&apos;s transfer history.</p>
              </div>
            </div>

            <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2 mt-5">
              <button
                onClick={() => setShowTransferModal(false)}
                disabled={transferring}
                className="w-full sm:w-auto px-4 py-2.5 border border-gray-300 text-gray-700 rounded-lg text-sm font-medium hover:bg-gray-50 disabled:opacity-50 whitespace-nowrap"
              >
                Cancel
              </button>
              <button
                onClick={handleTransfer}
                disabled={transferring || !transferTo}
                className="w-full sm:w-auto px-4 py-2.5 bg-blue-600 text-white rounded-lg text-sm font-semibold hover:bg-blue-700 disabled:opacity-50 whitespace-nowrap"
              >
                {transferring ? 'Working…' : isAdminUser ? 'Transfer lead' : 'Send request'}
              </button>
            </div>
          </div>
        </div>
      )}

      {showFollowUpModal && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-end sm:items-center justify-center z-50 p-0 sm:p-4 animate-fade-in">
          <div className="bg-white rounded-t-2xl sm:rounded-xl p-4 sm:p-6 w-full max-w-md shadow-xl max-h-[92vh] sm:max-h-[85vh] overflow-y-auto animate-slide-up sm:animate-scale-in">
            <h2 className="text-lg font-bold mb-4">Add Follow-up</h2>
            <div className="space-y-4">
              <div>
                <label className="block text-sm font-medium mb-1">Type</label>
                <select value={followUpForm.type} onChange={e => setFollowUpForm({ ...followUpForm, type: e.target.value })}
                  className="w-full border rounded-lg px-3 py-2 text-sm">
                  {FOLLOWUP_TYPES.map(t => <option key={t}>{t}</option>)}
                </select>
              </div>
              <div>
                <label className="block text-sm font-medium mb-1">Date <span className="text-red-500">*</span></label>
                <input type="datetime-local" value={followUpForm.scheduledDate}
                  onChange={e => setFollowUpForm({ ...followUpForm, scheduledDate: e.target.value })}
                  className="w-full border rounded-lg px-3 py-2 text-sm" />
              </div>
              <div>
                <label className="block text-sm font-medium mb-1">Notes</label>
                <textarea value={followUpForm.notes} onChange={e => setFollowUpForm({ ...followUpForm, notes: e.target.value })}
                  className="w-full border rounded-lg px-3 py-2 text-sm h-20" />
              </div>
              <div>
                <label className="block text-sm font-medium mb-1">Outcome</label>
                <input type="text" value={followUpForm.outcome}
                  onChange={e => setFollowUpForm({ ...followUpForm, outcome: e.target.value })}
                  placeholder="e.g. Interested, Call back" className="w-full border rounded-lg px-3 py-2 text-sm" />
              </div>
            </div>
            <div className="flex gap-3 mt-5">
              <button onClick={() => setShowFollowUpModal(false)} disabled={savingFollowUp}
                className="flex-1 py-2 border rounded-lg text-sm">Cancel</button>
              <button onClick={handleAddFollowUp} disabled={savingFollowUp}
                className="flex-1 py-2 bg-blue-600 text-white rounded-lg text-sm disabled:opacity-50">
                {savingFollowUp ? 'Saving…' : 'Add'}
              </button>
            </div>
          </div>
        </div>
      )}

      {showReopenModal && !isAdminUser && (
        <div className="fixed inset-0 bg-black/50 flex items-end sm:items-center justify-center z-50 p-0 sm:p-4 animate-fade-in">
          <div className="bg-white rounded-t-2xl sm:rounded-2xl p-4 sm:p-6 w-full max-w-sm shadow-xl max-h-[92vh] sm:max-h-[85vh] overflow-y-auto animate-slide-up sm:animate-scale-in">
            <h2 className="text-lg font-bold text-amber-600 mb-1">Request Re-open</h2>
            <p className="text-sm text-gray-500 mb-4">
              This lead is closed. Submit a reason — an admin will review and re-open it if approved.
            </p>
            <textarea
              value={reopenReason}
              onChange={e => setReopenReason(e.target.value)}
              placeholder="Why should this lead be re-opened?"
              className="w-full border rounded-lg px-3 py-2 text-sm h-24 mb-4 focus:outline-none focus:ring-2 focus:ring-amber-200"
            />
            <div className="flex gap-3">
              <button onClick={() => { setShowReopenModal(false); setReopenReason(''); }}
                disabled={requestingReopen}
                className="flex-1 py-2 border border-gray-300 text-gray-700 rounded-lg text-sm font-medium hover:bg-gray-50">
                Cancel
              </button>
              <button onClick={handleReopenRequest} disabled={requestingReopen || !reopenReason.trim()}
                className="flex-1 py-2 bg-amber-600 text-white rounded-lg text-sm font-semibold hover:bg-amber-700 disabled:opacity-50">
                {requestingReopen ? 'Submitting…' : 'Submit Request'}
              </button>
            </div>
          </div>
        </div>
      )}

      {showDeleteModal && (
        <div className="fixed inset-0 bg-black bg-opacity-50 flex items-end sm:items-center justify-center z-50 p-0 sm:p-4 animate-fade-in">
          <div className="bg-white rounded-t-2xl sm:rounded-xl p-4 sm:p-6 w-full max-w-sm shadow-xl max-h-[92vh] sm:max-h-[85vh] overflow-y-auto animate-slide-up sm:animate-scale-in">
            <h2 className="text-lg font-bold mb-3 text-red-600">
              {isAdminUser ? 'Delete Lead' : 'Request Lead Deletion'}
            </h2>
            {isAdminUser ? (
              <p className="text-sm text-gray-600 mb-3">
                You are about to permanently delete this lead. This action cannot be undone.
              </p>
            ) : (
              <>
                <p className="text-sm text-gray-600 mb-3">Provide a reason for deletion. An admin will review and approve this request.</p>
                <textarea
                  value={deleteReason}
                  onChange={e => setDeleteReason(e.target.value)}
                  placeholder="Reason for deletion (required)…"
                  className="w-full border rounded-lg px-3 py-2 text-sm h-24 mb-4 resize-none"
                />
              </>
            )}
            <div className="flex gap-3 mt-2">
              <button
                onClick={() => { setShowDeleteModal(false); setDeleteReason(''); }}
                className="flex-1 py-2 border rounded-lg text-sm hover:bg-gray-50"
              >
                Cancel
              </button>
              <button
                onClick={handleDeleteRequest}
                disabled={deleting || (!isAdminUser && !deleteReason.trim())}
                className="flex-1 py-2 bg-red-600 text-white rounded-lg text-sm disabled:opacity-50 hover:bg-red-700"
              >
                {deleting ? (isAdminUser ? 'Deleting…' : 'Submitting…') : (isAdminUser ? 'Delete' : 'Submit for Approval')}
              </button>
            </div>
          </div>
        </div>
      )}

      {showAddPeopleModal && (
        <div className="fixed inset-0 bg-black/50 flex items-end sm:items-center justify-center z-50 p-0 sm:p-4 animate-fade-in">
          <div className="bg-white rounded-t-2xl sm:rounded-2xl p-4 sm:p-6 w-full max-w-md shadow-xl max-h-[90vh] flex flex-col animate-slide-up sm:animate-scale-in">
            <h2 className="text-lg font-bold text-gray-900 mb-1">Add People to Lead</h2>
            <p className="text-xs text-gray-500 mb-3">
              Added team members can view this lead, log follow-ups, and create quotations. Their work and quotes will reflect in reports.
            </p>
            <input
              type="text"
              value={peopleSearch}
              onChange={(e) => setPeopleSearch(e.target.value)}
              placeholder="Search team members…"
              className="w-full border border-gray-200 rounded-lg px-3 py-2 text-sm mb-3 focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
            <div className="flex-1 overflow-y-auto border border-gray-100 rounded-lg divide-y divide-gray-100 max-h-60">
              {users
                .filter((u) => {
                  if (u.id === lead?.assignedTo?.id) return false;
                  if (lead?.collaborators?.some((c) => c.user.id === u.id)) return false;
                  if (!peopleSearch.trim()) return true;
                  const q = peopleSearch.toLowerCase();
                  return `${u.firstName} ${u.lastName}`.toLowerCase().includes(q) || (u.role || '').toLowerCase().includes(q);
                })
                .map((u) => {
                  const checked = selectedPeopleIds.includes(u.id);
                  return (
                    <label key={u.id} className="flex items-center gap-3 px-3 py-2.5 hover:bg-gray-50 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={(e) => {
                          setSelectedPeopleIds((prev) =>
                            e.target.checked ? [...prev, u.id] : prev.filter((x) => x !== u.id)
                          );
                        }}
                        className="w-4 h-4 accent-blue-600 rounded"
                      />
                      <div className="w-7 h-7 bg-blue-100 text-blue-700 rounded-full flex items-center justify-center text-xs font-bold flex-shrink-0">
                        {u.firstName.charAt(0)}{u.lastName?.charAt(0) || ''}
                      </div>
                      <div className="min-w-0 flex-1">
                        <p className="text-sm font-medium text-gray-800 truncate">{u.firstName} {u.lastName}</p>
                        {u.role && <p className="text-[11px] text-gray-400">{u.role.replace(/_/g, ' ')}</p>}
                      </div>
                    </label>
                  );
                })}
            </div>
            <div className="flex gap-3 mt-4">
              <button
                onClick={() => { setShowAddPeopleModal(false); setSelectedPeopleIds([]); }}
                disabled={addingPeople}
                className="flex-1 py-2 border border-gray-300 text-gray-700 rounded-lg text-sm font-medium hover:bg-gray-50"
              >
                Cancel
              </button>
              <button
                onClick={handleAddPeople}
                disabled={addingPeople || selectedPeopleIds.length === 0}
                className="flex-1 py-2 bg-blue-600 text-white rounded-lg text-sm font-semibold hover:bg-blue-700 disabled:opacity-50"
              >
                {addingPeople ? 'Adding…' : `Add${selectedPeopleIds.length > 0 ? ` (${selectedPeopleIds.length})` : ''}`}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
