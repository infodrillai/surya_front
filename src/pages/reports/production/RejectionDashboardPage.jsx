import { useMemo, useState } from 'react';
import { Alert, Box, Button, Chip, Grid, LinearProgress, MenuItem, Paper, Stack, Table, TableBody, TableCell, TableContainer, TableHead, TablePagination, TableRow, TextField, Typography } from '@mui/material';
import { useQuery } from '@tanstack/react-query';
import DownloadRoundedIcon from '@mui/icons-material/DownloadRounded';
import RefreshRoundedIcon from '@mui/icons-material/RefreshRounded';
import { call } from '../../../api/client';
import { fmtNum } from '../../../lib/format';
import { useMasters } from '../../../hooks/useMasters';
import {
  ProductionReportHeader, ProductionReportMetric, ProductionReportMetrics,
  reportExportSx, reportFiltersSx, reportHeadingRowSx, reportPageSx, reportTableHeight, reportTableSx,
} from './ProductionReportLayout';

const today = new Date().toISOString().slice(0, 10);
const groupBy = (rows, field) => {
  const groups = new Map();
  rows.forEach((row) => {
    const label = row[field] || 'Unspecified';
    const current = groups.get(label) || { label, quantities: new Map(), records: 0 };
    const uom = row.uom || 'Unit unspecified';
    current.quantities.set(uom, (current.quantities.get(uom) || 0) + (Number(row.rejected_qty) || 0));
    current.records += 1;
    groups.set(label, current);
  });
  return [...groups.values()].sort((a, b) => b.records - a.records);
};

const csvCell = (value) => `"${String(value ?? '').replaceAll('"', '""')}"`;
const rejectionRate = (row) => row.input_qty > 0 ? (Number(row.rejected_qty) || 0) / Number(row.input_qty) * 100 : 0;
const rejectionQtyByUom = (rows) => {
  const totals = new Map();
  rows.forEach((row) => totals.set(row.uom || 'Unspecified', (totals.get(row.uom || 'Unspecified') || 0) + (Number(row.rejected_qty) || 0)));
  return [...totals.entries()].map(([uom, qty]) => `${fmtNum(qty, 2)} ${uom}`).join(' · ');
};

function Breakdown({ title, rows }) {
  const quantityText = (quantities) => [...quantities.entries()].map(([uom, qty]) => `${fmtNum(qty, 2)} ${uom}`).join(', ');
  return <Paper variant="outlined" sx={{ borderRadius: '12px', overflow: 'hidden', minWidth: 0 }}>
    <Box sx={{ px: 2, py: 1.5 }}><Typography variant="subtitle2" fontWeight={700}>{title}</Typography></Box>
    <Table size="small"><TableHead><TableRow sx={reportHeadingRowSx}><TableCell>{title}</TableCell><TableCell align="right">Rejected by UOM</TableCell></TableRow></TableHead>
      <TableBody>{rows.slice(0, 6).map((r) => <TableRow key={r.label} hover><TableCell>{r.label}</TableCell><TableCell align="right" sx={{ fontVariantNumeric: 'tabular-nums' }}>{quantityText(r.quantities)}</TableCell></TableRow>)}
        {!rows.length && <TableRow><TableCell colSpan={2} align="center" sx={{ py: 2, color: 'text.secondary' }}>No records</TableCell></TableRow>}
      </TableBody></Table>
  </Paper>;
}

export default function RejectionDashboardPage() {
  const [filters, setFilters] = useState({ from_date: today.slice(0, 8) + '01', to_date: today, department: '', employee: '', product: '', process: '', machine: '', shift: '', rejection_status: '' });
  const [page, setPage] = useState(0);
  const [pageSize, setPageSize] = useState(25);
  const query = useQuery({ queryKey: ['rejection-dashboard', filters], queryFn: () => call('clssurya.api.get_rejection_dashboard', filters, { get: true }) });
  const data = query.data || {};
  const rows = data.rows || [];
  const employees = useMasters('Employee');
  const employeeLabels = useMemo(() => Object.fromEntries(employees.map((e) => [e.name, `${e.employee_name} (${e.name})`])), [employees]);
  const employeeOptions = useMemo(() => [...new Set((data.all_rows || []).map((r) => r.employee).filter(Boolean))].sort(), [data.all_rows]);
  const uomTotals = useMemo(() => (data.summary?.by_uom || []).map((row) => ({
    uom: row.uom,
    input: row.input_qty,
    good: row.good_qty,
    rejected: row.rejected_qty,
    pending: row.pending_qty,
  })), [data.summary]);
  const validDateRange = !filters.from_date || !filters.to_date || filters.from_date <= filters.to_date;
  const setFilter = (key) => (event) => { setFilters((old) => ({ ...old, [key]: event.target.value })); setPage(0); };
  const downloadReport = () => {
    const headers = ['Rejection ID', 'Date', 'Department', 'Production Type', 'Process', 'Product', 'Batch', 'Employee ID', 'Employee', 'Machine', 'Shift', 'Input', 'Good', 'Rejected', 'Pending', 'UOM', 'Rejection %', 'Reason', 'Status', 'Source DocType', 'Source Document'];
    const csvRows = rows.map((row) => [row.name, row.rejection_date, row.department, row.production_type, row.process, row.product, row.batch_id, row.employee, row.employee_name, row.machine_name || row.machine, row.shift, row.input_qty, row.good_qty, row.rejected_qty, row.pending_qty, row.uom, rejectionRate(row).toFixed(2), row.rejection_reason_name || 'Unspecified', row.rejection_status, row.source_doctype, row.source_name]);
    const csv = [headers, ...csvRows].map((line) => line.map(csvCell).join(',')).join('\r\n');
    const blob = new Blob([`\uFEFF${csv}`], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `rejection-report-${filters.from_date || 'all'}-to-${filters.to_date || 'all'}.csv`;
    anchor.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  const topReason = groupBy(rows, 'rejection_reason_name')[0];
  return <Box sx={reportPageSx}>
    <ProductionReportHeader title="Rejection Dashboard & Report" description="Review rejection trends, quantities, and production traceability.">
      <Button variant="contained" size="small" startIcon={<RefreshRoundedIcon />} onClick={() => query.refetch()} disabled={query.isFetching}>Refresh</Button>
      <Button variant="contained" size="small" startIcon={<DownloadRoundedIcon />} onClick={downloadReport} disabled={!rows.length} sx={reportExportSx}>Export CSV</Button>
    </ProductionReportHeader>
    {query.isFetching && <LinearProgress aria-label="Loading rejection report" sx={{ mb: 2, borderRadius: 2 }} />}
    <ProductionReportMetrics>
      <ProductionReportMetric title="Rejection Entries" value={fmtNum(rows.length, 0)} caption="Matching current filters" color="info.main" />
      <ProductionReportMetric title="Rejected Quantity by UOM" value={uomTotals.length ? `${uomTotals.length} UOMs` : '0'} caption={rejectionQtyByUom(rows) || 'No rejected quantity'} color="error.main" />
      <ProductionReportMetric title="PU Rejection" value={`${rows.filter((row) => row.department === 'PU Production').length} entries`} caption={rejectionQtyByUom(rows.filter((row) => row.department === 'PU Production')) || 'No PU rejection'} color="error.main" />
      <ProductionReportMetric title="Belt Rejection" value={`${rows.filter((row) => row.department === 'Belt Production').length} entries`} caption={rejectionQtyByUom(rows.filter((row) => row.department === 'Belt Production')) || 'No Belt rejection'} color="error.main" />
      <ProductionReportMetric title="Pending Inspection" value={`${rows.filter((row) => row.rejection_status === 'Pending Inspection').length} entries`} caption={rejectionQtyByUom(rows.filter((row) => row.rejection_status === 'Pending Inspection')) || 'No pending inspection'} color="warning.main" />
      <ProductionReportMetric title="Rework Quantity" value={`${rows.filter((row) => row.rejection_status === 'Rework').length} entries`} caption={rejectionQtyByUom(rows.filter((row) => row.rejection_status === 'Rework')) || 'No rework'} color="info.main" />
      <ProductionReportMetric title="Scrap Quantity" value={`${rows.filter((row) => row.rejection_status === 'Scrap').length} entries`} caption={rejectionQtyByUom(rows.filter((row) => row.rejection_status === 'Scrap')) || 'No scrap'} color="error.main" />
      <ProductionReportMetric title="Most Reported Reason" value={topReason?.label || '—'} caption={topReason ? `${topReason.records} entries` : 'No matching records'} color="error.main" />
    </ProductionReportMetrics>
    <Paper variant="outlined" sx={reportFiltersSx}>
      <Typography variant="subtitle2" fontWeight={700} sx={{ mb: 1.5 }}>Report Filters</Typography>
      <Grid container spacing={1.5}>
        <Grid item xs={12} sm={6} md={2}><TextField fullWidth size="small" label="From date" type="date" value={filters.from_date} onChange={setFilter('from_date')} InputLabelProps={{ shrink: true }} /></Grid>
        <Grid item xs={12} sm={6} md={2}><TextField fullWidth size="small" label="To date" type="date" value={filters.to_date} onChange={setFilter('to_date')} InputLabelProps={{ shrink: true }} /></Grid>
        {[
          ['employee', 'Employee', employeeOptions], ['product', 'Product', data.filters?.products],
          ['process', 'Process', data.filters?.processes], ['machine', 'Machine', data.filters?.machines], ['shift', 'Shift', ['Morning', 'Evening', 'Night']],
          ['rejection_status', 'Status', ['Pending Inspection', 'Rework', 'Scrap', 'Inspection Hold', 'Approved Rejection']],
        ].map(([key, label, options]) => <Grid item xs={12} sm={6} md={2} key={key}><TextField fullWidth select size="small" label={label} value={filters[key]} onChange={setFilter(key)}>
          <MenuItem value="">All {label.toLowerCase()}s</MenuItem>{(options || []).map((value) => <MenuItem key={value} value={value}>{key === 'employee' ? employeeLabels[value] || value : key === 'machine' ? data.filters?.machine_names?.[value] || value : value}</MenuItem>)}
        </TextField></Grid>)}
      </Grid>
    </Paper>
    {!validDateRange && <Alert severity="warning" sx={{ mb: 2 }}>The start date must be on or before the end date.</Alert>}
    {query.isError && <Alert severity="error" sx={{ mb: 2 }}>{query.error?.message || 'Could not load rejection data.'}</Alert>}
    <Paper variant="outlined" sx={{ ...reportTableSx, mb: 2 }}>
      <Stack direction="row" alignItems="center" justifyContent="space-between" sx={{ px: 2, pt: 1.5 }}>
        <Typography variant="subtitle1" fontWeight={700}>Quantity Summary by UOM</Typography>
        <Chip size="small" label={`${rows.length} rejection ${rows.length === 1 ? 'entry' : 'entries'}`} />
      </Stack>
      <TableContainer sx={{ maxHeight: 360 }}><Table size="small" stickyHeader><TableHead><TableRow sx={reportHeadingRowSx}>{['UOM', 'Input', 'Good', 'Rejected', 'Pending', 'Rejection %'].map((label) => <TableCell key={label} align={label === 'UOM' ? 'left' : 'right'}>{label}</TableCell>)}</TableRow></TableHead>
        <TableBody>{uomTotals.map((total) => <TableRow key={total.uom}><TableCell>{total.uom}</TableCell><TableCell align="right">{fmtNum(total.input, 2)}</TableCell><TableCell align="right">{fmtNum(total.good, 2)}</TableCell><TableCell align="right">{fmtNum(total.rejected, 2)}</TableCell><TableCell align="right">{fmtNum(total.pending, 2)}</TableCell><TableCell align="right">{fmtNum(total.input ? total.rejected / total.input * 100 : 0, 2)}%</TableCell></TableRow>)}
          {!uomTotals.length && <TableRow><TableCell colSpan={6} align="center">No quantities to summarize.</TableCell></TableRow>}
        </TableBody></Table></TableContainer>
    </Paper>
    <Box sx={{ display: 'grid', gap: 1.5, gridTemplateColumns: { xs: '1fr', lg: 'repeat(3, minmax(0, 1fr))' }, mb: 2 }}>
      <Breakdown title="By Department" rows={groupBy(rows, 'department')} /><Breakdown title="By Machine" rows={groupBy(rows, 'machine_name')} /><Breakdown title="By Employee" rows={groupBy(rows, 'employee_name')} />
      <Breakdown title="By Process" rows={groupBy(rows, 'process')} /><Breakdown title="By Reason" rows={groupBy(rows, 'rejection_reason_name')} /><Breakdown title="By Product" rows={groupBy(rows, 'product')} />
      <Breakdown title="By Shift" rows={groupBy(rows, 'shift')} /><Breakdown title="By Status" rows={groupBy(rows, 'rejection_status')} /><Breakdown title="By Date" rows={groupBy(rows, 'rejection_date')} />
    </Box>
    <Paper variant="outlined" sx={reportTableSx}>
      <Stack direction={{ xs: 'column', sm: 'row' }} alignItems={{ sm: 'center' }} justifyContent="space-between" spacing={1} sx={{ px: 2, py: 1.5 }}>
        <Box><Typography variant="subtitle1" fontWeight={700}>Rejection Details</Typography><Typography variant="caption" color="text.secondary">Source and operation level records</Typography></Box>
        <Chip size="small" variant="outlined" label={`${rows.length} records`} />
      </Stack>
      <TableContainer sx={{ maxHeight: reportTableHeight }}><Table stickyHeader size="small"><TableHead><TableRow sx={reportHeadingRowSx}>{['#', 'Rejection ID', 'Date', 'Department', 'Process', 'Product / Batch', 'Employee', 'Machine', 'Shift', 'Input', 'Good', 'Rejected', 'Pending', 'UOM', 'Rejection %', 'Reason', 'Status'].map((label) => <TableCell key={label} align={['Input', 'Good', 'Rejected', 'Pending', 'Rejection %'].includes(label) ? 'right' : 'left'}>{label}</TableCell>)}</TableRow></TableHead>
        <TableBody>{query.isLoading ? <TableRow><TableCell colSpan={17} align="center" sx={{ py: 5 }}>Loading rejection records…</TableCell></TableRow> : rows.length === 0 ? <TableRow><TableCell colSpan={17} align="center" sx={{ py: 5, color: 'text.secondary' }}>No rejection records match these filters.</TableCell></TableRow> : rows.slice(page * pageSize, page * pageSize + pageSize).map((row, index) => <TableRow key={row.name} hover>{[page * pageSize + index + 1, row.name, row.rejection_date, row.department, row.process || row.production_type, [row.product, row.batch_id].filter(Boolean).join(' / '), row.employee_name || row.employee, row.machine_name || row.machine, row.shift, row.input_qty, row.good_qty, row.rejected_qty, row.pending_qty, row.uom, `${fmtNum(rejectionRate(row), 2)}%`, row.rejection_reason_name || 'Unspecified', row.rejection_status].map((value, i) => <TableCell key={i} align={i >= 9 && i <= 14 ? 'right' : 'left'} sx={i === 1 ? { fontWeight: 700, whiteSpace: 'nowrap' } : { whiteSpace: 'nowrap', fontVariantNumeric: i >= 9 && i <= 14 ? 'tabular-nums' : undefined }}>{typeof value === 'number' && i >= 9 && i <= 13 ? fmtNum(value, 2) : value || '—'}</TableCell>)}</TableRow>)}
        </TableBody></Table></TableContainer>
      <TablePagination component="div" count={rows.length} page={Math.min(page, Math.max(0, Math.ceil(rows.length / pageSize) - 1))} onPageChange={(_, value) => setPage(value)} rowsPerPage={pageSize} onRowsPerPageChange={(event) => { setPageSize(Number(event.target.value)); setPage(0); }} rowsPerPageOptions={[10, 25, 50, 100]} />
    </Paper>
  </Box>;
}
