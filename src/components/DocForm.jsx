import { zodResolver } from '@hookform/resolvers/zod';
import { Alert, Box, Button, Chip, Dialog, DialogActions, DialogContent, DialogTitle, IconButton, Paper, Stack, Tab, Tabs, Typography } from '@mui/material';
import CloseRoundedIcon from '@mui/icons-material/CloseRounded';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useForm, useWatch } from 'react-hook-form';
import { insertDoc, runAction, updateDoc } from '../api/client';
import { reloadMasters } from '../db/masterCache';
import { useFinishedCost } from '../hooks/useFinishedCost';
import { useMasterMaps } from '../hooks/useMasters';
import { buildDefaults, buildSchema, cleanPayload } from '../lib/schema';
import { useAuthStore } from '../stores/authStore';
import { useUiStore } from '../stores/uiStore';
import ChildTable from './ChildTable';
import Field from './Field';

const differs = (a, b) => (a == null ? b != null : typeof b === 'number' ? Math.abs((Number(a) || 0) - b) > 1e-9 : a !== b);

/** Apply a { top, rows } patch produced by config.compute without causing a render loop. */
function applyPatch({ setValue, getValues }, patch) {
  Object.entries(patch.top || {}).forEach(([k, v]) => differs(getValues(k), v) && setValue(k, v));
  Object.entries(patch.rows || {}).forEach(([t, rows]) =>
    rows.forEach((r, i) => Object.entries(r).forEach(([k, v]) => differs(getValues(`${t}.${i}.${k}`), v) && setValue(`${t}.${i}.${k}`, v))),
  );
}

/** Generic add / edit dialog for every resource: RHF + Zod, live calculation, Complete / Reopen. */
export default function DocForm({ config, doc, open, onClose }) {
  const qc = useQueryClient();
  const notify = useUiStore((s) => s.notify);
  const { isAdmin, companyState, user } = useAuthStore();
  const masters = useMasterMaps();
  const { data: finishedCost = {} } = useFinishedCost(!!config.usesFinishedCost || !!config.stageBatch);
  const registry = useRef({});
  const loadedKey = useRef(null);
  const [tab, setTab] = useState(0);
  const [rowsLoading, setRowsLoading] = useState(false);
  const [rowsError, setRowsError] = useState('');

  const schema = useMemo(() => buildSchema(config), [config]);
  const form = useForm({ resolver: zodResolver(schema), defaultValues: buildDefaults(config, doc) });
  const { control, handleSubmit, reset, setValue, getValues, formState: { errors } } = form;
  const values = useWatch({ control });
  const locked = !!doc?.is_completed || !!config.isLocked?.(doc);
  const isNew = !doc?.name;
  const quotation = config.doctype === 'Quotation';
  const draftKey = `surya:quotation-draft:${user}:${doc?.name || 'new'}`;
  const [draftMessage, setDraftMessage] = useState('');
  const dirty = useRef(false);
  const draftSuppressed = useRef(false);
  dirty.current = form.formState.isDirty;

  const writeRecovery = () => {
    if (!quotation || !open || locked || !dirty.current || draftSuppressed.current) return;
    try {
      localStorage.setItem(draftKey, JSON.stringify({ values: getValues(), modified: doc?.modified, saved: new Date().toISOString() }));
      setDraftMessage('Recovery draft saved on this device. Use Save & Close to save it to the server.');
    } catch { setDraftMessage('Device recovery is unavailable. Use Save & Close to retain your work.'); }
  };
  useEffect(() => {
    if (!quotation || !open || locked || !form.formState.isDirty) return;
    const timer = setTimeout(writeRecovery, 2000);
    return () => clearTimeout(timer);
  }, [values, open, locked, draftKey, form.formState.isDirty]);
  useEffect(() => {
    if (!quotation || !open) return;
    window.addEventListener('pagehide', writeRecovery);
    return () => { window.removeEventListener('pagehide', writeRecovery); writeRecovery(); };
  }, [open, quotation, draftKey, locked]);

  const cancel = () => {
    if (quotation && !locked && (dirty.current || draftMessage) && !window.confirm('Discard this entry and its device recovery draft? Cancel to continue editing.')) return;
    draftSuppressed.current = true;
    if (quotation && !locked) { try { localStorage.removeItem(draftKey); } catch {} }
    onClose();
  };

  useEffect(() => {
    if (!open) return;
    let active = true;
    (async () => {
      let initial = { ...(doc || {}) };
      if (doc?.name && config.companion?.load) {
        try {
          const comp = await config.companion.load(doc);
          if (comp) initial = { ...initial, ...comp };
        } catch (e) {
          console.error('Failed to load companion data:', e);
        }
      }
      if (!active) return;
      let d = buildDefaults(config, initial);
      setRowsLoading(false);
      setRowsError('');
      setDraftMessage('');
      draftSuppressed.current = false;
      if (quotation && !locked) {
        try {
          const recovery = JSON.parse(localStorage.getItem(draftKey) || 'null');
          if (recovery && window.confirm(`Recover your quotation draft saved ${recovery.saved}?${doc?.modified !== recovery.modified ? ' The server document has changed; review before saving.' : ''}`)) {
            d = buildDefaults(config, { ...initial, ...recovery.values });
            setDraftMessage('Recovered device draft. Review and save your changes.');
          }
        } catch { /* A failed local recovery must not stop the form opening. */ }
      }
      reset(d);
      loadedKey.current = doc?.name ? config.loadKey?.(d) ?? null : null;
      setTab(0);

      // For quotations and sales orders: re-fetch product info and sync items from base quotation
      if (active && config.fixItems && d.items?.length) {
        try {
          const fixedItems = await config.fixItems(d.items, d);
          if (active && fixedItems) {
            fixedItems.forEach((row, i) => {
              Object.entries(row).forEach(([k, v]) => {
                setValue(`items.${i}.${k}`, v, { shouldDirty: false });
              });
            });
          }
        } catch (_) { /* fixItems failure must not break the form */ }
      }
    })();
    return () => {
      active = false;
    };
  }, [open, doc, config, reset]);

  // live preview (server stays authoritative)
  useEffect(() => {
    if (open && !locked && config.compute) applyPatch(form, config.compute(values, { masters, finishedCost, companyState }));
  }, [values, masters, finishedCost]); // eslint-disable-line react-hooks/exhaustive-deps

  // load BOM rows / order lines when the key fields change
  useEffect(() => {
    if (!open || locked || !config.loadRows) {
      setRowsLoading(false);
      return undefined;
    }
    const key = config.loadKey(values);
    if (!key) {
      const hadLoadedRows = loadedKey.current !== null;
      loadedKey.current = null;
      setRowsLoading(false);
      setRowsError('');
      if (config.stageBatch && hadLoadedRows) {
        (config.tables || []).forEach((table) => registry.current[table.name]?.([]));
      }
      return undefined;
    }
    if (key === loadedKey.current) return undefined;
    let active = true;
    if (config.stageBatch) {
      setRowsLoading(true);
      setRowsError('');
    }
    const t = setTimeout(async () => {
      try {
        const patch = await config.loadRows(values, { finishedCost });
        if (!active) return;
        Object.entries(patch.tables || {}).forEach(([name, rows]) => registry.current[name]?.(rows));
        Object.entries(patch.top || {}).forEach(([k, v]) => form.setValue(k, v));
        loadedKey.current = key;
      } catch (e) {
        if (active) {
          setRowsError(e.message || 'Could not load production inputs.');
          notify(e.message, 'error');
        }
      } finally {
        if (active && config.stageBatch) setRowsLoading(false);
      }
    }, 250);
    return () => {
      active = false;
      clearTimeout(t);
    };
  }, [values, open, locked]); // eslint-disable-line react-hooks/exhaustive-deps

  const afterChange = async () => {
    await qc.invalidateQueries();
    const companionDoctypes = config.companion?.doctypes || (config.companion?.doctype ? [config.companion.doctype] : []);
    if (config.master) await reloadMasters([config.doctype, ...companionDoctypes]);
  };

  const save = useMutation({
    mutationFn: async (vals) => {
      const all = cleanPayload(vals);
      const co = config.companion;
      let main = config.beforeSave ? config.beforeSave({ ...all }) : { ...all };
      const extra = {};
      (co?.tables || []).forEach((k) => { extra[k] = main[k] || []; delete main[k]; });
      const saved = isNew ? await insertDoc(config.doctype, main) : await updateDoc(config.doctype, doc.name, main);
      if (co) await co.save({ ...saved, product_type: all.product_type, total_steps: all.total_steps, finished_good_type: all.finished_good_type }, extra);
      return saved;
    },
    onError: (e) => notify(e.message, 'error'),
  });
  const act = useMutation({
    mutationFn: ({ name, action }) => config.runAction ? config.runAction(name, action) : runAction(config.doctype, name, action),
    onError: (e) => notify(e.message, 'error'),
  });

  const tableError = (tName) => {
    const err = errors[tName];
    if (!err) return null;
    if (typeof err.message === 'string') return err.message;
    if (Array.isArray(err)) {
      for (const rowErr of err) {
        if (rowErr) {
          for (const fErr of Object.values(rowErr)) {
            if (fErr?.message) return fErr.message;
          }
        }
      }
    }
    return null;
  };

  const invalid = (errs) => {
    if (config.tableTabs && tables.length) {
      const errTabIndex = tables.findIndex((t) => tableError(t.name));
      if (errTabIndex >= 0) setTab(errTabIndex);
    }
    const messages = [];
    const extract = (errObj) => {
      if (!errObj || typeof errObj !== 'object') return;
      if (errObj.message && typeof errObj.message === 'string') {
        messages.push(errObj.message);
      } else {
        Object.values(errObj).forEach(extract);
      }
    };
    extract(errs);
    const unique = [...new Set(messages)];
    notify(unique.length ? `Please fix: ${unique.join(' · ')}` : 'Fix the highlighted fields first.', 'warning');
  };
  const onSave = handleSubmit(async (vals) => {
    await save.mutateAsync(quotation ? { ...vals, status: doc?.status === 'Approved' ? 'Approved' : 'Draft' } : vals);
    draftSuppressed.current = true;
    if (quotation) { try { localStorage.removeItem(draftKey); } catch {} }
    await afterChange();
    notify(quotation ? 'Quotation saved as draft' : 'Saved');
    onClose();
  }, invalid);
  const onSaveDraft = handleSubmit(async (vals) => {
    const saved = await save.mutateAsync(quotation ? { ...vals, status: 'Draft' } : vals);
    draftSuppressed.current = true;
    if (quotation) { try { localStorage.removeItem(draftKey); } catch {} }
    await afterChange();
    notify('Quotation saved as draft');
    if (isNew && saved?.name) {
      onClose();
    }
  }, invalid);
  const onComplete = handleSubmit(async (vals) => {
    const saved = await save.mutateAsync(vals);
    await act.mutateAsync({ name: saved.name, action: 'complete' });
    await afterChange();
    notify(`${config.title} completed`);
    onClose();
  }, invalid);
  const onReopen = async () => {
    await act.mutateAsync({ name: doc.name, action: 'reopen' });
    await afterChange();
    notify(`${doc.name} reopened`, 'info');
    onClose();
  };

  const visible = (f) => !f.hidden && (!f.showIf || f.showIf(values, { isNew, doc }));
  const main = config.fields.filter((f) => !f.summary && visible(f));
  const summary = config.fields.filter((f) => f.summary);
  const tables = (config.tables || []).filter((t) => !t.showIf || t.showIf(values, { isNew, doc }));
  const banner = config.banner?.(values);
  const busy = save.isPending || act.isPending;
  const hasPreviousStageRows = (values.items || []).some((row) =>
    row.is_carried_in || row.source_stage === `Stage ${Number(config.stage) - 1}`
  );
  const hasEligiblePreviousStageBatches = (values.items || []).some((row) => row.source_batch);

  const tableView = (t) => {
    const err = tableError(t.name);
    return (
      <Box key={t.name}>
        {err && <Alert severity="error" sx={{ mb: 1.5 }}>{err}</Alert>}
        <ChildTable
          table={t}
          control={control}
          disabled={locked}
          registry={registry}
          setValue={setValue}
          getValues={getValues}
          isNew={isNew}
          doc={doc}
        />
      </Box>
    );
  };

  const isBatch = Boolean(
    config.fullScreen ||
    config.doctype?.includes('Stage') ||
    config.doctype?.includes('Belt Batch')
  );

  const isWideForm = quotation || config.doctype === 'Sales Order';

  return (
    <Dialog
      open={open}
      onClose={busy ? undefined : cancel}
      fullScreen={isBatch}
      fullWidth
      maxWidth={isWideForm ? false : (quotation ? 'xl' : 'lg')}
      scroll="paper"
      sx={isWideForm ? {
        '& .MuiDialog-paper': {
          width: '98vw',
          maxWidth: '1850px',
          m: quotation ? 0.5 : 1,
          height: quotation ? 'calc(100dvh - 16px)' : undefined,
          maxHeight: quotation ? 'calc(100dvh - 16px)' : '96dvh',
          display: quotation ? 'flex' : undefined,
          flexDirection: quotation ? 'column' : undefined,
          overflow: quotation ? 'hidden' : undefined,
        },
      } : undefined}
    >
      <DialogTitle sx={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 1.5, px: 2, py: quotation ? 0.75 : 1.5, flexShrink: 0 }}>
        <Box sx={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 1.5, flex: 1, minWidth: 0 }}>
          <span>{isNew ? `New ${config.title}` : `${config.title} ${doc.name}`}</span>
          {config.completable && !isNew && <Chip size="small" color={doc.is_completed ? 'success' : 'default'} label={doc.is_completed ? 'Completed' : 'Draft'} />}
          {(() => { const s = config.getEffectiveStatus ? config.getEffectiveStatus(doc) : doc?.status; return s ? <Chip size="small" variant="outlined" color={s === "Disapproved" || s === "Rejected" ? "error" : "default"} label={s} /> : null; })()}
        </Box>
        {config.titleActions?.(values, doc)}
        {isBatch && (
          <IconButton onClick={cancel} disabled={busy} size="small" edge="end" sx={{ color: 'text.secondary', ml: 1 }}>
            <CloseRoundedIcon />
          </IconButton>
        )}
      </DialogTitle>
      <DialogContent
        dividers
        sx={{
          px: quotation ? 1.5 : { xs: 1.5, sm: 2.5 },
          py: quotation ? 0.75 : 1.5,
          overflowY: 'auto',
          overflowX: 'hidden',
          display: 'block',
          flexDirection: 'unset',
          flex: 'unset',
          minHeight: 0,
        }}
      >
        <Stack spacing={quotation ? 0.75 : 2}>
          {/* {locked && <Alert severity="info">This document is read-only{doc?.is_completed ? ' because it is completed. An Admin can reopen it.' : '.'}</Alert>} */}
          {banner && <Alert severity={banner.severity}>{banner.text}</Alert>}
          {config.stageBatch && rowsLoading && <Alert severity="info">Loading recipe and available previous-stage batches…</Alert>}
          {config.stageBatch && rowsError && <Alert severity="error">{rowsError}</Alert>}
          {config.stageBatch && config.stage > 1 && values.product && !rowsLoading && !rowsError && hasPreviousStageRows && !hasEligiblePreviousStageBatches && (
            <Alert severity="warning">No eligible previous-stage batches are available. Complete an upstream batch before completing this batch.</Alert>
          )}
          {quotation && draftMessage && <Alert severity="info">{draftMessage}</Alert>}
          {config.header?.(values, doc)}
          <Box sx={{
            display: 'grid',
            gap: quotation ? 1 : 1.5,
            gridTemplateColumns: quotation
              ? { xs: '1fr', sm: 'repeat(2, 1fr)', md: '1.8fr 1.1fr 1fr 1fr 1.1fr' }
              : isBatch
                ? { xs: '1fr', sm: 'repeat(2, 1fr)', md: 'repeat(4, 1fr)', lg: 'repeat(4, 1fr)' }
                : {
                  xs: '1fr',
                  sm: 'repeat(2, 1fr)',
                  md: isWideForm ? 'repeat(4, 1fr)' : 'repeat(3, 1fr)',
                  lg: isWideForm ? 'repeat(5, 1fr)' : 'repeat(3, 1fr)',
                },
            flexShrink: 0,
            ...((isBatch || config.mainFieldFontSize) && {
              '& .MuiInputBase-root, & .MuiInputLabel-root': { fontSize: config.mainFieldFontSize || '0.98rem' },
              '& .MuiInputBase-input': { fontSize: config.mainFieldFontSize || '0.98rem' },
            }),
          }}>
            {main.map((f) => (
              <Box key={f.name} sx={{ gridColumn: (f.type === 'textarea' || f.name === 'remarks' || f.name === 'sales_person') ? (quotation ? '1 / -1' : (isBatch ? '1 / -1' : (isWideForm ? 'span 2' : '1 / -1'))) : undefined }}>
                <Field f={{ ...f, readOnly: f.readOnly || (f.readOnlyOnEdit && !isNew), doctype: config.doctype, docname: doc?.name }} name={f.name} control={control} disabled={locked} setValue={setValue} getValues={getValues} />
              </Box>
            ))}
          </Box>
          {config.tableTabs ? (
            tables.length ? (
              <Box>
                <Tabs value={Math.min(tab, tables.length - 1)} onChange={(_, v) => setTab(v)} sx={{ mb: 2 }}>
                  {tables.map((t) => (
                    <Tab
                      key={t.name}
                      label={
                        <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.8 }}>
                          <span>{t.label}</span>
                          {tableError(t.name) && (
                            <Chip size="small" color="error" label="!" sx={{ height: 18, width: 18, fontSize: 11, '& .MuiChip-label': { px: 0 } }} />
                          )}
                        </Box>
                      }
                      sx={tableError(t.name) ? { color: 'error.main' } : undefined}
                    />
                  ))}
                </Tabs>
                {tableView(tables[Math.min(tab, tables.length - 1)])}
              </Box>
            ) : (config.tableTabsEmpty ?? 'Choose a product to see its stages.') ? <Typography color="text.secondary">{config.tableTabsEmpty ?? 'Choose a product to see its stages.'}</Typography> : null
          ) : (
            tables.map((t) => (
              <Box key={t.name} sx={{
                flex: quotation ? 1 : undefined,
                minHeight: 0,
                display: 'flex',
                flexDirection: 'column',
                ...(isBatch && {
                  '& .MuiTableCell-root': { fontSize: '0.86rem' },
                  '& .MuiTableCell-head': { fontSize: '0.86rem', fontWeight: 700 },
                  '& .MuiInputBase-root': { fontSize: '0.86rem', height: 35 },
                  '& .MuiInputBase-input': { fontSize: '0.86rem' },
                }),
              }}>
                <Typography variant="subtitle2" sx={{ mb: quotation ? 0.25 : 1, fontSize: quotation ? '0.82rem' : (isBatch ? '0.94rem' : undefined), fontWeight: 700 }}>{t.label}</Typography>
                {tableView(t)}
              </Box>
            ))
          )}
          {summary.length > 0 && (
            <Paper variant="outlined" sx={{ p: quotation ? 0.75 : 2, bgcolor: '#eef6f4', borderRadius: 1.5, flexShrink: 0, mt: quotation ? 'auto' : undefined }}>
              <Typography variant="caption" sx={{ fontWeight: 700, mb: quotation ? 0.5 : 1.5, display: 'block', color: '#17383e', textTransform: 'uppercase', letterSpacing: 0.5 }}>
                {config.summaryTitle || 'Summary'}
              </Typography>
              <Box
                sx={{
                  display: 'grid',
                  gap: quotation ? 0.75 : 2,
                  gridTemplateColumns: {
                    xs: 'repeat(2, 1fr)',
                    sm: 'repeat(4, 1fr)',
                    md: isBatch ? `repeat(${Math.min(summary.length, 6)}, 1fr)` : `repeat(${config.summaryColumns || Math.min(summary.length, 8)}, 1fr)`,
                  },
                  ...(isBatch && {
                    '& .MuiInputBase-root, & .MuiInputLabel-root': { fontSize: '0.92rem' },
                    '& .MuiInputBase-input': { fontSize: '0.92rem' },
                  }),
                }}
              >
                {summary.map((f) => (
                  <Field
                    key={f.name}
                    f={{ ...f, readOnly: f.editable ? false : true }}
                    name={f.name}
                    control={control}
                    disabled={locked}
                  />
                ))}
              </Box>
            </Paper>
          )}
        </Stack>
      </DialogContent>
      <DialogActions sx={{ px: 2, py: quotation ? 0.75 : 2, flexShrink: 0 }}>
        <Button onClick={cancel} disabled={busy}>{quotation ? 'Cancel' : 'Close'}</Button>
        {config.completable && !isNew && doc.is_completed && isAdmin && <Button color="warning" onClick={onReopen} disabled={busy}>Reopen</Button>}
        {!locked && quotation && (
          <Button variant="outlined" color="primary" onClick={onSaveDraft} disabled={busy}>
            Save as Draft
          </Button>
        )}
        {!locked && (
          <Button variant={quotation ? 'contained' : 'outlined'} onClick={onSave} disabled={busy}>
            {quotation ? 'Save & Close' : 'Save'}
          </Button>
        )}
        {!locked && config.completable && <Button variant="contained" onClick={onComplete} disabled={busy}>Save and complete</Button>}
      </DialogActions>
    </Dialog>
  );
}
