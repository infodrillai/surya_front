import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Alert,
  Box,
  Button,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Divider,
  FormControl,
  Grid,
  IconButton,
  InputAdornment,
  InputLabel,
  MenuItem,
  Paper,
  Select,
  Stack,
  Tab,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TablePagination,
  TableRow,
  Tabs,
  TextField,
  Tooltip,
  Typography,
} from '@mui/material';
import RefreshRoundedIcon from '@mui/icons-material/RefreshRounded';
import CloseRoundedIcon from '@mui/icons-material/CloseRounded';
import SearchRoundedIcon from '@mui/icons-material/SearchRounded';
import RestartAltRoundedIcon from '@mui/icons-material/RestartAltRounded';
import LocalShippingOutlinedIcon from '@mui/icons-material/LocalShippingOutlined';
import MoveToInboxOutlinedIcon from '@mui/icons-material/MoveToInboxOutlined';
import CheckCircleOutlineRoundedIcon from '@mui/icons-material/CheckCircleOutlineRounded';
import CancelOutlinedIcon from '@mui/icons-material/CancelOutlined';
import HourglassEmptyRoundedIcon from '@mui/icons-material/HourglassEmptyRounded';
import FormatListBulletedRoundedIcon from '@mui/icons-material/FormatListBulletedRounded';
import EditIcon from '@mui/icons-material/Edit';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { call, insertDoc, updateDoc } from '../../api/client';
import { useUiStore } from '../../stores/uiStore';
import { useMasters } from '../../hooks/useMasters';
// Autocomplete for searchable master fields
import Autocomplete from '@mui/material/Autocomplete';

// ─── helpers ────────────────────────────────────────────────────────────────
const fmt = (n) => {
  const v = Number(n) || 0;
  if (v === 0) return '0';
  return v % 1 === 0 ? v.toString() : parseFloat(v.toFixed(2)).toString();
};
const fmtDate = (d) => {
  if (!d) return '—';
  const parts = String(d).split('-');
  if (parts.length !== 3) return d;
  return `${parts[2]}-${parts[1]}-${parts[0]}`;
};
const today = () => new Date().toISOString().split('T')[0];

const STATUSES = ['Dispatched', 'Partially Received', 'Completed', 'Cancelled'];
const STATUS_COLOR = {
  Dispatched: '#f59e0b',
  'Partially Received': '#3b82f6',
  Completed: '#22c55e',
  Cancelled: '#ef4444',
};
const STATUS_BG = {
  Dispatched: '#fef3c7',
  'Partially Received': '#eff6ff',
  Completed: '#f0fdf4',
  Cancelled: '#fef2f2',
};

// ─── Stat card (matches CNC page style) ─────────────────────────────────────
function StatCard({ label, value, icon: Icon, color, subtitle }) {
  return (
    <Paper variant="outlined" sx={{
      p: 2, borderRadius: '12px', bgcolor: '#fff', flex: 1, minWidth: 130,
      display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between',
      boxShadow: '0 1px 4px rgba(0,0,0,0.06)',
    }}>
      <Box>
        <Typography variant="caption" sx={{ color: 'text.secondary', fontWeight: 600, textTransform: 'uppercase', letterSpacing: 0.5 }}>
          {label}
        </Typography>
        <Typography variant="h5" sx={{ fontWeight: 700, mt: 0.5, color: '#0f172a' }}>
          {value}
        </Typography>
        {subtitle && <Typography variant="caption" color="text.secondary">{subtitle}</Typography>}
      </Box>
      <Box sx={{ p: 1.25, borderRadius: '10px', bgcolor: `${color}20`, color, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
        <Icon sx={{ fontSize: 22 }} />
      </Box>
    </Paper>
  );
}

// ─── Status chip ─────────────────────────────────────────────────────────────
function StatusChip({ value }) {
  if (!value) return '—';
  return (
    <Box sx={{
      display: 'inline-block', px: 1, py: 0.25, borderRadius: '6px',
      bgcolor: STATUS_BG[value] || '#f1f5f9', color: STATUS_COLOR[value] || '#64748b',
      fontSize: '0.72rem', fontWeight: 700, whiteSpace: 'nowrap',
    }}>
      {value}
    </Box>
  );
}

// ─── Type badge ───────────────────────────────────────────────────────────────
function TypeBadge({ type }) {
  const isInward = type === 'Inward';
  return (
    <Box sx={{
      display: 'inline-flex', alignItems: 'center', gap: 0.5,
      px: 1, py: 0.25, borderRadius: '6px', fontSize: '0.72rem', fontWeight: 700,
      bgcolor: isInward ? '#f0fdf4' : '#eff6ff', color: isInward ? '#16a34a' : '#2563eb',
    }}>
      {isInward ? <MoveToInboxOutlinedIcon sx={{ fontSize: 12 }} /> : <LocalShippingOutlinedIcon sx={{ fontSize: 12 }} />}
      {type || 'Outward'}
    </Box>
  );
}

// ─── Cell: number ─────────────────────────────────────────────────────────────
const NumCell = ({ v }) => (
  <Box sx={{ fontVariantNumeric: 'tabular-nums', textAlign: 'right' }}>
    {v != null && Number(v) !== 0 ? fmt(v) : <Box component="span" sx={{ color: 'text.disabled' }}>—</Box>}
  </Box>
);

// ─── Autocomplete field for master data ──────────────────────────────────────
function MasterAC({ label, value, onChange, options = [], required, error, helperText, disabled, getLabel }) {
  const opts = options.map((o) => (typeof o === 'string' ? o : o.name));
  return (
    <Autocomplete
      size="small"
      fullWidth
      disabled={disabled}
      options={opts}
      value={value || null}
      onChange={(_, v) => onChange(v || '')}
      getOptionLabel={getLabel ? (o) => getLabel(o, options) : (o) => o}
      renderInput={(params) => (
        <TextField
          {...params}
          label={label}
          required={required}
          error={error}
          helperText={helperText}
        />
      )}
    />
  );
}

// ─── Outward Dialog ───────────────────────────────────────────────────────────
function OutwardDialog({ open, onClose, doc, vendors, products, uoms, processes, employees }) {
  const notify = useUiStore((s) => s.notify);
  const qc = useQueryClient();
  const isNew = !doc?.name;
  const [form, setForm] = useState({});
  const [errors, setErrors] = useState({});

  useEffect(() => {
    if (open) {
      setForm(isNew ? { entry_type: 'Outward', outward_date: today(), uom: 'PCS' } : { ...doc, entry_type: 'Outward' });
      setErrors({});
    }
  }, [open, doc, isNew]);

  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: typeof e === 'string' ? e : e.target.value }));
  const setVal = (k) => (v) => setForm((f) => ({ ...f, [k]: v || '' }));

  const validate = () => {
    const e = {};
    if (!form.job_reference) e.job_reference = 'Required';
    if (!form.product) e.product = 'Required';
    if (!form.vendor) e.vendor = 'Required';
    if (!form.outward_date) e.outward_date = 'Required';
    if (!form.sent_qty || Number(form.sent_qty) <= 0) e.sent_qty = 'Must be > 0';
    setErrors(e);
    return !Object.keys(e).length;
  };

  const save = useMutation({
    mutationFn: () => {
      const p = { ...form, entry_type: 'Outward', sent_qty: Number(form.sent_qty) || 0, uom: form.uom || 'PCS' };
      return isNew ? insertDoc('External Grinding Log', p) : updateDoc('External Grinding Log', doc.name, p);
    },
    onSuccess: async () => { await qc.invalidateQueries({ queryKey: ['ext-grinding'] }); notify(isNew ? 'Outward created' : 'Outward saved'); onClose(); },
    onError: (e) => notify(e.message, 'error'),
  });

  const handleSave = () => { if (!validate()) { notify('Fix highlighted fields', 'warning'); return; } save.mutate(); };

  const field = (label, name, type = 'text', extra = {}) => (
    <TextField label={label} type={type} value={form[name] || ''} onChange={set(name)}
      fullWidth size="small" error={!!errors[name]} helperText={errors[name]}
      InputLabelProps={type === 'date' ? { shrink: true } : undefined}
      inputProps={type === 'number' ? { min: 0, step: 'any' } : undefined}
      {...extra} />
  );

  const sel = (label, name, options, req) => (
    <FormControl fullWidth size="small" required={req} error={!!errors[name]}>
      <InputLabel>{label}</InputLabel>
      <Select value={form[name] || ''} onChange={set(name)} label={label}>
        <MenuItem value=""><em>— Select —</em></MenuItem>
        {options.map((o) => <MenuItem key={o} value={o}>{o}</MenuItem>)}
      </Select>
      {errors[name] && <Typography variant="caption" color="error" sx={{ mt: 0.25, ml: 1.5 }}>{errors[name]}</Typography>}
    </FormControl>
  );

  return (
    <Dialog open={open} onClose={save.isPending ? undefined : onClose} fullWidth maxWidth="sm">
      <DialogTitle sx={{ display: 'flex', alignItems: 'center', gap: 1.5, pb: 1.5 }}>
        <Box sx={{ p: 0.75, borderRadius: '8px', bgcolor: '#eff6ff', color: '#2563eb', display: 'flex' }}>
          <LocalShippingOutlinedIcon fontSize="small" />
        </Box>
        <Box flex={1}>
          <Typography fontWeight={700}>{isNew ? 'New Outward Entry' : 'Edit Outward Entry'}</Typography>
          {!isNew && <Typography variant="caption" color="text.secondary">{doc?.name}</Typography>}
        </Box>
        <IconButton size="small" onClick={onClose} disabled={save.isPending}><CloseRoundedIcon fontSize="small" /></IconButton>
      </DialogTitle>
      <Divider />
      <DialogContent sx={{ pt: 2.5 }}>
        <Grid container spacing={2}>
          <Grid item xs={12} sm={8}>{field('Job / Batch Reference *', 'job_reference')}</Grid>
          <Grid item xs={12} sm={4}>{field('Batch Number', 'batch_no')}</Grid>
          <Grid item xs={12} sm={6}>
            <MasterAC label="Product *" value={form.product} onChange={setVal('product')}
              options={products} required error={!!errors.product} helperText={errors.product} />
          </Grid>
          <Grid item xs={12} sm={6}>
            <MasterAC label="Vendor *" value={form.vendor} onChange={setVal('vendor')}
              options={vendors} required error={!!errors.vendor} helperText={errors.vendor} />
          </Grid>
          <Grid item xs={12} sm={5}>{field('Dispatch Date *', 'outward_date', 'date')}</Grid>
          <Grid item xs={6} sm={4}>{field('Sent Quantity *', 'sent_qty', 'number')}</Grid>
          <Grid item xs={6} sm={3}>{sel('UOM', 'uom', uoms.length ? uoms : ['PCS', 'NOS', 'KG'])}</Grid>
          <Grid item xs={12} sm={6}>{field('Challan / DC No.', 'challan_no')}</Grid>
          <Grid item xs={12} sm={6}>
            <MasterAC label="Process / Operation" value={form.process} onChange={setVal('process')} options={processes} />
          </Grid>
          <Grid item xs={12} sm={6}>
            <MasterAC label="Employee / Operator" value={form.employee} onChange={setVal('employee')}
              options={employees} getLabel={(o, opts) => { const r = opts.find((x) => (x.name || x) === o); return r?.label || r?.employee_name || 'Unknown employee'; }} />
          </Grid>
          <Grid item xs={12}>{field('Remarks', 'remarks', 'text', { multiline: true, rows: 2 })}</Grid>
        </Grid>
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2.5, gap: 1 }}>
        <Button onClick={onClose} disabled={save.isPending} variant="outlined" size="small">Cancel</Button>
        <Button onClick={handleSave} disabled={save.isPending} variant="contained" size="small"
          startIcon={save.isPending ? <CircularProgress size={14} color="inherit" /> : <LocalShippingOutlinedIcon fontSize="small" />}>
          {isNew ? 'Create Outward' : 'Save'}
        </Button>
      </DialogActions>
    </Dialog>
  );
}

// ─── Inward Dialog ───────────────────────────────────────────────────────────
function InwardDialog({ open, onClose, doc, activeOutwards, processes, employees }) {
  const notify = useUiStore((s) => s.notify);
  const qc = useQueryClient();
  const isNew = !doc?.name;
  const [form, setForm] = useState({});
  const [errors, setErrors] = useState({});
  const [outwardDetails, setOutwardDetails] = useState(null);
  const [loadingOW, setLoadingOW] = useState(false);

  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: typeof e === 'string' ? e : e.target.value }));
  const setVal = (k) => (v) => setForm((f) => ({ ...f, [k]: v || '' }));

  const fetchOW = useCallback(async (name) => {
    if (!name) { setOutwardDetails(null); return; }
    setLoadingOW(true);
    try {
      const d = await call('clssurya.api.get_outward_dispatch_details', { outward_name: name }, { get: true });
      setOutwardDetails(d);
      setForm((f) => ({
        ...f, outward_entry: name,
        job_reference: d.job_reference || f.job_reference || '',
        product: d.product || '', vendor: d.vendor || '',
        uom: d.uom || 'PCS', process: d.process || '', batch_no: d.batch_no || '',
        employee: d.employee || '', shift: d.shift || '',
      }));
    } catch (e) { notify(e.message || 'Could not load outward details', 'error'); }
    finally { setLoadingOW(false); }
  }, [notify]);

  useEffect(() => {
    if (open) {
      const init = isNew ? { entry_type: 'Inward', inward_date: today() } : { ...doc, entry_type: 'Inward' };
      setForm(init);
      setErrors({});
      setOutwardDetails(null);
      if (init.outward_entry) fetchOW(init.outward_entry);
    }
  }, [open, doc, isNew, fetchOW]);

  const validate = () => {
    const e = {};
    if (!form.outward_entry) e.outward_entry = 'Required';
    if (!form.inward_date) e.inward_date = 'Required';
    const recv = Number(form.received_qty) || 0;
    if (recv <= 0) e.received_qty = 'Must be > 0';
    const acc = Number(form.accepted_qty) || 0;
    const rej = Number(form.rejected_qty) || 0;
    if (acc + rej > recv + 1e-9) e.accepted_qty = `Sum (${acc + rej}) exceeds Received (${recv})`;
    if (rej > 0 && !form.rejection_reason) e.rejection_reason = 'Required when rejected > 0';
    if (outwardDetails && recv > (outwardDetails.available_qty + 1e-9))
      e.received_qty = `Exceeds available (${fmt(outwardDetails.available_qty)})`;
    setErrors(e);
    return !Object.keys(e).length;
  };

  const save = useMutation({
    mutationFn: () => {
      const p = {
        ...form, entry_type: 'Inward',
        received_qty: Number(form.received_qty) || 0,
        returned_qty: Number(form.received_qty) || 0,
        accepted_qty: Number(form.accepted_qty) || 0,
        rejected_qty: Number(form.rejected_qty) || 0,
      };
      return isNew ? insertDoc('External Grinding Log', p) : updateDoc('External Grinding Log', doc.name, p);
    },
    onSuccess: async () => { await qc.invalidateQueries({ queryKey: ['ext-grinding'] }); notify(isNew ? 'Inward created' : 'Inward saved'); onClose(); },
    onError: (e) => notify(e.message, 'error'),
  });

  const avail = outwardDetails?.available_qty ?? null;
  const recv = Number(form.received_qty) || 0;
  const remaining = avail !== null ? Math.max(0, avail - recv) : null;

  const outwardOptions = useMemo(() => {
    const list = [...(activeOutwards || [])];
    if (form.outward_entry && !list.some((o) => o.name === form.outward_entry)) {
      list.unshift({
        name: form.outward_entry,
        product: form.product || outwardDetails?.product || '',
        vendor: form.vendor || outwardDetails?.vendor || '',
        sent_qty: outwardDetails?.sent_qty || 0,
      });
    }
    return list;
  }, [activeOutwards, form.outward_entry, form.product, form.vendor, outwardDetails]);

  const roField = (label, val) => (
    <TextField label={label} value={val || ''} fullWidth size="small" InputProps={{ readOnly: true }}
      sx={{ '& .MuiInputBase-root': { bgcolor: '#f8fafc' } }} />
  );

  return (
    <Dialog open={open} onClose={save.isPending ? undefined : onClose} fullWidth maxWidth="sm">
      <DialogTitle sx={{ display: 'flex', alignItems: 'center', gap: 1.5, pb: 1.5 }}>
        <Box sx={{ p: 0.75, borderRadius: '8px', bgcolor: '#f0fdf4', color: '#16a34a', display: 'flex' }}>
          <MoveToInboxOutlinedIcon fontSize="small" />
        </Box>
        <Box flex={1}>
          <Typography fontWeight={700}>{isNew ? 'New Inward Entry' : 'Edit Inward Entry'}</Typography>
          {!isNew && <Typography variant="caption" color="text.secondary">{doc?.name}</Typography>}
        </Box>
        <IconButton size="small" onClick={onClose} disabled={save.isPending}><CloseRoundedIcon fontSize="small" /></IconButton>
      </DialogTitle>
      <Divider />
      <DialogContent sx={{ pt: 2.5 }}>
        <Grid container spacing={2}>
          {/* Outward entry selector */}
          <Grid item xs={12}>
            <FormControl fullWidth size="small" required error={!!errors.outward_entry} disabled={!isNew}>
              <InputLabel>Related Outward Entry </InputLabel>
              <Select value={form.outward_entry || ''} onChange={(e) => fetchOW(e.target.value)} label="Related Outward Entry ">
                <MenuItem value="">— Select Outward —</MenuItem>
                {(activeOutwards || []).map((o) => (
                  <MenuItem key={o.name} value={o.name}>
                    <Stack direction="row" gap={1} alignItems="center" flexWrap="wrap">
                      <Typography variant="body2" fontWeight={600}>{o.name}</Typography>
                      <Typography variant="caption" color="text.secondary">{o.product} · {o.vendor} · Sent: {fmt(o.sent_qty)}</Typography>
                    </Stack>
                  </MenuItem>
                ))}
              </Select>
              {errors.outward_entry && <Typography variant="caption" color="error" sx={{ mt: 0.25, ml: 1.5 }}>{errors.outward_entry}</Typography>}
            </FormControl>
          </Grid>

          {/* Outward summary info banner */}
          {loadingOW && <Grid item xs={12}><Box display="flex" alignItems="center" gap={1}><CircularProgress size={16} /><Typography variant="caption">Loading outward details…</Typography></Box></Grid>}
          {outwardDetails && (
            <Grid item xs={12}>
              <Paper variant="outlined" sx={{ p: 1.5, borderRadius: '10px', bgcolor: '#f8fafc', borderColor: '#e2e8f0' }}>
                <Grid container spacing={1.5}>
                  {[
                    ['Dispatched', fmt(outwardDetails.sent_qty), '#2563eb'],
                    ['Prev. Received', fmt(outwardDetails.total_received), '#7c3aed'],
                    ['Available', fmt(avail), avail > 0 ? '#16a34a' : '#dc2626'],
                  ].map(([lbl, val, clr]) => (
                    <Grid item xs={4} key={lbl}>
                      <Typography variant="caption" color="text.secondary" display="block">{lbl}</Typography>
                      <Typography variant="subtitle2" fontWeight={700} color={clr}>{val}</Typography>
                    </Grid>
                  ))}
                </Grid>
              </Paper>
            </Grid>
          )}

          {/* Auto-fetched read-only */}
          <Grid item xs={12} sm={6}>{roField('Job Reference', form.job_reference)}</Grid>
          <Grid item xs={12} sm={6}>{roField('Product', form.product)}</Grid>
          <Grid item xs={6} sm={4}>{roField('Vendor', form.vendor)}</Grid>
          <Grid item xs={3} sm={4}>{roField('UOM', form.uom)}</Grid>
          <Grid item xs={3} sm={4}>{roField('Batch No', form.batch_no)}</Grid>

          <Grid item xs={12} sm={5}>
            <TextField label="Receipt Date *" type="date" value={form.inward_date || ''} onChange={set('inward_date')}
              fullWidth size="small" InputLabelProps={{ shrink: true }} error={!!errors.inward_date} helperText={errors.inward_date} />
          </Grid>
          <Grid item xs={4} sm={2.33}>
            <TextField label="Received *" type="number" inputProps={{ min: 0.01, step: 'any' }}
              value={form.received_qty || ''} onChange={set('received_qty')}
              fullWidth size="small" error={!!errors.received_qty} helperText={errors.received_qty} />
          </Grid>
          <Grid item xs={4} sm={2.33}>
            <TextField label="Accepted" type="number" inputProps={{ min: 0, step: 'any' }}
              value={form.accepted_qty || ''} onChange={set('accepted_qty')}
              fullWidth size="small" error={!!errors.accepted_qty} helperText={errors.accepted_qty} />
          </Grid>
          <Grid item xs={4} sm={2.33}>
            <TextField label="Rejected" type="number" inputProps={{ min: 0, step: 'any' }}
              value={form.rejected_qty || ''} onChange={set('rejected_qty')}
              fullWidth size="small" />
          </Grid>

          {Number(form.rejected_qty) > 0 && (
            <Grid item xs={12}>
              <TextField label="Rejection Reason *" value={form.rejection_reason || ''} onChange={set('rejection_reason')}
                fullWidth size="small" error={!!errors.rejection_reason} helperText={errors.rejection_reason} />
            </Grid>
          )}

          {remaining !== null && (
            <Grid item xs={12}>
              <Alert severity={remaining > 0 ? 'info' : 'success'} sx={{ py: 0.5, borderRadius: '8px' }}>
                {remaining > 0
                  ? `Remaining with vendor after this entry: ${fmt(remaining)} ${form.uom || ''}`
                  : 'This receipt fully closes the outward entry.'}
              </Alert>
            </Grid>
          )}

          <Grid item xs={12} sm={6}>
            <MasterAC label="Employee" value={form.employee} onChange={setVal('employee')}
              options={employees} getLabel={(o, opts) => { const r = opts.find((x) => (x.name || x) === o); return r?.label || r?.employee_name || 'Unknown employee'; }} />
          </Grid>
          <Grid item xs={12}>
            <TextField label="Remarks" value={form.remarks || ''} onChange={set('remarks')}
              fullWidth size="small" multiline rows={2} />
          </Grid>
        </Grid>
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2.5, gap: 1 }}>
        <Button onClick={onClose} disabled={save.isPending} variant="outlined" size="small">Cancel</Button>
        <Button onClick={() => { if (!validate()) { notify('Fix highlighted fields', 'warning'); return; } save.mutate(); }}
          disabled={save.isPending} variant="contained" color="success" size="small"
          startIcon={save.isPending ? <CircularProgress size={14} color="inherit" /> : <MoveToInboxOutlinedIcon fontSize="small" />}>
          {isNew ? 'Create Inward' : 'Save'}
        </Button>
      </DialogActions>
    </Dialog>
  );
}

// ─── TH cell ─────────────────────────────────────────────────────────────────
const TH = ({ children, align = 'left', sx = {} }) => (
  <TableCell align={align} sx={{ fontWeight: 700, fontSize: '0.75rem', color: '#64748b', textTransform: 'uppercase', letterSpacing: 0.5, whiteSpace: 'nowrap', bgcolor: '#f8fafc', borderBottom: '2px solid #e2e8f0', py: 1.25, ...sx }}>
    {children}
  </TableCell>
);

// ─── Main Page ───────────────────────────────────────────────────────────────
export default function ExternalGrindingPage() {
  const notify = useUiStore((s) => s.notify);
  const qc = useQueryClient();

  // Load masters from IndexedDB (live-updated)
  const allProducts = useMasters('Product');
  const allVendors = useMasters('Vendor');
  const allUoms = useMasters('UOM');
  const allProcesses = useMasters('Process');
  const allEmployees = useMasters('Employee');

  const [tab, setTab] = useState(0);
  const [page, setPage] = useState(0);
  const [rowsPerPage, setRowsPerPage] = useState(25);
  const [search, setSearch] = useState('');

  const initF = { from_date: '', to_date: '', vendor: '', product: '', status: '' };
  const [filters, setFilters] = useState(initF);
  const [applied, setApplied] = useState(initF);

  const [outwardOpen, setOutwardOpen] = useState(false);
  const [inwardOpen, setInwardOpen] = useState(false);
  const [editDoc, setEditDoc] = useState(null);
  const [presetOW, setPresetOW] = useState(null);

  const setF = (k) => (e) => setFilters((f) => ({ ...f, [k]: typeof e === 'string' ? e : e.target.value }));
  const apply = () => { setApplied({ ...filters }); setPage(0); };
  const reset = () => { setFilters(initF); setApplied(initF); setSearch(''); setPage(0); };

  // ─── Data ─────────────────────────────────────────────────────────────────
  const { data, isLoading, isError, error, refetch } = useQuery({
    queryKey: ['ext-grinding', applied],
    queryFn: () => call('clssurya.api.get_external_grinding_data', applied, { get: true }),
    staleTime: 30_000,
  });

  const rows = data?.rows || [];
  const summary = data?.summary || {};
  const activeOutwards = data?.active_outwards || [];

  const vendorOpts = useMemo(() => {
    const fromMasters = allVendors.map((v) => v.name);
    return [...new Set([...fromMasters, ...(data?.vendors || [])])].sort();
  }, [allVendors, data]);

  const productOpts = useMemo(() => {
    const fromMasters = allProducts.map((p) => p.name);
    return [...new Set([...fromMasters, ...(data?.products || [])])].sort();
  }, [allProducts, data]);

  const uomOpts = useMemo(() => {
    const fromMasters = allUoms.map((u) => u.name);
    return fromMasters.length ? fromMasters.sort() : ['PCS', 'NOS', 'KG'];
  }, [allUoms]);

  const processOpts = useMemo(() => allProcesses.map((p) => p.name).sort(), [allProcesses]);
  const employeeOpts = useMemo(() => allEmployees.map((e) => ({
    name: e.name, label: e.employee_name || e.name,
  })), [allEmployees]);

  // ─── Tab + search filtering ────────────────────────────────────────────────
  const tabRows = useMemo(() => {
    let r = rows;
    if (tab === 1) r = rows.filter((x) => !x.entry_type || x.entry_type === 'Outward');
    if (tab === 2) r = rows.filter((x) => x.entry_type === 'Inward');
    if (search.trim()) {
      const q = search.toLowerCase();
      r = r.filter((x) => [x.name, x.job_reference, x.product, x.vendor, x.batch_no, x.outward_entry]
        .some((v) => v && String(v).toLowerCase().includes(q)));
    }
    return r;
  }, [rows, tab, search]);

  const pageRows = useMemo(() => tabRows.slice(page * rowsPerPage, page * rowsPerPage + rowsPerPage), [tabRows, page, rowsPerPage]);

  const openOutward = (doc = null) => { setEditDoc(doc); setPresetOW(null); setOutwardOpen(true); };
  const openInward = (doc = null, owName = null) => { setEditDoc(doc); setPresetOW(owName); setInwardOpen(true); };

  // Inward dialog receives a merged doc with potential preset outward
  const inwardDoc = presetOW ? { entry_type: 'Inward', outward_entry: presetOW } : editDoc;

  // ─── All-entries columns ──────────────────────────────────────────────────
  const renderRow = (row, idx) => {
    const isInward = row.entry_type === 'Inward';
    const dateVal = isInward ? row.inward_date : row.outward_date;
    return (
      <TableRow key={row.name || idx} hover sx={{ '&:hover': { bgcolor: '#f8fafc' }, '& td': { borderBottom: '1px solid #f1f5f9', py: 1 } }}>
        {/* Common */}
        {tab === 0 && <TableCell><TypeBadge type={row.entry_type || 'Outward'} /></TableCell>}
        <TableCell sx={{ fontWeight: 600, fontSize: '0.8rem', color: '#1e293b', whiteSpace: 'nowrap' }}>{row.name}</TableCell>
        <TableCell sx={{ color: '#475569', fontSize: '0.8rem', whiteSpace: 'nowrap' }}>{fmtDate(dateVal)}</TableCell>
        <TableCell sx={{ color: '#475569', fontSize: '0.8rem' }}>{row.job_reference || '—'}</TableCell>
        {tab === 2 && <TableCell sx={{ color: '#7c3aed', fontSize: '0.8rem', fontWeight: 600 }}>{row.outward_entry || '—'}</TableCell>}
        <TableCell sx={{ color: '#475569', fontSize: '0.8rem' }}>{row.product || '—'}</TableCell>
        <TableCell sx={{ color: '#475569', fontSize: '0.8rem' }}>{row.batch_no || '—'}</TableCell>
        <TableCell sx={{ color: '#475569', fontSize: '0.8rem' }}>{row.vendor || '—'}</TableCell>
        <TableCell sx={{ color: '#475569', fontSize: '0.8rem' }}>{row.employee_name || '—'}</TableCell>

        {/* Quantities */}
        {tab !== 2 && <TableCell align="right" sx={{ fontVariantNumeric: 'tabular-nums', fontWeight: 600, color: '#2563eb' }}><NumCell v={row.sent_qty} /></TableCell>}
        {tab !== 1 && <TableCell align="right" sx={{ fontVariantNumeric: 'tabular-nums' }}><NumCell v={isInward ? (row.received_qty || row.returned_qty) : row.returned_qty} /></TableCell>}
        {tab !== 1 && <TableCell align="right" sx={{ fontVariantNumeric: 'tabular-nums', color: '#16a34a' }}><NumCell v={row.accepted_qty} /></TableCell>}
        {tab !== 1 && <TableCell align="right" sx={{ fontVariantNumeric: 'tabular-nums', color: '#dc2626' }}><NumCell v={row.rejected_qty} /></TableCell>}
        {tab !== 2 && <TableCell align="right" sx={{ fontVariantNumeric: 'tabular-nums', color: '#f59e0b' }}><NumCell v={row.pending_qty} /></TableCell>}

        {/* Extras for Outward tab */}
        {tab === 1 && <TableCell sx={{ color: '#94a3b8', fontSize: '0.8rem' }}>{row.challan_no || '—'}</TableCell>}
        {tab === 2 && <TableCell sx={{ color: '#94a3b8', fontSize: '0.8rem' }}>{row.rejection_reason || '—'}</TableCell>}

        <TableCell sx={{ color: '#94a3b8', fontSize: '0.78rem' }}>{row.uom || '—'}</TableCell>
        <TableCell><StatusChip value={row.grinding_status} /></TableCell>

        {/* Actions */}
        <TableCell>
          <Stack direction="row" spacing={0.5}>
            <IconButton
              size="small"
              onClick={() => isInward ? openInward(row) : openOutward(row)}
              title="Edit"
              border="outline"
            >
              <EditIcon fontSize="small" />
            </IconButton>
            {!isInward && (
              <Button size="small" variant="text" color="success" title="Inward" onClick={() => openInward(null, row.name)}
                startIcon={<MoveToInboxOutlinedIcon fontSize="small" />}>
              </Button>
            )}
          </Stack>
        </TableCell>
      </TableRow>
    );
  };

  const colHeaders = () => (
    <TableRow>
      {tab === 0 && <TH>Type</TH>}
      <TH>ID</TH>
      <TH>Date</TH>
      <TH>Job Ref</TH>
      {tab === 2 && <TH>Outward Ref</TH>}
      <TH>Product</TH>

      <TH>Batch</TH>
      <TH>Vendor</TH>
      <TH>Employee</TH>
      {tab !== 2 && <TH align="right">Sent Qty</TH>}
      {tab !== 1 && <TH align="right">Received</TH>}
      {tab !== 1 && <TH align="right">Accepted</TH>}
      {tab !== 1 && <TH align="right">Rejected</TH>}
      {tab !== 2 && <TH align="right">Pending</TH>}
      {tab === 1 && <TH>Challan</TH>}
      {tab === 2 && <TH>Rejection Reason</TH>}
      <TH>UOM</TH>
      <TH>Status</TH>
      <TH>ACTION</TH>
    </TableRow>
  );

  return (
    <Box sx={{ p: { xs: 1.5, sm: 2.5 }, bgcolor: '#f8fafc', minHeight: '100vh' }}>

      {/* ── Page header ── */}
      <Stack direction="row" alignItems="flex-start" justifyContent="space-between" flexWrap="wrap" gap={1.5} mb={2.5}>
        <Box>
          <Typography variant="h6" fontWeight={800} color="#0f172a">External Grinding</Typography>
          <Typography variant="body2" color="text.secondary">Outward dispatch and Inward receipt tracking</Typography>
        </Box>
        <Stack direction="row" gap={1} flexWrap="wrap">
          <Button size="small" variant="outlined" onClick={() => refetch()} startIcon={<RefreshRoundedIcon fontSize="small" />}>
            Refresh
          </Button>
          <Button size="small" variant="contained" color="primary" onClick={() => openOutward()}
            startIcon={<LocalShippingOutlinedIcon fontSize="small" />}
            sx={{ bgcolor: '#2563eb', '&:hover': { bgcolor: '#1d4ed8' } }}>
            Create Outward
          </Button>
          <Button size="small" variant="contained" color="success" onClick={() => openInward()}
            startIcon={<MoveToInboxOutlinedIcon fontSize="small" />}>
            Create Inward
          </Button>
        </Stack>
      </Stack>

      {/* ── KPI Cards ── */}
      <Stack direction="row" flexWrap="wrap" gap={1.5} mb={2.5}>
        <StatCard label="Total Outward" value={fmt(summary.total_outward)} icon={LocalShippingOutlinedIcon} color="#2563eb" />
        <StatCard label="Total Inward" value={fmt(summary.total_inward)} icon={MoveToInboxOutlinedIcon} color="#7c3aed" />
        <StatCard label="Accepted" value={fmt(summary.total_accepted)} icon={CheckCircleOutlineRoundedIcon} color="#16a34a" />
        <StatCard label="Rejected" value={fmt(summary.total_rejected)} icon={CancelOutlinedIcon} color="#dc2626" />
        <StatCard label="Pending w/ Vendor" value={fmt(summary.total_pending)} icon={HourglassEmptyRoundedIcon}
          color={Number(summary.total_pending) > 0 ? '#f59e0b' : '#94a3b8'} />
      </Stack>

      {/* ── Tabs ── */}
      <Paper variant="outlined" sx={{ mb: 2, borderRadius: '12px', overflow: 'hidden', border: '1px solid #e2e8f0' }}>
        <Tabs value={tab} onChange={(_, v) => { setTab(v); setPage(0); }}
          sx={{ bgcolor: '#fff', '& .MuiTab-root': { fontWeight: 600, fontSize: '0.85rem' }, '& .MuiTabs-indicator': { height: 3, borderRadius: '3px 3px 0 0' } }}>
          <Tab icon={<FormatListBulletedRoundedIcon fontSize="small" />} iconPosition="start" label="All Entries" />
          <Tab icon={<LocalShippingOutlinedIcon fontSize="small" />} iconPosition="start" label="Outward" />
          <Tab icon={<MoveToInboxOutlinedIcon fontSize="small" />} iconPosition="start" label="Inward" />
        </Tabs>
      </Paper>

      {/* ── Filters — 1 row ── */}
      <Paper variant="outlined" sx={{ p: 1.5, mb: 2, borderRadius: '12px', border: '1px solid #e2e8f0', bgcolor: '#fff' }}>
        <Stack direction="row" flexWrap="wrap" gap={1.5} alignItems="center">
          <TextField label="From Date" type="date" size="small" value={filters.from_date}
            onChange={setF('from_date')} InputLabelProps={{ shrink: true }} sx={{ width: 148 }} />
          <TextField label="To Date" type="date" size="small" value={filters.to_date}
            onChange={setF('to_date')} InputLabelProps={{ shrink: true }} sx={{ width: 148 }} />
          <FormControl size="small" sx={{ width: 160 }}>
            <InputLabel>Vendor</InputLabel>
            <Select value={filters.vendor} onChange={setF('vendor')} label="Vendor">
              <MenuItem value="">All</MenuItem>
              {vendorOpts.map((v) => <MenuItem key={v} value={v}>{v}</MenuItem>)}
            </Select>
          </FormControl>
          <FormControl size="small" sx={{ width: 160 }}>
            <InputLabel>Product</InputLabel>
            <Select value={filters.product} onChange={setF('product')} label="Product">
              <MenuItem value="">All</MenuItem>
              {productOpts.map((p) => <MenuItem key={p} value={p}>{p}</MenuItem>)}
            </Select>
          </FormControl>
          <FormControl size="small" sx={{ width: 160 }}>
            <InputLabel>Status</InputLabel>
            <Select value={filters.status} onChange={setF('status')} label="Status">
              <MenuItem value="">All</MenuItem>
              {STATUSES.map((s) => <MenuItem key={s} value={s}>{s}</MenuItem>)}
            </Select>
          </FormControl>
          <TextField placeholder="Quick search…" size="small" value={search}
            onChange={(e) => { setSearch(e.target.value); setPage(0); }}
            InputProps={{ startAdornment: <InputAdornment position="start"><SearchRoundedIcon sx={{ fontSize: 16, color: 'text.disabled' }} /></InputAdornment> }}
            sx={{ width: 180 }} />
          <Button size="small" variant="contained" onClick={apply} sx={{ bgcolor: '#2563eb', '&:hover': { bgcolor: '#1d4ed8' }, height: 36 }}>Apply</Button>
          <Button size="small" variant="text" onClick={reset} startIcon={<RestartAltRoundedIcon fontSize="small" />} sx={{ color: 'text.secondary', height: 36 }}>Reset</Button>
        </Stack>
      </Paper>

      {/* ── Error ── */}
      {isError && (
        <Alert severity="error" sx={{ mb: 2, borderRadius: '10px' }}>
          {error?.message || 'Failed to load data'}
          {String(error?.message || '').includes('entry_type') && (
            <Box mt={1}><strong>Fix:</strong> Run <code>bench --site &lt;your-site&gt; migrate</code> to sync the new DocType fields to the database.</Box>
          )}
        </Alert>
      )}

      {/* ── Table ── */}
      <Paper variant="outlined" sx={{ borderRadius: '12px', border: '1px solid #e2e8f0', overflow: 'hidden' }}>
        {isLoading && (
          <Box sx={{ height: 3, bgcolor: '#dbeafe', overflow: 'hidden', position: 'relative' }}>
            <Box sx={{ position: 'absolute', height: '100%', width: '30%', bgcolor: '#2563eb', animation: 'slide 1.2s linear infinite', '@keyframes slide': { from: { left: '-30%' }, to: { left: '110%' } } }} />
          </Box>
        )}
        <TableContainer sx={{ maxHeight: 'calc(100vh - 400px)' }}>
          <Table size="small" stickyHeader>
            <TableHead>{colHeaders()}</TableHead>
            <TableBody>
              {!isLoading && pageRows.length === 0 ? (
                <TableRow>
                  <TableCell colSpan={20} align="center" sx={{ py: 6, color: 'text.secondary' }}>
                    <Stack alignItems="center" gap={1}>
                      <FormatListBulletedRoundedIcon sx={{ fontSize: 40, color: '#cbd5e1' }} />
                      <Typography variant="body2" color="text.secondary">
                        {tabRows.length === 0 ? 'No records yet. Create an Outward entry to get started.' : 'No results for current filters.'}
                      </Typography>
                    </Stack>
                  </TableCell>
                </TableRow>
              ) : (
                pageRows.map((row, idx) => renderRow(row, idx))
              )}
            </TableBody>
          </Table>
        </TableContainer>
        <Divider sx={{ borderColor: '#f1f5f9' }} />
        <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', px: 2, py: 0.5, bgcolor: '#fff' }}>
          <Typography variant="caption" color="text.secondary">{tabRows.length} record{tabRows.length !== 1 ? 's' : ''}</Typography>
          <TablePagination
            component="div"
            count={tabRows.length}
            page={page}
            onPageChange={(_, p) => setPage(p)}
            rowsPerPage={rowsPerPage}
            onRowsPerPageChange={(e) => { setRowsPerPage(Number(e.target.value)); setPage(0); }}
            rowsPerPageOptions={[10, 25, 50, 100]}
            sx={{ border: 'none' }}
          />
        </Box>
      </Paper>

      {/* ── Dialogs ── */}
      <OutwardDialog
        open={outwardOpen}
        onClose={() => { setOutwardOpen(false); setEditDoc(null); }}
        doc={editDoc?.entry_type !== 'Inward' ? editDoc : null}
        vendors={vendorOpts}
        products={productOpts}
        uoms={uomOpts}
        processes={processOpts}
        employees={employeeOpts}
      />
      <InwardDialog
        open={inwardOpen}
        onClose={() => { setInwardOpen(false); setEditDoc(null); setPresetOW(null); }}
        doc={inwardDoc}
        activeOutwards={activeOutwards}
        processes={processOpts}
        employees={employeeOpts}
      />
    </Box>
  );
}
