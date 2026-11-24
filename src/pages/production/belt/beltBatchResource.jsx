import React from 'react';
import { Box, Button, Chip } from '@mui/material';
import { call, runAction, getDoc } from '../../../api/client';
import { db } from '../../../db/dexie';
import { todayISO } from '../../../lib/format';
import {
  beltBatchCalc,
  beltStageCalc,
  beltStageRows,
  loadBeltBatchRows,
  BELT_TYPES,
  BELT_PROCESSES,
  BELT_STAGE_LABELS,
} from './beltBatchLogic';

const t = (name, label, x = {}) => ({ name, label, type: 'text', ...x });
const num = (name, label, x = {}) => ({ name, label, type: 'number', ...x });
const cur = (name, label, x = {}) => ({ name, label, type: 'currency', ...x });
const date = (name, label, x = {}) => ({ name, label, type: 'date', default: todayISO, ...x });
const link = (name, label, master, x = {}) => ({ name, label, type: 'link', master, ...x });
const sel = (name, label, options, x = {}) => ({ name, label, type: 'select', options, ...x });
const ro = (f) => ({ ...f, readOnly: true });
const sum = (f) => ({ ...f, readOnly: true, summary: true, default: () => 0 });
const col = (field, label, type) => ({ field, label, type });
const status = { field: 'is_completed', label: 'Status', type: 'doc-status' };
const employee = () => link('employee', 'Employee / Operator', 'Employee', { filter: (r) => r.status === 'Active' && /belt|bond|coat|roll/i.test(String(r.department || '')) });
const rejectionReason = () => link('rejection_reason', 'Rejection Reason', 'Rejection Reason', { filter: (r) => Number(r.is_active) === 1 });
const rejectionStatuses = ['Pending Inspection', 'Rework', 'Scrap', 'Inspection Hold'];

const BELT_STAGE_TITLES = {
  1: 'Stage 1 (Roll creation) batch',
  2: 'Stage 2 (Roll Sizing) batch',
  3: 'Stage 3 (Roll Finished) batch',
  4: 'Stage 4 (Charges) batch',
};

const BELT_STAGE_PLURALS = {
  1: 'Stage 1 (Roll creation) batches',
  2: 'Stage 2 (Roll Sizing) batches',
  3: 'Stage 3 (Roll Finished) batches',
  4: 'Stage 4 (Charges) batches',
};

const beltItemFields = (stage) => [
  ...(stage > 1 ? [
    ro(t('source_batch', 'Previous-stage batch', { minWidth: 130 })),
    ro(num('batch_available_qty', 'Batch qty', { dp: 5, fixedDp: 5, minWidth: 80 })),
    ro(num('batch_consumed_qty', 'Consumed qty', { dp: 5, fixedDp: 5, minWidth: 80 })),
    ro(num('batch_remaining_qty', 'Remaining qty', { dp: 5, fixedDp: 5, minWidth: 80 })),
  ] : []),
  link('process', 'Process', 'Process', { readOnly: true, minWidth: 200 }),
  link('product', 'Product', 'Product', { readOnly: true, minWidth: 280 }),
  ro(num('per_unit_utilization', 'Per unit', { dp: 5, fixedDp: 5, minWidth: 75 })),
  ro(num('total_utilization', 'Estimate', { dp: 5, fixedDp: 5, minWidth: 75 })),
  num('actual_utilization', 'Select qty', { dp: 5, fixedDp: 5, minWidth: 80 }),
  ro(cur('unit_price', 'Unit price', { dp: 5, fixedDp: 5, minWidth: 80 })),
  ro(cur('actual_amount', 'Actual amount', { dp: 5, fixedDp: 5, minWidth: 85 })),
  cur('extra_cost', 'Extra cost/pc', { dp: 5, fixedDp: 5, minWidth: 80 }),
];

/**
 * Process-specific Stage Config matching PU Batch format exactly
 * @param {1|2|3|4} stage
 */
export const beltStageConfig = (stage) => ({
  doctype: 'Belt Batch',
  stageBatch: true,
  stage,
  title: BELT_STAGE_TITLES[stage] || `Stage ${stage} batch`,
  plural: BELT_STAGE_PLURALS[stage] || `Stage ${stage} batches`,
  completable: true,
  runAction: async (name, action, docValues) => {
    if (action === 'complete') {
      return call('clssurya.api.set_belt_batch_completion', { name, is_completed: 1 });
    }
    if (action === 'reopen') {
      return call('clssurya.api.set_belt_batch_completion', { name, is_completed: 0 });
    }
    return await runAction('Belt Batch', name, action);
  },
  summaryTitle: 'Live cost',
  filter: { process_step: stage },
  filterRows: (r) => (Number(r.stage || r.process_step) || 1) === stage,
  newDoc: () => ({ stage, process_step: stage, current_process: BELT_STAGE_LABELS[stage] }),
  transformRows: (allRows) =>
    allRows.filter((r) => (Number(r.stage || r.process_step) || 1) === stage),
  beforeSave: (payload) => {
    const clean = {
      stage,
      process_step: stage,
      current_process: BELT_STAGE_LABELS[stage],
      ...payload,
    };
    if (clean.items) {
      clean.items = clean.items.map((row) => ({
        ...row,
        process: '', // Clear non-existent process link to satisfy Frappe foreign-key Link validation
        product: row.is_carried_in ? (clean.product || row.product) : row.product,
      }));
    }
    return clean;
  },

  fields: [
    ro(t('name', 'Process Entry ID', { readOnly: true, showIf: (_, { isNew }) => !isNew })),
    num('stage', 'Stage', { default: () => stage, hidden: true }),
    num('process_step', 'Process Step', { default: () => stage, hidden: true }),
    t('current_process', 'Current Process', { default: () => BELT_STAGE_LABELS[stage], hidden: true }),
    link('product', stage === 4 ? 'Finished belt product' : 'Belt product to produce', 'Product', {
      required: true,
      minWidth: 240,
      filter: (r) => (r.product_type === 'Finished' || r.product_type === 'Semi') && r.finished_good_type === 'Belt' && Number(r.total_steps) >= stage,
      onChange: async (row, { values, setValue }) => {
        if (!values.product) return;
        try {
          const p = (await db.table('Product').get(values.product)) || (await getDoc('Product', values.product));
          if (p) {
            setValue('belt_type', p.belt_type || 'Grommed');
            setValue('belt_color', p.belt_color || 'Brown');
            setValue('length', p.belt_length !== undefined && p.belt_length !== null ? p.belt_length : '');
            setValue('width', p.belt_width !== undefined && p.belt_width !== null ? p.belt_width : '');
            setValue('holes', p.hole !== undefined && p.hole !== null ? p.hole : '');
            if (p.size !== undefined && p.size !== null) setValue('size', p.size);
            setValue('ratio', p.ratio || 1);
            setValue('total_processes', Number(p.total_processes) || 4);
          }
        } catch (_) { }
      },
    }),
    sel('belt_color', 'Belt Color', ['Brown', 'Black'], { default: () => 'Brown' }),
    num('quantity', 'Quantity produced', { positive: true }),
    date('posting_date', 'Date'),
    employee(),
    { name: 'machine', label: 'Machine', type: 'link', doctype: 'CNC Machine' },
    sel('shift', 'Shift', ['Morning', 'Evening', 'Night'], { default: () => 'Morning' }),
    ...(stage <= 2 ? [sel('sheet_material', 'Material Selection (Nylon Sheet / Fabric)', ['Oriented Sheet', 'Unoriented Sheet', 'White Fabric'], { default: () => 'Oriented Sheet' })] : []),
    ...(stage === 3 ? [num('roll_consumed', 'Roll Consumption (Meters)', { positive: true }), t('roll_id', 'Roll ID / Reference')] : []),
    ...(stage === 2 ? [num('size', 'Size')] : []),
    ...(stage === 2 ? [num('length', 'Length')] : []),
    ...(stage === 2 ? [num('width', 'Width')] : []),
    ...(stage === 2 ? [num('holes', 'Hole')] : []),
    num('rejection_percent', 'Rejection %', { max: 99.99 }),
    num('input_qty', 'Input Quantity', { min: 0 }),
    num('rejected_qty', 'Rejected Quantity', { min: 0 }),
    ro(num('pending_qty', 'Pending Quantity')),
    rejectionReason(),
    sel('rejection_status', 'Rejection Status', rejectionStatuses, { default: () => 'Pending Inspection' }),
    sum(cur('carried_cost', 'Carried cost')),
    sum(cur('added_cost', 'Added cost')),
    ...(stage === 4 ? [sum(cur('charge_total', 'Charges'))] : []),
    sum(cur('rejection_amount', 'Rejection')),
    sum(cur('batch_total', 'Batch total')),
    sum(cur('unit_cost', 'Unit cost', { dp: 3 })),
    t('remarks', 'Remarks'),
  ],

  tables: [
    {
      name: 'items',
      label:
        stage === 1
          ? 'Roll Creation Materials'
          : stage === 2
            ? 'Previous-stage batches and roll sizing materials'
            : stage === 3
              ? 'Previous-stage batches and finishing materials'
              : 'Previous-stage batches and charges',
      empty: stage > 1 ? 'No previous-stage batches are available yet.' : 'Add materials for this production stage.',
      fields: beltItemFields(stage),
      noAdd: stage > 1,
    },
    ...(stage === 4
      ? [
        {
          name: 'charges',
          label: 'Charges',
          noAdd: false,
          fields: [
            link('charge', 'Charge', 'Charge', { readOnly: true }),
            cur('per_unit_price', 'Per unit'),
            sel('calculation_basis', 'Basis', ['Per Piece', 'Per Meter', 'Fixed']),
            ro(cur('amount', 'Amount')),
          ],
        },
      ]
      : []),
  ],

  compute: (v) => {
    const result = beltStageCalc(stage, v);
    const good = Number(v.quantity) || 0;
    const rejected = Number(v.rejected_qty) || 0;
    const input = Math.max(Number(v.input_qty) || 0, good + rejected);
    result.top = { ...result.top, input_qty: input, pending_qty: Math.max(0, input - good - rejected) };
    return result;
  },
  loadKey: (v) => (v.product ? `${v.product}|${v.quantity || 0}|${v.size || ''}|${stage}` : null),
  loadRows: beltStageRows(stage),
  columns: [
    col('name', 'Process Entry ID'),
    col('product', 'Product'),
    col('belt_color', 'Color'),
    col('quantity', 'Quantity', 'number'),
    col('machine', 'Machine'),
    col('operator', 'Operator'),
    col('shift', 'Shift'),
    col('unit_cost', 'Unit cost', 'currency'),
    col('batch_total', 'Batch total', 'currency'),
    status,
  ],
  validate: (v) => {
    const e = {};
    const numFields = ['quantity', 'rejection_percent'];
    numFields.forEach((f) => {
      if (v[f] !== undefined && isNaN(Number(v[f]))) {
        e[f] = 'Expected number, received NaN';
      }
    });
    return e;
  },
});

export const BELT_STAGE_CONFIGS = [
  beltStageConfig(1),
  beltStageConfig(2),
  beltStageConfig(3),
  beltStageConfig(4),
];

// Fallback config for unified routing
export const beltBatchConfig = BELT_STAGE_CONFIGS[0];
