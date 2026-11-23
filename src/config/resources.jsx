import { beltBatchConfig } from '../pages/production/belt/beltBatchResource';
/**
 * One config per screen. CrudPage + DocForm turn these into list, form, validation and live maths.
 * @typedef {{name:string,label:string,type?:string,master?:string,doctype?:string,filter?:Function,required?:boolean,
 *   readOnly?:boolean,readOnlyOnEdit?:boolean,summary?:boolean,positive?:boolean,showIf?:Function,options?:string[]}} FieldConfig
 */
import React from 'react';
import { enhanceQuotation, quotationMasters, getEffectiveQuotationStatus, fetchProductInfo, setProduct } from '../pages/quotation/quotationFeatures';
import { Box, Button, Chip, LinearProgress, Stack, Typography } from '@mui/material';
import AssignmentReturnIcon from '@mui/icons-material/AssignmentReturn';
import OpenInNewIcon from '@mui/icons-material/OpenInNew';
import DownloadRoundedIcon from '@mui/icons-material/DownloadRounded';
import { call, deleteDoc, getDoc, insertDoc, runAction, updateDoc } from '../api/client';
import { db } from '../db/dexie';
import { purchaseCalc, salesCalc, stageCalc, computeQuotationPR } from '../lib/formulas';
import { generateQuotationPDF, generateSalesOrderPDF, generateDispatchPDF, generateGoodsReceiptPDF } from '../lib/pdfUtils';

import QtyDialog from '../components/QtyDialog';
import ReturnDialog from '../components/ReturnDialog';
import GoodsReceiptDialog from '../components/GoodsReceiptDialog';
import { todayISO } from '../lib/format';
import QuotationVersionBar, { openQuotation } from '../pages/quotation/QuotationVersionBar';

// ---- field helpers ---------------------------------------------------------
const t = (name, label, x = {}) => ({ name, label, type: 'text', ...x });
const num = (name, label, x = {}) => ({ name, label, type: 'number', ...x });
const cur = (name, label, x = {}) => ({ name, label, type: 'currency', ...x });
const date = (name, label, x = {}) => ({ name, label, type: 'date', default: todayISO, ...x });
const link = (name, label, master, x = {}) => ({ name, label, type: 'link', master, ...x });
const sel = (name, label, options, x = {}) => ({ name, label, type: 'select', options, ...x });
const ro = (f) => ({ ...f, readOnly: true });
const sum = (f) => ({ ...f, readOnly: true, summary: true, default: () => 0 });
const status = { field: 'is_completed', label: 'Status', type: 'doc-status' };
const employeeField = (department) => link('employee', 'Employee / Operator', 'Employee', {
  filter: (row) => {
    const value = String(row.department || '').toLowerCase();
    const aliases = { PU: ['pu'], CNC: ['cnc', 'grind'], Belt: ['belt', 'bond', 'coat', 'roll'] }[department] || [];
    return row.status === 'Active' && (!department || aliases.some((part) => value.includes(part)));
  },
});
const rejectionReasonField = () => link('rejection_reason', 'Rejection Reason', 'Rejection Reason', { filter: (row) => Number(row.is_active) === 1 });
const rejectionStatuses = ['Pending Inspection', 'Rework', 'Scrap', 'Inspection Hold', 'Approved Rejection'];
const productionRejectionStatuses = rejectionStatuses.filter((status) => status !== 'Approved Rejection');
const workflowStatus = {
  field: 'status',
  label: 'Status',
  type: 'status',
};
const col = (field, label, type) => ({ field, label, type });


// ---- simple masters --------------------------------------------------------
const simple = (doctype, nameField, title, x = {}) => ({
  doctype, master: true, title, plural: x.plural,
  fields: [t(nameField, `${title} Name`, { required: true, readOnlyOnEdit: true })],
  columns: [col(nameField, `${title} Name`)],
});
const contact = [t('gstin', 'GSTIN'), t('state', 'State'), t('phone', 'Phone'), { name: 'address', label: 'Address', type: 'textarea' }];
const contactCols = [col('name', 'Vendor Name'), col('gstin', 'GST NO'), col('state', 'State'), col('phone', 'Phone')];
const customerCols = [col('name', 'Customer Name'), col('gstin', 'GST NO'), col('city', 'City'), col('mobile', 'Mobile'), col('total_outstanding', 'Outstanding', 'currency')];

export const currency = {
  doctype: 'Currency',
  master: true,
  title: 'Currency',
  plural: 'Currencies',
  fields: [
    t('currency_name', 'Currency Code / Name (e.g. USD, EUR, INR)', {
      required: true,
      readOnlyOnEdit: true,
      onChange: (vals) => {
        if (vals && typeof vals === 'object') {
          vals.name = vals.currency_name;
        }
      },
    }),
    t('symbol', 'Symbol', { required: false }),
    { name: 'enabled', label: 'Enabled', type: 'check', default: () => 1 },
  ],
  columns: [
    col('name', 'Currency Code'),
    col('currency_name', 'Currency Name'),
    col('symbol', 'Symbol'),
  ],
  beforeSave: (doc) => {
    if (!doc.currency_name && doc.name) doc.currency_name = doc.name;
    if (!doc.name && doc.currency_name) doc.name = doc.currency_name;
    return doc;
  },
};

const uom = { ...simple('UOM', 'uom_name', 'UOM'), plural: 'Units of Measure' };

const process = { ...simple('Process', 'process_name', 'Process'), plural: 'Process' };

const category = {
  doctype: 'Category', master: true, title: 'Category', plural: 'Categories',
  fields: [
    t('category_name', 'Category Name', { required: true, readOnlyOnEdit: true }),
    num('max_purchase_qty', 'Max Purchase Qty Limit (Approval threshold)'),
  ],
  columns: [
    col('category_name', 'Category Name'),
    col('max_purchase_qty', 'Max Purchase Limit', 'number'),
  ],
};

const charge = { ...simple('Charge', 'charge_name', 'Charge'), subtitle: 'Labour, electricity and other Stage 3 charges.' };

const vendor = { doctype: 'Vendor', master: true, title: 'Vendor', fields: [t('vendor_name', 'Vendor name', { required: true, readOnlyOnEdit: true }), ...contact], columns: contactCols, subtitle: 'State decides CGST + SGST or IGST on purchases.' };

const customer = {
  doctype: 'Customer',
  master: true,
  title: 'Customer',
  fields: [
    t('customer_name', 'Customer name', { required: true, readOnlyOnEdit: true }),
    t('gstin', 'GSTIN'),
    t('pan', 'PAN'),
    t('mobile', 'Mobile'),
    t('email', 'Email'),
    t('city', 'City'),
    t('state', 'State'),
    { name: 'address', label: 'Address', type: 'textarea' },
    link('sales_person', 'Sales Person', 'Sales Person'),
    ro(cur('total_outstanding', 'Total Outstanding')),
  ],
  columns: customerCols,
};

const salesPerson = {
  doctype: 'Sales Person',
  master: true,
  title: 'Sales Person',
  plural: 'Sales Persons',
  subtitle: 'Sales representatives and employee profile management.',
  fields: [
    t('sales_person_name', 'Sales Person Name', { required: true }),
    t('employee_id', 'Employee ID'),
    t('email', 'Email Address'),
    t('mobile_no', 'Mobile Number'),
  //link('assigned_user', 'Linked Frappe User', 'User'),
  //sel('status', 'Status', ['Active', 'Inactive'], { default: () => 'Active' }),
    date('joining_date', 'Joining Date'),
    { name: 'address', label: 'Address', type: 'textarea' },
  ],
  columns: [
    col('sales_person_name', 'Name'),
    col('employee_id', 'Employee ID'),
    col('email', 'Email'),
    col('mobile_no', 'Mobile'),
    col('status', 'Status'),
  ],
};

const employee = {
  doctype: 'Employee', master: true, title: 'Employee', plural: 'Employees',
  subtitle: 'Central factory employee directory used by production and rejection records.',
  fields: [
    t('employee_name', 'Employee Name', { required: true }),
    t('department', 'Department', { required: true }),

    t('mobile_no', 'Mobile Number'),
    t('email', 'Email'),
    { name: 'joining_date', label: 'Joining Date', type: 'date' },
    sel('employee_type', 'Employee Type', ['Permanent', 'Contract', 'Temporary', 'Other']),
    sel('status', 'Status', ['Active', 'Inactive'], { default: () => 'Active', required: true }),
    { name: 'remarks', label: 'Remarks', type: 'textarea' },
  ],
  columns: [col('name', 'Employee ID'), col('employee_name', 'Name'), col('department', 'Department'), col('mobile_no', 'Mobile'), col('status', 'Status')],
};

const rejectionReason = {
  doctype: 'Rejection Reason', master: true, title: 'Rejection Reason', plural: 'Rejection Reasons',
  fields: [t('reason_name', 'Reason', { required: true }), { name: 'description', label: 'Description', type: 'textarea' }, { name: 'is_active', label: 'Active', type: 'check', default: () => 1 }],
  columns: [col('reason_name', 'Reason'), col('description', 'Description'), col('is_active', 'Active')],
};

const rejectionEntry = {
  doctype: 'Rejection Entry', title: 'Rejection Entry', plural: 'Rejection Entries',
  createDisabled: true, deleteDisabled: true,
  subtitle: 'Centralized rejection history linked to the production operation that recorded it.',
  fields: [
    date('rejection_date', 'Rejection Date', { required: true }), t('department', 'Department', { required: true }),
    sel('production_type', 'Production Type', ['Belt Production', 'PU Production', 'Bonding', 'Roll Formation', 'Coating', 'CNC Parting', 'CNC Operation', 'External Grinding'], { required: true }),
    t('production_reference', 'Production Order / Job Reference'), link('product', 'Product', 'Product'), t('batch_id', 'Batch ID'),
    link('process', 'Process / Operation', 'Process'), link('machine', 'Machine', 'CNC Machine'), employeeField(),
    sel('shift', 'Shift', ['Morning', 'Evening', 'Night']),
    num('input_qty', 'Input Quantity', { min: 0 }), num('good_qty', 'Good Quantity', { min: 0 }), num('rejected_qty', 'Rejected Quantity', { min: 0, required: true }), num('pending_qty', 'Pending Quantity', { min: 0 }),
    link('uom', 'UOM', 'UOM'), rejectionReasonField(), sel('rejection_status', 'Rejection Status', rejectionStatuses, { default: () => 'Pending Inspection', required: true }),
    ro(t('source_doctype', 'Source DocType')), ro(t('source_name', 'Source Document')),
    { name: 'remarks', label: 'Remarks', type: 'textarea' }, { name: 'attachment', label: 'Attachment / Image', type: 'image', minWidth: 250 },
  ],
  compute: (v) => {
    const input = Number(v.input_qty) || 0;
    return { top: input ? { pending_qty: Math.max(0, input - (Number(v.good_qty) || 0) - (Number(v.rejected_qty) || 0)) } : {} };
  },
  validate: (v) => {
    const e = {};
    const input = Number(v.input_qty) || 0;
    const total = (Number(v.good_qty) || 0) + (Number(v.rejected_qty) || 0) + (Number(v.pending_qty) || 0);
    if ((Number(v.rejected_qty) || 0) > 0 && !input) e.input_qty = 'Enter Input Quantity when recording rejected quantity.';
    if (input && total > input) e.input_qty = 'Good + Rejected + Pending cannot exceed Input.';
    return e;
  },
  columns: [col('name', 'Rejection ID'), col('rejection_date', 'Date', 'date'), col('department', 'Department'), col('production_type', 'Production Type'), col('product', 'Product'), col('employee', 'Employee'), col('rejected_qty', 'Rejected Qty', 'number'), col('rejection_reason', 'Reason'), col('rejection_status', 'Status')],
};

// ---- Product (with its BOM inside) -----------------------------------------
const raw = (r) => r.product_type === 'Raw';
const bomRow = (extra = []) => [link('process', 'Process', 'Process'), link('product', 'Raw material', 'Product', { filter: (r) => r.product_type === 'Raw' || r.product_type === 'Semi', required: true, minWidth: 220 }), num('per_unit_utilization', 'Per-unit utilization', { positive: true }), ...extra];
const BOM_TABLES = ['stage1_items', 'stage2_items', 'stage3_items', 'stage3_charges', 'belt_p1_items', 'belt_p2_items', 'belt_p3_items', 'belt_p4_charges'];
const steps = (v) => (v?.product_type && v.product_type !== 'Raw' ? Number(v.total_steps) || 3 : 0);
const isBelt = (v) => (v?.product_type === 'Finished' || v?.product_type === 'Semi') && v?.finished_good_type === 'Belt';
const beltSteps = (v) => Number(v?.total_steps) || 4;

const product = {
  doctype: 'Product', master: true, title: 'Product', tableTabs: true,
  tableTabsEmpty: 'Raw products do not use a recipe. Select Product type "Semi" or "Finished" to configure production stages.',
  subtitle: 'Raw, semi-finished and finished products. Production recipes are stored separately for belts and in BOM for other products.',
  fields: [
    t('product_name', 'Product name', { required: true }),
    { name: 'description', label: 'Description', type: 'textarea' },
    { name: 'image', label: 'Product image', type: 'image' },
    t('product_code', 'Product code', { required: true, readOnlyOnEdit: true }),
    t('production_code', 'Production Code', { required: false }),
    t('company_code', 'Company Code', { required: false, placeholder: 'Our company code' }),
    t('competitor_company', 'Competitor Company', { required: false, placeholder: 'e.g. Gates / Contitech / Fenner / Optibelt' }),
    t('competitor_company_code', 'Competitor Product Code (Mapping)', { required: false, placeholder: 'Competitor / External product code' }),
    sel('product_type', 'Product type', ['Raw', 'Semi', 'Finished'], { required: true, default: () => 'Raw' }),
    sel('finished_good_type', 'Finished Good Type', ['PU', 'Belt'], {
      showIf: (v) => v.product_type === 'Finished' || v.product_type === 'Semi',
      default: () => 'PU',
      onChange: (proxy) => {
        if (proxy.finished_good_type === 'Belt') {
          proxy.total_steps = 4;
        } else if (proxy.finished_good_type === 'PU') {
          proxy.total_steps = 3;
        }
      },
    }),
    sel('belt_type', 'Belt Type', [
      'Grommed with Aluminium Patti',
      'Grommed Band',
      'Upper Belt',
      'Lower Belt',
      'Grommed',
      'Standard Belt',
      'Other',
    ], {
      showIf: (v) => (v.product_type === 'Finished' || v.product_type === 'Semi') && v.finished_good_type === 'Belt',
      default: () => 'Grommed',
    }),
    sel('belt_color', 'Belt Color', ['Brown', 'Black'], {
      showIf: (v) => (v.product_type === 'Finished' || v.product_type === 'Semi') && v.finished_good_type === 'Belt',
      default: () => 'Brown',
    }),
    num('belt_length', 'Length', {
      default: () => 0,
      showIf: (v) => v.product_type === 'Finished' && v.finished_good_type === 'Belt',
    }),
    num('belt_width', 'Width', {
      default: () => 0,
      showIf: (v) => v.product_type === 'Finished' && v.finished_good_type === 'Belt',
    }),
    num('hole', 'Hole', {
      default: () => 0,
      showIf: (v) => v.product_type === 'Finished' && v.finished_good_type === 'Belt',
    }),
    // purchase_uom and production_uom removed for Belt products
    link('category', 'Category', 'Category'),
    link('uom', 'UOM', 'UOM', { required: true }),
    sel('total_steps', 'BOM Stages (Total steps)', [
      { value: 1, label: '1 Stage (Insert only)' },
      { value: 2, label: '2 Stages (Insert & Casting)' },
      { value: 3, label: '3 Stages (Insert, Casting & CNC / Charge)' },
    ], {
      showIf: (v) => v.product_type && v.product_type !== 'Raw' && v.finished_good_type !== 'Belt',
      default: () => 3,
    }),
    sel('total_steps', 'Production Stages (Total steps)', [
      { value: 1, label: 'Stage 1 (Roll Creation)' },
      { value: 2, label: 'Stage 2 (Roll Creation, Roll Sizing)' },
      { value: 3, label: 'Stage 3 (Roll Sizing, Finished & Charge)' },
      { value: 4, label: 'Stage 4 (Roll Creation, Roll Sizing, Roll Finished, Charges)' },
    ], {
      showIf: (v) => (v.product_type === 'Finished' || v.product_type === 'Semi') && v.finished_good_type === 'Belt',
      default: () => 4,
    }),
    num('max_purchase_qty', 'Max Purchase Qty Limit (Approval threshold)'),
    num('low_stock_limit', 'Low stock limit'),
    num('high_stock_limit', 'High stock limit'),
    { name: 'is_scrap', label: 'Scrap / wastage product', type: 'check' },
    { name: 'allow_negative_stock', label: 'Allow negative stock', type: 'check' },
  ],
  tables: [
    {
      name: 'stage1_items',
      label: 'BOM - Stage 1 (Insert Making)',
      empty: 'Add Stage 1 raw materials and optional scrap/wastage product.',
      fields: bomRow([link('wastage_product', 'Wastage scrap product', 'Product', { filter: (r) => !r.is_scrap, minWidth: 200 })]),
      showIf: (v) => steps(v) >= 1 && v.finished_good_type !== 'Belt',
      newRow: () => ({ per_unit_utilization: '' }),
    },
    {
      name: 'stage2_items',
      label: 'BOM - Stage 2 (PU Casting)',
      empty: 'Add Stage 2 raw materials.',
      fields: [
        link('process', 'Process', 'Process'),
        link('product', 'Material', 'Product', { filter: (r) => r.product_type === 'Raw' || r.product_type === 'Semi', required: true, minWidth: 220 }),
        num('per_unit_utilization', 'Per-unit utilization', { positive: true }),
        num('ratio', 'Ratio', { positive: true }),
      ],
      showIf: (v) => steps(v) >= 2 && v.finished_good_type !== 'Belt',
      newRow: () => ({ per_unit_utilization: '', ratio: '' }),
    },
    {
      name: 'stage3_charges',
      label: 'BOM - Stage 3 (CNC / Charge)',
      empty: 'Add Stage 3 charges (e.g. Labour, Electricity, Finishing).',
      fields: [
        link('charge', 'Charge', 'Charge', { required: true, minWidth: 200 }),
        cur('per_unit_price', 'Price per unit', { positive: true }),
        { name: 'in_tooling_base', label: 'In tooling base', type: 'check' },
      ],
      showIf: (v) => steps(v) >= 3 && v.finished_good_type !== 'Belt',
      newRow: () => ({ per_unit_price: '', in_tooling_base: 0 }),
    },
    {
      name: 'belt_p1_items',
      label: 'Belt Production - Stage 1 (Roll Creation)',
      empty: 'Configure Stage 1 roll creation materials.',
      fields: [
        link('process', 'Process', 'Process'),
        link('product', 'Raw material', 'Product', { filter: (r) => r.product_type === 'Raw' || r.product_type === 'Semi', required: true, minWidth: 220 }),
        num('per_unit_utilization', 'Per-unit utilization', { positive: true }),
      ],
      showIf: (v) => isBelt(v) && [1, 2, 4].includes(beltSteps(v)),
      newRow: () => ({ per_unit_utilization: '' }),
    },
    {
      name: 'belt_p2_items',
      label: 'Belt Production - Stage 2 (Roll Sizing)',
      empty: 'Configure Stage 2 roll sizing materials.',
      fields: [
        link('process', 'Process', 'Process'),
        link('product', 'Raw material', 'Product', { filter: (r) => r.product_type === 'Raw' || r.product_type === 'Semi', required: true, minWidth: 220 }),
        num('ratio', 'Ratio', { positive: true }),
      ],
      showIf: (v) => isBelt(v) && [2, 3, 4].includes(beltSteps(v)),
      newRow: () => ({ ratio: '' }),
    },
    {
      name: 'belt_p3_items',
      label: 'Belt Production - Stage 3 (Roll Finished)',
      empty: 'Configure Stage 3 roll finished materials.',
      fields: [
        link('process', 'Process', 'Process'),
        link('product', 'Raw material', 'Product', { filter: (r) => r.product_type === 'Raw' || r.product_type === 'Semi', required: true, minWidth: 220 }),
        sel('calculation_type', 'Calculation Type', ['Hole', 'Quantity'], { default: () => 'Quantity' }),
        num('ratio', 'Ratio', { positive: true }),
      ],
      showIf: (v) => isBelt(v) && [3, 4].includes(beltSteps(v)),
      newRow: () => ({ calculation_type: 'Quantity', ratio: '' }),
    },
    {
      name: 'belt_p4_charges',
      label: 'Belt Production - Stage 4 (Charges)',
      empty: 'Configure Stage 4 charges.',
      fields: [
        link('charge', 'Charge', 'Charge', { required: true, minWidth: 200 }),
        cur('per_unit_price', 'Per-unit price', { positive: true }),
        { name: 'in_tooling_base', label: 'In tooling base', type: 'check' },
      ],
      showIf: (v) => isBelt(v) && [3, 4].includes(beltSteps(v)),
      newRow: () => ({ per_unit_price: 10, in_tooling_base: 0 }),
    },
  ],
  compute: (v) => {
    if (!isBelt(v)) return {};
    const holeCount = Number(v.hole) || 0;
    const p3 = (v.belt_p3_items || []).map((row) => {
      const ratio = Number(row.ratio) || 0;
      const calcType = row.calculation_type || 'Quantity';
      const output = calcType === 'Hole' ? holeCount * ratio : ratio;
      return {
        ...row,
        per_unit_utilization: output,
      };
    });
    return {
      rows: {
        belt_p3_items: p3,
      },
    };
  },
  validate: (v) => {
    const e = {};
    if (v.product_type && v.product_type !== 'Raw') {
      const isB = isBelt(v);
      const numSteps = Number(v.total_steps) || (isB ? 4 : 3);
      if (!isB) {
        if (![1, 2, 3].includes(numSteps)) e.total_steps = 'Select 1, 2 or 3 stages';
        if (numSteps >= 1 && !v.stage1_items?.length) e.stage1_items = 'Add Stage 1 BOM rows';
        if (numSteps >= 2 && !v.stage2_items?.length) e.stage2_items = 'Add Stage 2 BOM rows';
        if (numSteps >= 3 && !v.stage3_charges?.length) e.stage3_charges = 'Add Stage 3 charges';
      } else {
        if (![1, 2, 3, 4].includes(numSteps)) e.total_steps = 'Select 1, 2, 3 or 4 stages';
        if ([1, 2, 4].includes(numSteps) && !v.belt_p1_items?.length) e.belt_p1_items = 'Add Belt Production Stage 1 rows';
        if ([2, 3, 4].includes(numSteps) && !v.belt_p2_items?.length) e.belt_p2_items = 'Add Belt Production Stage 2 rows';
        if ([3, 4].includes(numSteps) && !v.belt_p3_items?.length) e.belt_p3_items = 'Add Belt Production Stage 3 rows';
        if ([3, 4].includes(numSteps) && !v.belt_p4_charges?.length) e.belt_p4_charges = 'Add Stage 4 (Charges) rows';
      }
    }
    return e;
  },
  companion: {
    doctype: 'BOM',
    doctypes: ['BOM', 'Belt Production'],
    tables: BOM_TABLES,
    async load(row) {
      const isBelt = row.finished_good_type === 'Belt';
      let recipe = isBelt ? await db.table('Belt Production').get(row.name) : null;
      if (!recipe && isBelt) {
        try {
          recipe = await getDoc('Belt Production', row.name);
        } catch (_) {
          recipe = null;
        }
      }
      // Fall back to the legacy BOM until the post-model-sync migration has copied it.
      if (!recipe) {
        try {
          recipe = await db.BOM.get(row.name) || await getDoc('BOM', row.name);
        } catch (_) {
          recipe = null;
        }
      }
      if (!recipe) return {};
      const res = Object.fromEntries(BOM_TABLES.map((k) => [k, recipe[k] || []]));
      if (isBelt) {
        res.belt_p1_items = recipe.stage1_items || recipe.belt_p1_items || [];
        res.belt_p2_items = recipe.stage2_items || recipe.belt_p2_items || [];
        res.belt_p3_items = recipe.stage3_items || recipe.belt_p3_items || [];
        res.belt_p4_charges = recipe.stage4_charges || recipe.stage3_charges || recipe.belt_p4_charges || [];
        res.total_steps = row.total_steps || recipe.total_steps || 4;
      }
      return res;
    },
    async save(saved, tables) {
      const isB = (saved.product_type === 'Finished' || saved.product_type === 'Semi') && saved.finished_good_type === 'Belt';
      const hasDoc = async (doctype) => {
        if (await db.table(doctype).get(saved.name)) return true;
        try { return !!(await getDoc(doctype, saved.name)); } catch (_) { return false; }
      };
      let bomExists = await hasDoc('BOM');
      let beltProductionExists = await hasDoc('Belt Production');
      if (saved.product_type === 'Raw') {
        if (bomExists) await deleteDoc('BOM', saved.name);
        if (beltProductionExists) await deleteDoc('Belt Production', saved.name);
        return;
      }
      const s = Number(saved.total_steps) || (isB ? 4 : 3);
      const holeCount = Number(saved.hole) || 0;
      if (isB) {
        const body = {
          product: saved.name,
          total_steps: s,
          stage1_items: [1, 2, 4].includes(s) ? (tables.belt_p1_items || []).map((r) => ({
            process: r.process || '', product: r.product, per_unit_utilization: Number(r.per_unit_utilization) || 0,
          })) : [],
          stage2_items: [2, 3, 4].includes(s) ? (tables.belt_p2_items || []).map((r) => ({
            process: r.process || '', product: r.product, ratio: Number(r.ratio) || 0, per_unit_utilization: Number(r.ratio) || 0,
          })) : [],
          stage3_items: [3, 4].includes(s) ? (tables.belt_p3_items || []).map((r) => {
            const ratio = Number(r.ratio) || 0;
            const calculation_type = r.calculation_type || 'Quantity';
            return {
              process: r.process || '', product: r.product, calculation_type, ratio,
              per_unit_utilization: calculation_type === 'Hole' ? holeCount * ratio : ratio,
            };
          }) : [],
          stage4_charges: [3, 4].includes(s) ? (tables.belt_p4_charges || []).map((r) => ({
            charge: r.charge, per_unit_price: Number(r.per_unit_price) || 0,
          })) : [],
        };
        if (beltProductionExists) await updateDoc('Belt Production', saved.name, body);
        else await insertDoc('Belt Production', body);
        if (bomExists) await deleteDoc('BOM', saved.name);
        return;
      }

      if (beltProductionExists) await deleteDoc('Belt Production', saved.name);
      const body = {
        product: saved.name,
        total_steps: s,
        stage1_items: tables.stage1_items || [],
        stage2_items: s >= 2 ? tables.stage2_items || [] : [],
        stage3_charges: s >= 3 ? tables.stage3_charges || [] : [],
      };
      if (bomExists) await updateDoc('BOM', saved.name, body);
      else await insertDoc('BOM', body);
    },
  },
  columns: [
    col('image', 'Image', 'image'),
    col('product_code', 'Product Code'),
    col('production_code', 'Production Code'),
    col('company_code', 'Comp. Code'),
    col('competitor_company', 'Competitor Comp.'),
    col('competitor_company_code', 'Competitor Prod. Code Mapping'),
    col('product_name', 'Product Name'),
    { field: 'belt_color', label: 'Belt Color', getValue: (r) => r.finished_good_type === 'Belt' ? (r.belt_color || 'Brown') : '—' },
    col('product_type', 'Type'),
    col('uom', 'UOM'),
    col('category', 'Category'),
    col('total_steps', 'Steps', 'number'),
  ],
};

// ---- Goods Receipt dialog state (shared) -----------------------------------
let _grDialogOpen = false;
let _grPoName = '';
let _grResolver = null;

export function openGoodsReceiptDialog(poName) {
  return new Promise((resolve) => {
    _grDialogOpen = true;
    _grPoName = poName;
    _grResolver = resolve;
    window.dispatchEvent(new CustomEvent('gr-dialog-open'));
  });
}

export function GoodsReceiptDialogHost() {
  const [open, setOpen] = React.useState(false);
  const [poName, setPoName] = React.useState('');

  React.useEffect(() => {
    const handler = () => {
      setOpen(true);
      setPoName(_grPoName);
    };
    window.addEventListener('gr-dialog-open', handler);
    return () => window.removeEventListener('gr-dialog-open', handler);
  }, []);

  const handleClose = (result) => {
    setOpen(false);
    if (_grResolver) {
      _grResolver(result);
      _grResolver = null;
    }
  };

  return <GoodsReceiptDialog open={open} poName={poName} onClose={handleClose} />;
}

// ---- Purchase Order --------------------------------------------------------
export const purchase = {
  doctype: 'Purchase Entry',
  title: 'Purchase Order',
  plural: 'Purchase Orders',
  completable: false,
  subtitle: 'Purchase orders for raw materials. Goods Receipt adds stock upon arrival.',
  summaryTitle: 'Purchase Summary',
  summaryColumns: 6,
  fields: [
    link('vendor', 'Vendor', 'Vendor', { required: true }),
    date('posting_date', 'Order date', { required: true }),
    date('expected_delivery_date', 'Expected delivery'),
    t('bill_no', 'Bill No'),
    ro(t('vendor_state', 'Vendor state')),
    ro(num('total_received_qty', 'Total Received', { showIf: (_, { isNew } = {}) => !isNew })),
    ro(num('total_pending_qty', 'Total Pending', { showIf: (_, { isNew } = {}) => !isNew })),

    // Summary fields in exact required order:
    // 1. Total Order Qty
    sum(num('total_ordered_qty', 'Total Order Qty')),
    // 2. Subtotal
    sum(cur('taxable_amount', 'Subtotal')),
    // 3. Extra Charges
    { ...cur('extra_charges', 'Extra Charges', { default: () => 0 }), summary: true, editable: true },
    // 4. GST %
    { ...num('gst_percent', 'GST %', { max: 100, default: () => 0 }), summary: true, editable: true },
    // 5. GST Amount
    sum(cur('tax_amount', 'GST Amount', { default: () => 0 })),
    // 6. Grand Total
    sum(cur('grand_total', 'Grand Total')),
  ],
  tables: [{
    name: 'items',
    label: 'Items',
    newRow: () => ({
      quantity: '',
      rate: '',
      gst_percent: 0,
      amount: 0,
      landed_rate: 0,
      received_qty: 0,
      pending_qty: 0,
    }),
    empty: 'Add the raw materials on this order.',
    fields: [
      link('product', 'Product', 'Product', { filter: raw, required: true, minWidth: 220, labelField: 'product_name' }),
      num('quantity', 'Ordered Qty', { positive: true }),
      ro(t('uom', 'UOM')),
      cur('rate', 'Rate'),
      ro(cur('amount', 'Amount')),
      ro(num('received_qty', 'Received', { showIf: (_, { isNew } = {}) => !isNew })),
      ro(num('pending_qty', 'Pending', { showIf: (_, { isNew } = {}) => !isNew })),
      num('gst_percent', 'GST %', { hidden: true, showIf: () => false }),
      ro(cur('landed_rate', 'Landed rate', { dp: 4, showIf: (_, { isNew } = {}) => !isNew })),
    ],
  }],
  compute: (v, ctx) => purchaseCalc(v, ctx),
  validate: (v) => (v.items?.length ? {} : { items: 'Add at least one item' }),
  columns: [
    col('name', 'Order No'),
    col('vendor', 'Vendor'),
    col('posting_date', 'Order Dt.', 'date'),
    col('expected_delivery_date', 'Exp. Delivery', 'date'),
    col('total_ordered_qty', 'Ordered', 'number'),
    col('total_received_qty', 'Received', 'number'),
    col('total_pending_qty', 'Pending', 'number'),
    { field: 'status', label: 'Status', type: 'purchase-status' },
    col('approval_status', 'Approval'),
  ],
  rowActions: [
    {
      key: 'confirm_order',
      label: 'Confirm Order',
      show: (r) => (!r.status || r.status === 'Draft' || r.status === 'Approved') && r.approval_status !== 'Pending',
      run: async (r) => {
        await runAction('Purchase Entry', r.name, 'confirm_order');
        return `Purchase Order ${r.name} confirmed as Ordered.`;
      },
    },
    {
      key: 'approve_purchase',
      label: 'Approve',
      show: (r) => r.status === 'Pending Approval' || r.approval_status === 'Pending',
      run: async (r) => {
        await call('clssurya.api.run_action', { doctype: 'Purchase Entry', name: r.name, action: 'approve_purchase' });
        return `Purchase Order ${r.name} approved.`;
      },
    },
    {
      key: 'reject_purchase',
      label: 'Reject',
      show: (r) => r.status === 'Pending Approval' || r.approval_status === 'Pending',
      run: async (r) => {
        const reason = window.prompt(`Enter rejection reason for Purchase Order ${r.name}:`);
        if (!reason) return 'Rejection cancelled (reason is required).';
        await call('clssurya.api.run_action', { doctype: 'Purchase Entry', name: r.name, action: 'reject_purchase', args: { reason } });
        return `Purchase Order ${r.name} rejected.`;
      },
    },
    {
      key: 'receive_goods',
      label: 'Receive Goods',
      show: (r) =>
        ['Ordered', 'Partially Received'].includes(r.status) &&
        (Number(r.total_pending_qty) > 0 || r.total_pending_qty == null),
      run: async (r) => {
        const res = await openGoodsReceiptDialog(r.name);
        return res ?? 'Receipt dialog closed.';
      },
    },
    {
      key: 'view_receipts',
      label: 'Receipts',
      show: (r) => ['Ordered', 'Partially Received', 'Received'].includes(r.status),
      run: async (r) => {
        const res = await openGoodsReceiptDialog(r.name);
        return res ?? 'Receipts reviewed.';
      },
    },
    {
      key: 'cancel',
      label: 'Cancel',
      show: (r) =>
        ['Draft', 'Ordered'].includes(r.status) && (Number(r.total_received_qty) || 0) === 0,
      run: async (r) => {
        const ok = window.confirm(`Cancel Purchase Order ${r.name}?`);
        if (!ok) return `Purchase Order ${r.name} not cancelled.`;
        await runAction('Purchase Entry', r.name, 'cancel_order');
        return `Purchase Order ${r.name} cancelled.`;
      },
    },
  ],
};

// ---- Stage batches (Insert, Casting, CNC / Charge) -------------------------
const stageRows = (stage) => async (v) => {
  const r = await call('clssurya.api.get_stage_rows', { product: v.product, qty: v.quantity, stage, size: v.size });
  return {
    top: {
      wastage_product: r.wastage_product || '',
      ...(stage === 2 && !v.size && r.default_size ? { size: r.default_size } : {}),
    },
    tables: { items: r.items, ...(stage === 3 ? { charges: r.charges } : {}) },
  };
};
const itemFields = (stage) => [
 
  link('process', 'Process', 'Process', { readOnly: true, minWidth: 200 }),
  link('product', 'Product', 'Product', { readOnly: true, minWidth: 280 }),
  ro(num('per_unit_utilization', 'Per unit', { dp: 5, fixedDp: 5, minWidth: 75 })),
  ro(num('total_utilization', 'Estimate', { dp: 5, fixedDp: 5, minWidth: 75 })),
  num('actual_utilization', 'Quantity', { dp: 5, fixedDp: 5, minWidth: 80 }),
  ro(cur('unit_price', 'Unit price', { dp: 5, fixedDp: 5, minWidth: 80 })),
  ro(cur('actual_amount', 'Actual amount', { dp: 5, fixedDp: 5, minWidth: 85 })),
  cur('extra_cost', 'Extra cost / pc', { dp: 5, fixedDp: 5, minWidth: 80 }),
];
const STAGE_TITLES = { 1: 'Stage 1 (Insert Making) batch', 2: 'Stage 2 (PU Casting) batch', 3: 'Stage 3 (CNC Machine) batch' };
const STAGE_PLURALS = { 1: 'Stage 1 (Insert Making) batches', 2: 'Stage 2 (PU Casting) batches', 3: 'Stage 3 (CNC Machine) batches' };

const stageConfig = (stage) => ({
  doctype: `Stage ${stage} Batch`,
  stageBatch: true,
  stage,
  title: STAGE_TITLES[stage] || `Stage ${stage} batch`,
  plural: STAGE_PLURALS[stage] || `Stage ${stage} batches`,
  completable: true,
  summaryTitle: 'Live cost',
  mainFieldFontSize: '0.98rem',
  fields: [
    link('product', stage === 3 ? 'Finished product' : 'Product to produce', 'Product', {
      required: true,
      minWidth: 240,
      filter: (r) => r.product_type !== 'Raw' && r.finished_good_type !== 'Belt' && Number(r.total_steps) >= stage,
    }),
    //t('production_code', 'Production Code'),
    num('quantity', 'Quantity produced', { positive: true }),
    ...(stage === 2 ? [num('size', 'Size', { hidden: true })] : []),
    date('posting_date', 'Date'),
    link('operation', 'Process / Operation', 'Process'),
    employeeField('PU'),
    link('machine', 'Machine', 'CNC Machine', { filter: (r) => r.status === 'Active' }),
    sel('shift', 'Shift', ['Morning', 'Evening', 'Night'], { default: () => 'Morning' }),

    ...(stage === 1 ? [
      num('weight_per_piece', 'Weight per piece', { positive: true }),
      link('wastage_product', 'Wastage material', 'Product', { readOnly: true }),
      ro(num('wastage_qty', 'Wastage (to scrap)', { dp: 5, fixedDp: 5 })),
    ] : []),
    ...(stage === 3 ? [num('tooling_percent', 'Tooling cost %', { max: 100 }),] : []),
    num('rejection_percent', 'Rejection %', { max: 99.99 }),
    rejectionReasonField(),
    sel('rejection_status', 'Rejection Status', productionRejectionStatuses, { default: () => 'Pending Inspection' }),
    sum(cur('carried_cost', 'Carried cost', { dp: 5 })), sum(cur('added_cost', 'Added cost', { dp: 5 })),
    ...(stage === 3 ? [sum(cur('tooling_amount', 'Tooling cost', { dp: 5 }))] : []),
    sum(cur('rejection_amount', 'Rejection', { dp: 5 })), sum(cur('batch_total', 'Batch total', { dp: 5 })), sum(cur('unit_cost', 'Unit cost', { dp: 5 })),
    t('remarks', 'Remarks'),
    //ro(t('status', 'Status')),
  ],
  tables: [
    {
      name: 'items',
      label: stage === 1 ? 'Insert / Raw materials' : stage === 2 ? 'Raw material consumption' : 'Finishing charges',
      empty: stage > 1 ? 'No previous-stage batches are available yet.' : 'Add materials for this production stage.',
      fields: itemFields(stage).map((field) => {
        if (!['number', 'currency'].includes(field.type)) return field;
        return {
          ...field,
          label: (stage === 2 && field.name === 'unit_price') ? 'Unit cost' : field.label,
          dp: 5,
          fixedDp: 5,
        };
      }),
      noAdd: true,
    },
    ...(stage === 3 ? [{ name: 'charges', label: 'Charges', noAdd: true, fields: [link('charge', 'Charge', 'Charge', { readOnly: true }), cur('per_unit_price', 'Per unit', { dp: 5, fixedDp: 5 }), { name: 'in_tooling_base', label: 'In tooling base', type: 'check' }, ro(cur('amount', 'Amount', { dp: 5, fixedDp: 5 }))] }] : []),
  ],

  // one calculation, shared with the tests (extra cost, tooling and rejection are all inside stageCalc)
  compute: (v, ctx) => stageCalc(stage, v, ctx),

  loadKey: (v) => (v.product ? `${v.product}|${v.quantity || 0}` : null),
  loadRows: stageRows(stage),
  columns: [col('name', 'Batch No'), col('product', 'Product'), col('quantity', 'Quantity', 'number'), col('machine', 'Machine'), col('operator', 'Operator'), col('shift', 'Shift'), col('unit_cost', 'Unit cost', 'currency'), col('batch_total', 'Batch total', 'currency'), status],
  // Validate numeric fields to avoid NaN when saving/completing
  validate: (v) => {
    const e = {};
    const numFields = ['quantity', 'tooling_percent', 'rejection_percent'];
    numFields.forEach((f) => {
      if (v[f] !== undefined && isNaN(Number(v[f]))) {
        e[f] = 'Expected number, received NaN';
      }
    });
    return e;
  },
});
export const STAGE_CONFIGS = [stageConfig(1), stageConfig(2), stageConfig(3)];

// ---- Sales -----------------------------------------------------------------
const finished = (r) => r.product_type === 'Finished';
const belowBanner = (v) => (v.below_cost ? { severity: 'warning', text: 'One or more rows are priced below production cost.' } : null);

// ---- Sales Order line calc ----
const soLineCalc = (row) => {
  const cost = Number(row.production_cost) || 0;
  const pr = Number(row.pr) || 0;
  const qty = Number(row.quantity) || 0;
  const gst = row.gst_percent !== undefined && row.gst_percent !== '' ? Number(row.gst_percent) : 0;
  const discPct = row.item_discount_percent !== undefined && row.item_discount_percent !== '' ? Number(row.item_discount_percent) : 0;
  // If user typed a manual rate use it; otherwise derive from cost+PR
  const existingRate = Number(row.rate) || 0;
  const rate = cost > 0 ? cost * (1 + pr / 100) * (1 + gst / 100) : existingRate;
  const gross = qty * rate;
  const discAmt = (gross * discPct) / 100;
  const amount = gross - discAmt;
  return { rate, amount, gross_amount: gross, item_discount_amount: discAmt };
};

const salesRow = [
  {
    name: 'image',
    label: 'Img',
    type: 'image',
    readOnly: true,
    minWidth: 36,
  },
  {
    ...link('product', 'Product', 'Product', {
      required: true,
      minWidth: 150,
      labelField: 'product_name',
      onChange: async (row, ctx) => {
        await setProduct(row, ctx);
        const r = soLineCalc(row);
        row.rate = r.rate;
        row.amount = r.amount;
      },
    }),
  },
  { ...ro(t('product_code', 'Product Code')), minWidth: 75 },
  { ...ro(t('production_code', 'Prod. Code')), minWidth: 70 },
  { ...ro(t('company_code', 'Co. Code')), minWidth: 65 },
  { ...ro(t('competitor_company_code', 'Comp. Code')), minWidth: 70 },
  { ...ro(t('uom', 'UOM')), minWidth: 50 },
  { ...ro(cur('production_cost', 'Cost unit', { dp: 4 })), minWidth: 70 },
  num('quantity', 'Qty', { positive: true, minWidth: 55, onChange: (row) => { const r = soLineCalc(row); row.rate = r.rate; row.amount = r.amount; } }),
  num('pr', 'PR (%)', { dp: 2, default: () => 0, minWidth: 50, onChange: (row) => { const r = soLineCalc(row); row.rate = r.rate; row.amount = r.amount; } }),
  cur('rate', 'Rate', { dp: 4, minWidth: 70, onChange: (row) => { const r = soLineCalc(row); row.amount = r.amount; } }),
  num('gst_percent', 'GST(%)', { min: 0, max: 100, default: () => 0, minWidth: 50, onChange: (row) => { const r = soLineCalc(row); row.rate = r.rate; row.amount = r.amount; } }),
  num('item_discount_percent', 'Discount(%)', { min: 0, max: 100, default: () => 0, minWidth: 55, onChange: (row) => { const r = soLineCalc(row); row.amount = r.amount; } }),
  { ...ro(cur('last_selling_price', 'Last Sold', { dp: 2 })), minWidth: 75 },
  { ...ro(cur('amount', 'Amount')), minWidth: 75 },
];


// ---- Quotation-specific row ---------------------------------------------------
const quotationLineCalc = (row) => {
  const cost = Number(row.production_cost) || 0;
  const pr = Number(row.pr) || 0;
  const qty = Number(row.quantity) || 0;
  const gst = row.gst_percent !== undefined && row.gst_percent !== '' ? Number(row.gst_percent) : 0;
  const discPct = Number(row.item_discount_percent) || 0;
  const existingRate = Number(row.rate) || 0;
  let rate = cost > 0 ? cost * (1 + pr / 100) * (1 + gst / 100) : existingRate;
  if (!rate && Number(row.last_selling_price) > 0) {
    rate = Number(row.last_selling_price);
  }
  const gross = qty * rate;
  const discAmt = (gross * discPct) / 100;
  const amount = gross - discAmt;
  return { rate, amount, gross_amount: gross, item_discount_amount: discAmt };
};

const quotationRow = [
  {
    name: 'image',
    label: 'Img',
    type: 'image',
    readOnly: true,
    minWidth: 36,
  },
  {
    ...link('product', 'Product', 'Product', {
      required: true,
      minWidth: 160,
      labelField: 'product_name',
      onChange: async (row, ctx) => {
        await setProduct(row, ctx);
      },
    }),
  },
  { ...ro(t('product_code', 'Code')), minWidth: 60 },
  { ...ro(t('production_code', 'Prod')), minWidth: 55 },
  { ...ro(t('company_code', 'Co. Code')), minWidth: 65 },
  { ...ro(t('competitor_company', 'Comp. Co.')), minWidth: 70 },
  { ...ro(t('competitor_company_code', 'Comp. Code')), minWidth: 70 },
  { ...ro(t('uom', 'UOM')), minWidth: 50 },
  { ...ro(cur('production_cost', 'Cost/u', { dp: 2 })), minWidth: 65 },
  { ...num('quantity', 'Qty', { positive: true, onChange: (row) => { const { rate, amount } = quotationLineCalc(row); row.rate = rate; row.amount = amount; } }), minWidth: 60 },
  { ...num('pr', 'PR %', { dp: 2, default: () => 0, onChange: (row) => { const { rate, amount } = quotationLineCalc(row); row.rate = rate; row.amount = amount; } }), minWidth: 55 },
  //{ ...num('gst_percent', 'GST %', { min: 0, max: 100, default: () => 0, onChange: (row) => { const { rate, amount } = quotationLineCalc(row); row.rate = rate; row.amount = amount; } }), minWidth: 55 },
  { ...num('item_discount_percent', 'Discount %', { min: 0, max: 100, default: () => 0, onChange: (row) => { const { rate, amount } = quotationLineCalc(row); row.rate = rate; row.amount = amount; } }), minWidth: 55 },
  { ...ro(cur('rate', 'Rate', { dp: 2 })), minWidth: 70 },
  { ...ro(cur('last_selling_price', 'Last Sold', { dp: 2 })), minWidth: 65 },
  { ...ro(cur('amount', 'Amount')), minWidth: 75 },
];
// --- quotation -----------------------------------------------------------------
const quotation = {
  doctype: 'Quotation',
  title: 'Quotation',
  usesFinishedCost: true,
  subtitle: 'Quotation with discount, GST and versioning.',

  isLocked: (d) => ['Superseded', 'Accepted', 'Rejected', 'Disapproved'].includes(getEffectiveQuotationStatus ? getEffectiveQuotationStatus(d) : d?.status),

  fields: [
    link('customer', 'Customer', 'Customer', {
      required: true,
      onChange: async (values, ctx) => {
        // When customer changes, refresh last_selling_price for all existing items
        const customer = (typeof values === 'string' ? values : (values?.customer || ctx?.values?.customer));
        const allVals = ctx?.getValues ? ctx.getValues() : (ctx?.values || values || {});
        const items = allVals?.items || [];
        if (!customer || !Array.isArray(items) || !items.length) return;
        const { call: apiCall } = await import('../api/client');
        for (let i = 0; i < items.length; i++) {
          const row = items[i];
          if (!row?.product) continue;
          try {
            const priceResult = await apiCall('clssurya.api.get_last_selling_price', { customer, product: row.product }, { get: true });
            const lsp = priceResult?.has_history ? (priceResult.last_selling_price || 0) : 0;
            if (lsp > 0) {
              row.last_selling_price = lsp;
              if (ctx?.setValue) {
                ctx.setValue(`items.${i}.last_selling_price`, lsp, { shouldDirty: true });
                if (!row.rate && !row.production_cost) {
                  ctx.setValue(`items.${i}.rate`, lsp, { shouldDirty: true });
                }
              }
            }
          } catch (_) {}
        }
      },
    }),
    date('quotation_date', 'Date'),
    link('sales_person', 'Sales Person', 'Sales Person', { readOnly: true, showIf: (_, ctx) => !ctx?.isNew }),

    // ---- Summary panel (order = display order) ----
    sum(cur('subtotal', 'Item Subtotal')),
    { ...cur('packing_charges', 'Packing Charges', { default: () => 0 }), summary: true, editable: true },
    { ...cur('transport_charges', 'Transport Charges', { default: () => 0 }), summary: true, editable: true },

    { ...num('discount_percent', 'Discount (%)', { max: 100, default: () => 0 }), summary: true, editable: true },
    sum(cur('discount_amount', 'Discount Amount')),
    // Packing & Transport — editable in summary panel
    { ...num('gst_percent', 'GST (%)', { max: 100, default: () => 0 }), summary: true, editable: true },
    sum(cur('tax_amount', 'GST Amount')),
    sum(cur('grand_total', 'Grand Total', { dp: 0 })),
  ],
  summaryTitle: 'Quotation Summary',
  summaryColumns: 8,


  // Show version badge and previous quotation link inside the form header
  header: (v, doc) => {
    if (!doc?.name ? <QuotationVersionBar doc={doc} /> : null);
    const version = doc?.version || v?.version;
    const prevVersion = doc?.previous_version || v?.previous_version;
    const parentQuotation = doc?.parent_quotation || v?.parent_quotation;
    return (
      <Box sx={{ display: 'flex', gap: 1, flexWrap: 'wrap', alignItems: 'center', mb: 0 }}>
        {version && (
          <Chip
            size="small"
            label={`Version ${version}`}
            color="info"
            variant="outlined"
            sx={{ height: 22, fontSize: 11 }}
          />
        )}
        {prevVersion && (
          <Button
            size="small"
            variant="outlined"
            startIcon={<OpenInNewIcon sx={{ fontSize: 13 }} />}
            onClick={() => openQuotation(prevVersion)}
            sx={{ fontSize: 11, py: 0.1, px: 0.8, height: 22 }}
          >
            Previous: {prevVersion}
          </Button>
        )}
        {parentQuotation && parentQuotation !== prevVersion && (
          <Chip
            size="small"
            label={`Parent: ${parentQuotation}`}
            variant="outlined"
            color="default"
            sx={{ height: 22, fontSize: 11 }}
          />
        )}
        <Button
          size="small"
          variant="contained"
          startIcon={<DownloadRoundedIcon sx={{ fontSize: 14 }} />}
          onClick={() => generateQuotationPDF(doc || v)}
          sx={{
            fontSize: 11,
            fontWeight: 600,
            py: 0.2,
            px: 1.2,
            height: 24,
            bgcolor: '#0d2b56',
            '&:hover': { bgcolor: '#1e3a8a' },
            color: '#ffffff',
            borderRadius: '6px',
            textTransform: 'none',
          }}
        >
          Download PDF
        </Button>
      </Box>
    );
  },

  tables: [{
    name: 'items',
    label: 'Items',
    compact: true,
    fields: quotationRow,
    newRow: () => ({ quantity: '', pr: 0, gst_percent: 0, name: `temp_${Date.now()}_${Math.random().toString(36).substr(2, 5)}` }),
    empty: 'Add finished products to quote.',
  }],


  compute: (v, ctx) => {
    // Fill production_cost from finishedCost (live batch/BOM unit price) when available
    const base = salesCalc(v, ctx);
    const baseItems = base.rows?.items || v.items || [];

    // For each row: calculate rate from production_cost × (1 + pr/100) × (1 + gst/100)
    // and amount = gross - item_discount_amount
    const items = baseItems.map((item) => {
      const cost = Number(item.production_cost) || Number(ctx?.finishedCost?.[item.product]?.unit_price) || 0;
      const pr = Number(item.pr) || 0;
      const qty = Number(item.quantity) || 0;
      const gst = item.gst_percent !== undefined && item.gst_percent !== '' ? Number(item.gst_percent) : 0;
      const discPct = Number(item.item_discount_percent) || 0;
      const existingRate = Number(item.rate) || 0;
      let rate = cost > 0 ? cost * (1 + pr / 100) * (1 + gst / 100) : existingRate;
      if (!rate && Number(item.last_selling_price) > 0) {
        rate = Number(item.last_selling_price);
      }
      const gross = qty * rate;
      const discAmt = (gross * discPct) / 100;
      const amount = gross - discAmt;
      const taxable = amount / (1 + (gst || 0) / 100);
      const gstAmt = amount - taxable;
      return {
        ...item,
        production_cost: cost,
        rate,
        amount,
        gross_amount: gross,
        item_discount_amount: discAmt,
        gst_percent: gst,
        gst_amount: gstAmt,
        taxable_amount: taxable
      };
    });

    const subtotal = items.reduce((t, it) => t + it.amount, 0);
    const discountPct = Math.min(100, Math.max(0, Number(v.discount_percent) || 0));
    const discountAmt = (subtotal * discountPct) / 100;
    const packingCharges = Number(v.packing_charges) || 0;
    const transportCharges = Number(v.transport_charges) || 0;
    const chargesTaxable = packingCharges + transportCharges;
    const gstPct = v.gst_percent !== undefined && v.gst_percent !== null && v.gst_percent !== '' ? Number(v.gst_percent) : 0;
    const chargesGst = (chargesTaxable * gstPct) / 100;
    const itemsGst = items.reduce((s, it) => s + (it.gst_amount || 0), 0) * (1 - discountPct / 100);
    const taxAmt = itemsGst + chargesGst;
    const grandTotal = Math.max(0, subtotal - discountAmt) + chargesTaxable + chargesGst;
    const taxableAmt = grandTotal - taxAmt;

    const custState = ctx?.masters?.Customer?.[v.customer]?.state || '';
    const same = !custState || custState.trim().toLowerCase() === 'gujarat';
    let cgst = 0, sgst = 0, igst = 0;
    if (same) {
      cgst = taxAmt / 2;
      sgst = taxAmt / 2;
    } else {
      igst = taxAmt;
    }

    return {
      top: {
        ...base.top,
        subtotal,
        discount_amount: discountAmt,
        packing_charges: packingCharges,
        transport_charges: transportCharges,
        taxable_amount: taxableAmt,
        cgst,
        sgst,
        igst,
        tax_amount: taxAmt,
        total_amount: subtotal,
        grand_total: grandTotal,
      },
      rows: { items },
    };
  },


  validate: (v) => {
    const errors = {};

    if (!v.items?.length) {
      errors.items = 'Add at least one item';
    }

    if (Number(v.discount_percent) < 0 ||
      Number(v.discount_percent) > 100) {
      errors.discount_percent =
        'Discount must be between 0 and 100';
    }

    if (Number(v.gst_percent) < 0 ||
      Number(v.gst_percent) > 100) {
      errors.gst_percent =
        'GST must be between 0 and 100';
    }

    return errors;
  },

  columns: [
    col('name', 'Quotation No'),
    col('customer', 'Customer'),
    col('quotation_date', 'Date', 'date'),
    col('currency', 'Currency'),
    col('grand_total', 'Grand Total', 'currency'),
    col('status', 'Status', 'status'),
  ],


  rowActions: [
    {
      key: 'revise',
      label: 'Revise',
      show: (r) => !['Superseded', 'Accepted'].includes(getEffectiveQuotationStatus ? getEffectiveQuotationStatus(r) : r.status),
      run: async (r) => {
        const resp = await runAction('Quotation', r.name, 'revise');
        const newName = resp?.result;
        if (newName) openQuotation(newName);
        return newName ? `Revision ${newName} created.` : 'Revision created.';
      },
    },
    {
      key: 'approve',
      label: 'Approve',
      show: (r, isAdmin) => Boolean(isAdmin) && ['Draft', 'Sent'].includes(getEffectiveQuotationStatus ? getEffectiveQuotationStatus(r) : r.status),
      run: async (r) => {
        const result = await runAction('Quotation', r.name, 'approve');
        return result?.result ? `Approved ${r.name}` : `Failed to approve ${r.name}`;
      },
    },
    {
      key: 'order',
      label: 'Order',
      show: (r) => (getEffectiveQuotationStatus ? getEffectiveQuotationStatus(r) : r.status) === 'Approved',
      run: async (r) => {
        const soResult = await runAction('Quotation', r.name, 'make_sales_order');
        const soName = soResult.result;
        return `Created Sales Order ${soName}`;
      },
    },
    {
      key: 'reject',
      label: 'Reject',
      show: (r, isAdmin) => Boolean(isAdmin) && ['Draft', 'Sent', 'Approved'].includes(getEffectiveQuotationStatus ? getEffectiveQuotationStatus(r) : r.status),
      run: async (r) => {
        if (!window.confirm(`Reject quotation ${r.name}? The rejection status will be maintained.`)) return 'Rejection cancelled.';
        await runAction('Quotation', r.name, 'reject');
        return `Rejected ${r.name}`;
      },
    },
    {
      key: 'download_pdf',
      label: 'PDF',
      variant: 'contained',
      sx: {
        bgcolor: '#1e3a8a',
        '&:hover': { bgcolor: '#0d2b56' },
        color: '#ffffff',
        fontSize: '0.78rem',
        fontWeight: 600,
        py: 0.25,
        px: 0.9,
        textTransform: 'none',
        borderRadius: '4px',
        boxShadow: 'none',
      },
      show: () => true,
      run: async (r) => {
        await generateQuotationPDF(r);
        return `Quotation PDF ready for ${r.name}`;
      },
    },
  ],

};
enhanceQuotation(quotation);

// ---- Sales Order: module-level dialog state (shared across actions) ----------
let _soDialogOpen = false;
let _soDialogData = { orderId: '', pendingItems: [] };
let _soDialogResolver = null;

/** Open the QtyDialog from a rowAction and await the user's response. */
async function openQtyDialog(orderId, pendingItems) {
  return new Promise((resolve) => {
    _soDialogOpen = true;
    _soDialogData = { orderId, pendingItems };
    _soDialogResolver = resolve;
    // Force a re-render by dispatching a custom event
    window.dispatchEvent(new CustomEvent('so-qty-dialog-open'));
    // The dialog calls resolve when it closes
  });
}


export function SalesOrderQtyDialogHost() {
  const [open, setOpen] = React.useState(false);
  const [orderId, setOrderId] = React.useState('');
  const [pendingItems, setPendingItems] = React.useState([]);

  React.useEffect(() => {
    const handler = () => {
      setOpen(true);
      setOrderId(_soDialogData.orderId);
      setPendingItems(_soDialogData.pendingItems);
    };
    window.addEventListener('so-qty-dialog-open', handler);
    return () => window.removeEventListener('so-qty-dialog-open', handler);
  }, []);

  const handleClose = (result) => {
    setOpen(false);
    if (_soDialogResolver) {
      _soDialogResolver(result);
      _soDialogResolver = null;
    }
  };

  const handleSubmit = async (items) => {
    const result = await runAction('Sales Order', orderId, 'create_dispatch_from_sales_order', { items });
    const dispatchName = result?.name;
    if (dispatchName) {
      return `Dispatch ${dispatchName} created successfully.`;
    }
    return result?.result ?? 'Dispatch created.';
  };

  return (
    <QtyDialog
      open={open}
      onClose={handleClose}
      orderId={orderId}
      pendingItems={pendingItems}
      onSubmit={handleSubmit}
    />
  );
}

const salesOrder = {
  doctype: 'Sales Order',
  title: 'Sales order',
  plural: 'Sales orders',
  usesFinishedCost: true,
  subtitle: 'Admin approves. Stock is deducted only when goods are dispatched.',

  isLocked: (d) => {
    if (!d) return false;
    const hasDispatches = (d.items || []).some((i) => Number(i.dispatched_qty) > 0);
    if (hasDispatches) return true;
    if (['Dispatched', 'Partially Dispatched', 'Completed'].includes(d.status)) return true;
    return !!d.status && d.status !== 'Pending Approval' && d.status !== 'Draft';
  },

  fields: [
    link('quotation', 'Quotation', 'Quotation', {
      readOnlyOnEdit: true,
      filter: (r) => ['Approved', 'Accepted'].includes(r.status),
      onChange: async (values) => {
        if (!values.quotation) return;
        try {
          const qDoc = await getDoc('Quotation', values.quotation);
          if (qDoc) {
            if (qDoc.customer) values.customer = qDoc.customer;
            if (qDoc.sales_person) values.sales_person = qDoc.sales_person;
            if (qDoc.discount_percent != null) values.discount_percent = Number(qDoc.discount_percent) || 0;
            if (qDoc.gst_percent != null) values.gst_percent = Number(qDoc.gst_percent) || 0;
            if (qDoc.packing_charges != null) values.packing_charges = Number(qDoc.packing_charges) || 0;
            if (qDoc.transport_charges != null) values.transport_charges = Number(qDoc.transport_charges) || 0;
            if (Array.isArray(qDoc.items) && qDoc.items.length) {
              const loaded = await Promise.all(
                qDoc.items.map(async (qi) => {
                  const info = await fetchProductInfo(qi.product);
                  const row = {
                    quotation_item: qi.name || '',
                    product: qi.product,
                    image: qi.image || info.image || '',
                    product_code: qi.product_code || info.product_code || '',
                    production_code: qi.production_code || info.production_code || '',
                    company_code: qi.company_code || info.company_code || '',
                    competitor_company_code: qi.competitor_company_code || info.competitor_company_code || '',
                    uom: qi.uom || info.uom || '',
                    production_cost: Number(qi.production_cost) || Number(info.production_cost) || 0,
                    quantity: Number(qi.quantity) || 1,
                    pr: Number(qi.pr) || 0,
                    rate: Number(qi.rate) || 0,
                    gst_percent: qi.gst_percent != null ? Number(qi.gst_percent) : (Number(qDoc.gst_percent) || 0),
                    item_discount_percent: qi.item_discount_percent != null ? Number(qi.item_discount_percent) : 0,
                    last_selling_price: Number(qi.last_selling_price) || Number(info.last_selling_price) || 0,
                    dispatched_qty: 0,
                    returned_qty: 0,
                    net_delivered_qty: 0,
                    pending_qty: Number(qi.quantity) || 1,
                  };
                  const calc = soLineCalc(row);
                  row.rate = row.rate || calc.rate;
                  row.amount = calc.amount;
                  return row;
                })
              );
              values.items = loaded;
            }
          }
        } catch (e) {
          console.warn('Failed to load quotation details into sales order:', e);
        }
      },
    }),
    link('customer', 'Customer', 'Customer', {
      required: true,
      onChange: async (values) => {
        const customer = values.customer;
        const items = values.items;
        if (!customer || !Array.isArray(items) || !items.length) return;
        const { call: apiCall } = await import('../api/client');
        for (const row of items) {
          if (!row.product) continue;
          try {
            const priceResult = await apiCall('clssurya.api.get_last_selling_price', { customer, product: row.product }, { get: true });
            row.last_selling_price = priceResult?.has_history ? (priceResult.last_selling_price || 0) : 0;
          } catch (_) {}
        }
      },
    }),
    date('order_date', 'Date'),
    link('sales_person', 'Sales Person', 'Sales Person', { readOnly: true, showIf: (_, ctx) => !ctx?.isNew }),
    // ---- Summary panel ----
    sum(cur('subtotal', 'Subtotal')),
    { ...cur('packing_charges', 'Packing Charges', { default: () => 0 }), summary: true, editable: true },
    { ...cur('transport_charges', 'Transport Charges', { default: () => 0 }), summary: true, editable: true },
    num('discount_percent', 'Discount (%)', { max: 100, default: () => 0, summary: true, editable: true }),
    sum(cur('discount_amount', 'Discount Amount')),
    num('gst_percent', 'GST (%)', { max: 100, default: () => 18, summary: true, editable: true }),
    sum(cur('tax_amount', 'GST Amount')),
    sum(cur('grand_total', 'Grand Total', { dp: 0 })),
  ],
  summaryColumns: 8,

  tables: [{
    name: 'items',
    label: 'Items',
    fields: [
      ...salesRow,
      ro(num('dispatched_qty', 'Dispatched', { minWidth: 60 })),
      ro(num('pending_qty', 'Pending', { minWidth: 55 })),
    ],
    newRow: () => ({ quantity: 1, pr: 0, gst_percent: 0, item_discount_percent: 0, rate: '' }),
  }],

  fixItems: async (items, doc) => {
    let quotationDoc = null;
    const qName = doc?.quotation || doc?.prevdoc_docname;
    if (qName) {
      try {
        quotationDoc = await getDoc('Quotation', qName);
      } catch (e) {
        console.warn('Could not load base quotation for sales order:', e);
      }
    }

    const qItemMap = new Map();
    if (quotationDoc?.items) {
      quotationDoc.items.forEach((qi, idx) => {
        if (qi.name) qItemMap.set(qi.name, qi);
        if (qi.product && !qItemMap.has(qi.product)) qItemMap.set(qi.product, qi);
      });
    }

    const fixed = await Promise.all(
      (items || []).map(async (row, idx) => {
        if (!row.product) return row;
        const qi = (row.quotation_item && qItemMap.get(row.quotation_item)) ||
                   qItemMap.get(row.product) ||
                   (quotationDoc?.items && quotationDoc.items[idx]?.product === row.product ? quotationDoc.items[idx] : null);

        const info = await fetchProductInfo(row.product);

        const image = row.image || qi?.image || info.image || '';
        const production_cost = (Number(row.production_cost) > 0 ? Number(row.production_cost) : null) ??
                                (Number(qi?.production_cost) > 0 ? Number(qi?.production_cost) : null) ??
                                Number(info.production_cost) ?? 0;
        const pr = (row.pr != null && row.pr !== '' && Number(row.pr) !== 0 ? Number(row.pr) : null) ??
                   (qi?.pr != null && qi.pr !== '' ? Number(qi.pr) : null) ?? 0;
        const gst_percent = (row.gst_percent != null && row.gst_percent !== '' && Number(row.gst_percent) !== 0 ? Number(row.gst_percent) : null) ??
                            (qi?.gst_percent != null && qi.gst_percent !== '' ? Number(qi.gst_percent) : null) ??
                            (quotationDoc?.gst_percent != null ? Number(quotationDoc.gst_percent) : 0);
        const item_discount_percent = (row.item_discount_percent != null && row.item_discount_percent !== '' && Number(row.item_discount_percent) !== 0 ? Number(row.item_discount_percent) : null) ??
                                      (qi?.item_discount_percent != null && qi.item_discount_percent !== '' ? Number(qi.item_discount_percent) : null) ?? 0;

        const product_code = row.product_code || qi?.product_code || info.product_code || '';
        const production_code = row.production_code || qi?.production_code || info.production_code || '';
        const company_code = row.company_code || qi?.company_code || info.company_code || '';
        const competitor_company_code = row.competitor_company_code || qi?.competitor_company_code || info.competitor_company_code || '';
        const uom = row.uom || qi?.uom || info.uom || '';
        const last_selling_price = Number(row.last_selling_price) || Number(qi?.last_selling_price) || Number(info.last_selling_price) || 0;

        const updated = {
          ...row,
          image,
          product_code,
          production_code,
          company_code,
          competitor_company_code,
          uom,
          production_cost,
          pr,
          gst_percent,
          item_discount_percent,
          last_selling_price,
        };

        const calc = soLineCalc(updated);
        updated.rate = Number(row.rate) || Number(qi?.rate) || calc.rate;
        updated.amount = calc.amount;
        return updated;
      })
    );
    return fixed;
  },

  compute: (v, ctx) => {
    // Recalculate each line: rate = cost*(1+pr%)*(1+gst%), amount = qty*rate*(1-disc%)
    const items = (v.items || []).map((r) => {
      const cost = Number(r.production_cost) || 0;
      const pr = Number(r.pr) || 0;
      const qty = Number(r.quantity) || 0;
      const gst = Number(r.gst_percent) || 0;
      const disc = Number(r.item_discount_percent) || 0;
      const existingRate = Number(r.rate) || 0;
      const rate = cost > 0 ? cost * (1 + pr / 100) * (1 + gst / 100) : existingRate;
      const gross = qty * rate;
      const discAmt = (gross * disc) / 100;
      const amount = gross - discAmt;
      return { ...r, rate, gross_amount: gross, item_discount_amount: discAmt, amount };
    });
    const subtotal = items.reduce((s, r) => s + (Number(r.amount) || 0), 0);
    const discountPct = Math.min(100, Math.max(0, Number(v.discount_percent) || 0));
    const discountAmt = subtotal * discountPct / 100;
    const packingCharges = Number(v.packing_charges) || 0;
    const transportCharges = Number(v.transport_charges) || 0;
    const taxableAmt = Math.max(0, subtotal - discountAmt) + packingCharges + transportCharges;
    const gstPct = Math.min(100, Math.max(0, Number(v.gst_percent) || 0));
    const taxAmt = taxableAmt * gstPct / 100;
    const belowCost = items.some((r) => {
      const cost = Number(r.production_cost) || 0;
      return cost > 0 && (Number(r.rate) || 0) < cost;
    }) ? 1 : 0;
    return {
      top: {
        subtotal,
        total_amount: subtotal,
        discount_amount: discountAmt,
        packing_charges: packingCharges,
        transport_charges: transportCharges,
        taxable_amount: taxableAmt,
        tax_amount: taxAmt,
        grand_total: taxableAmt + taxAmt,
        below_cost: belowCost,
      },
      rows: { items },
    };
  },
  banner: belowBanner,

  header: (v) => {
    const ordered = (v.items || []).reduce((s, r) => s + (Number(r.quantity) || 0), 0);
    const sent = (v.items || []).reduce((s, r) => s + (Number(r.dispatched_qty) || 0), 0);
    return ordered && sent ? (
      <Stack spacing={0.5}>
        <Typography variant="body2">Dispatched {sent} of {ordered}</Typography>
        <LinearProgress
          variant="determinate"
          value={Math.min(100, (sent / ordered) * 100)}
          sx={{ height: 8, borderRadius: 4 }}
        />
      </Stack>
    ) : null;
  },
  validate: (v) => (v.items?.length ? {} : { items: 'Add at least one item' }),
  columns: [
    col('name', 'Order No'),
    col('customer', 'Customer'),
    col('order_date', 'Date', 'date'),
    col('grand_total', 'Grand Total', 'currency'),
    workflowStatus,
  ],

  rowActions: [
    {
      key: 'approve',
      label: 'Approve',
      show: (r, admin) => admin && r.status === 'Pending Approval',
      run: async (r) => {
        await runAction('Sales Order', r.name, 'approve');
        return `${r.name} approved successfully`;
      },
    },
    {
      key: 'reject',
      label: 'Reject',
      show: (r, admin) => admin && r.status === 'Pending Approval',
      run: async (r) => {
        const ok = window.confirm(`Reject Sales Order ${r.name}?`);
        if (!ok) return `${r.name} not rejected.`;
        await runAction('Sales Order', r.name, 'reject');
        return `${r.name} rejected.`;
      },
    },
    {
      key: 'dispatch',
      label: 'Convert to Dispatch',
      show: (r) => ['Approved', 'Partially Dispatched'].includes(r.status),
      run: async (r) => {
        // 1. Fetch pending items from backend
        const resp = await runAction('Sales Order', r.name, 'create_dispatch');
        const pending = resp?.pending_items || [];
        if (!pending.length) {
          return 'All items have already been fully dispatched.';
        }
        // 2. Open QtyDialog and wait for user input
        const result = await openQtyDialog(r.name, pending);
        // result is null if user cancelled, or the success message string
        return result ?? 'Dispatch cancelled.';
      },
    },
    {
      key: 'cancel',
      label: 'Cancel',
      show: (r, admin) => Boolean(admin) && !['Completed', 'Cancelled'].includes(r.status),
      run: async (r) => {
        const ok = window.confirm(`Cancel Sales Order ${r.name}? This cannot be undone.`);
        if (!ok) return `Sales Order ${r.name} not cancelled.`;
        await runAction('Sales Order', r.name, 'cancel');
        return `Sales Order ${r.name} cancelled.`;
      },
    },
    {
      key: 'download',
      label: 'Download PDF',
      show: (r) => true,
      icon: DownloadRoundedIcon,
      variant: 'contained',
      sx: { bgcolor: '#1b5e20', color: '#fff', '&:hover': { bgcolor: '#2e7d32' }, fontWeight: 700, fontSize: '0.72rem', px: 1.2, py: 0.4, mr: 0.5 },
      run: async (r) => {
        const doc = await getDoc('Sales Order', r.name);
        if (!doc) return 'Sales Order not found';
        generateSalesOrderPDF(doc);
        return `PDF generated for ${r.name}`;
      },
    },
  ],
};

// ---- Return dialog state (shared) ------------------------------------------
let _returnDialogOpen = false;
let _returnDispatchName = '';
let _returnResolver = null;

function openReturnDialog(dispatchName) {
  return new Promise((resolve) => {
    _returnDialogOpen = true;
    _returnDispatchName = dispatchName;
    _returnResolver = resolve;
    window.dispatchEvent(new CustomEvent('return-dialog-open'));
  });
}

/** Mount once in App.jsx alongside SalesOrderQtyDialogHost. */
export function ReturnDialogHost() {
  const [open, setOpen] = React.useState(false);
  const [dispatchName, setDispatchName] = React.useState('');

  React.useEffect(() => {
    const handler = () => {
      setOpen(true);
      setDispatchName(_returnDispatchName);
    };
    window.addEventListener('return-dialog-open', handler);
    return () => window.removeEventListener('return-dialog-open', handler);
  }, []);

  const handleClose = (result) => {
    setOpen(false);
    if (_returnResolver) {
      _returnResolver(result);
      _returnResolver = null;
    }
  };

  return <ReturnDialog open={open} dispatchName={dispatchName} onClose={handleClose} />;
}

//----------dispatch------------------
const dispatch = {
  doctype: 'Dispatch',
  title: 'Dispatch',
  plural: 'Dispatches',
  completable: false,
  usesFinishedCost: true,
  subtitle: 'Ship against an approved order. Mark as Dispatched deducts Finished stock.',
  isLocked: (d) => {
    if (!d) return false;
    const s = d.dispatch_status || d.status;
    return !!s && s !== 'Draft';
  },
  fields: [
    { name: 'sales_order', label: 'Sales order', type: 'link', doctype: 'Sales Order', required: true, readOnlyOnEdit: true, filter: (r) => ['Approved', 'Partially Dispatched'].includes(r.status), minWidth: 240 },
    ro(t('customer', 'Customer')),
    date('dispatch_date', 'Dispatch date'),
    { name: 'remarks', label: 'Vehicle / Remarks', type: 'textarea' },
  ],
  tables: [{
    name: 'items',
    label: 'Items',
    noAdd: true,
    fields: [
      ro(t('product', 'Product')),
      ro(num('ordered_qty', 'Ordered')),
      ro(num('already_dispatched', 'Already sent')),
      num('quantity', 'Dispatch now', { tooltip: 'Enter quantity to dispatch now (can be less than pending)', onChange: (row, table) => { const ordered = Number(row.ordered_qty) || 0; const already = Number(row.already_dispatched) || 0; const remaining = ordered - already; const qty = Number(row.quantity) || 0; if (qty <= 0) { alert('Quantity must be greater than 0'); row.quantity = ''; } else if (qty > remaining) { alert(`You cannot dispatch ${qty}. Only ${remaining} remaining.`); row.quantity = remaining; } if (table && typeof table.updateRow === 'function') { table.updateRow(row); } } }),
      ro(cur('unit_cost', 'Cost / unit', { dp: 4 }))
    ]
  }],
  loadKey: (v) => v.sales_order || null,
  loadRows: async (v, { finishedCost }) => {
    const so = await getDoc('Sales Order', v.sales_order);
    return {
      top: { sales_order: v.sales_order, customer: so.customer, order_status: so.status },
      tables: {
        items: so.items
          .filter((i) => (Number(i.quantity) || 0) - (Number(i.dispatched_qty) || 0) > 0)
          .map((i) => ({
            order_item: i.name,
            product: i.product,
            ordered_qty: Number(i.quantity) || 0,
            already_dispatched: Number(i.dispatched_qty) || 0,
            quantity: (Number(i.quantity) || 0) - (Number(i.dispatched_qty) || 0),
            unit_cost: finishedCost?.[i.product]?.unit_price || 0,
          })),
      },
    };
  },
  rowActions: [
    {
      key: 'confirm',
      label: 'Confirm',
      show: (r) => r.dispatch_status === 'Draft' || r.dispatch_status === 'Pending Confirmation',
      run: async (r) => {
        // Pre-check available finished stock before hitting the backend
        try {
          const fc = await call('clssurya.api.get_finished_cost', {}, { get: true });
          if (fc) {
            const fullDoc = await getDoc('Dispatch', r.name);
            const shortages = (fullDoc?.items || []).filter((item) => {
              const available = Number(fc[item.product]?.stock ?? fc[item.product]?.quantity ?? -1);
              const needed = Number(item.quantity) || 0;
              return available >= 0 && needed > available;
            });
            if (shortages.length) {
              const lines = shortages.map((i) => {
                const avail = Number(fc[i.product]?.stock ?? fc[i.product]?.quantity ?? 0);
                return `• ${i.product}: need ${i.quantity}, available ${avail}`;
              }).join('\n');
              alert(`Insufficient Finished stock:\n${lines}\n\nPlease ensure these products are moved to Finished Goods before confirming dispatch.`);
              return `Dispatch ${r.name} not confirmed — insufficient stock.`;
            }
          }
        } catch (_) { /* stock pre-check failed silently; let backend validate */ }

        const ok = window.confirm(
          `Confirm Dispatch ${r.name}? This will deduct stock and cannot be undone easily.`
        );
        if (!ok) return `Dispatch ${r.name} not confirmed.`;
        await runAction('Dispatch', r.name, 'confirm_dispatch');
        return `Dispatch ${r.name} confirmed — stock deducted.`;
      },
    },
    {
      key: 'return',
      label: 'Return',
      show: (r) => r.dispatch_status === 'Dispatched',
      run: async (r) => {
        const result = await openReturnDialog(r.name);
        return result ?? 'Return cancelled.';
      },
    },
    {
      key: 'cancel',
      label: 'Cancel',
      show: (r) => ['Draft', 'Pending Confirmation', 'Dispatched'].includes(r.dispatch_status),
      run: async (r) => {
        const isConfirmed = r.dispatch_status === 'Dispatched';
        const msg = isConfirmed
          ? `Cancel CONFIRMED Dispatch ${r.name}? This will REVERSE stock deductions. This requires admin rights.`
          : `Cancel Draft Dispatch ${r.name}? This will not affect inventory.`;
        const ok = window.confirm(msg);
        if (!ok) return `Dispatch ${r.name} not cancelled.`;
        await runAction('Dispatch', r.name, 'cancel_dispatch');
        return isConfirmed
          ? `Dispatch ${r.name} cancelled — stock restored.`
          : `Dispatch ${r.name} cancelled.`;
      },
    },
    {
      key: 'download_pdf',
      label: 'Download PDF',
      show: () => true,
      variant: 'contained',
      sx: { bgcolor: '#1b5e20', color: '#fff', '&:hover': { bgcolor: '#2e7d32' }, fontWeight: 700, fontSize: '0.72rem', px: 1.2, py: 0.4, mr: 0.5 },
      run: async (r) => {
        const fullDoc = await getDoc('Dispatch', r.name);
        await generateDispatchPDF(fullDoc || r);
        return `PDF generated for ${r.name}`;
      },
    },
  ],
  validate: (v) => {
    const e = {};
    (v.items || []).forEach((r, i) => {
      const remaining = (Number(r.ordered_qty) || 0) - (Number(r.already_dispatched) || 0);
      if ((Number(r.quantity) || 0) > remaining + 1e-9) {
        e[`items.${i}.quantity`] = `More than remaining (${remaining})`;
      }
      if ((Number(r.quantity) || 0) <= 0) {
        e[`items.${i}.quantity`] = 'Must be greater than 0';
      }
    });
    return e;
  },
  columns: [
    col('name', 'Dispatch No'),
    col('sales_order', 'Sales order'),
    col('customer', 'Customer'),
    col('dispatch_date', 'Date', 'date'),
    col('grand_total', 'Grand Total', 'currency'),
    col('dispatch_status', 'Status', 'dispatch-status'),

  ],
};

// ---- Customer Return ---------------------------------------------------------
const RETURN_STATUS_COLOR = {
  Draft: 'default',
  Confirmed: 'success',
  Cancelled: 'error',
};

const customerReturn = {
  doctype: 'Customer Return',
  title: 'Customer Return',
  plural: 'Customer Returns',
  subtitle: 'Physical goods returned by customer against a confirmed dispatch.',

  isLocked: (d) => ['Confirmed', 'Cancelled'].includes(d?.return_status),

  fields: [
    {
      name: 'dispatch', label: 'Dispatch', type: 'link', doctype: 'Dispatch', required: true, readOnlyOnEdit: true,
      filter: (r) => r.dispatch_status === 'Dispatched', minWidth: 240
    },
    ro(t('sales_order', 'Sales Order')),
    ro(t('customer', 'Customer')),
    date('return_date', 'Return Date'),
    { name: 'return_reason', label: 'Return Reason', type: 'textarea', required: true },
    { name: 'remarks', label: 'Remarks', type: 'textarea' },
  ],

  tables: [{
    name: 'items',
    label: 'Items',
    noAdd: true,
    fields: [
      ro(t('product', 'Product')),
      ro(num('dispatched_qty', 'Dispatched')),
      ro(num('already_returned', 'Already Returned')),
      ro(num('returnable_qty', 'Returnable')),
      num('return_qty', 'Return Qty', { positive: true }),
      sel('condition', 'Condition', ['Usable', 'Damaged', 'Requires Inspection']),
    ],
  }],

  validate: (v) => {
    const e = {};
    if (!v.return_reason?.trim()) e.return_reason = 'Return reason is required';
    (v.items || []).forEach((r, i) => {
      if ((Number(r.return_qty) || 0) <= 0) {
        e[`items.${i}.return_qty`] = 'Must be > 0';
      }
      if ((Number(r.return_qty) || 0) > (Number(r.returnable_qty) || 0) + 1e-9) {
        e[`items.${i}.return_qty`] = `Max returnable: ${r.returnable_qty}`;
      }
    });
    return e;
  },

  columns: [
    col('name', 'Customer Return No'),
    col('dispatch', 'Dispatch'),
    col('customer', 'Customer'),
    col('return_date', 'Date', 'date'),
    col('return_status', 'Status', 'return-status'),
  ],

  rowActions: [
    {
      key: 'confirm',
      label: 'Confirm Return',
      show: (r) => r.return_status === 'Draft',
      run: async (r) => {
        const ok = window.confirm(
          `Confirm Return ${r.name}? This will add usable goods back to Finished stock and move damaged goods to the Damaged location.`
        );
        if (!ok) return `Return ${r.name} not confirmed.`;
        await runAction('Customer Return', r.name, 'confirm_return');
        return `Return ${r.name} confirmed — stock updated.`;
      },
    },
    {
      key: 'cancel',
      label: 'Cancel',
      show: (r) => ['Draft', 'Confirmed'].includes(r.return_status),
      run: async (r) => {
        const isConfirmed = r.return_status === 'Confirmed';
        const msg = isConfirmed
          ? `Cancel CONFIRMED Return ${r.name}? This will REVERSE stock changes. Requires admin.`
          : `Cancel Draft Return ${r.name}?`;
        const ok = window.confirm(msg);
        if (!ok) return `Return ${r.name} not cancelled.`;
        await runAction('Customer Return', r.name, 'cancel_return');
        return isConfirmed
          ? `Return ${r.name} cancelled — stock reversed.`
          : `Return ${r.name} cancelled.`;
      },
    },
  ],
};

//-----------good receipt--------------------------
const goodsReceipt = {
  doctype: 'Goods Receipt',
  title: 'Goods Receipt',
  plural: 'Goods Receipts',
  completable: false,
  readOnlyList: false,
  isLocked: () => true, // Goods Receipts are confirmed stock documents; view-only
  subtitle: 'Confirmed vendor receipts. Receiving goods increases Raw inventory.',
  fields: [
    link('purchase_order', 'Purchase Order', 'Purchase Entry', { required: true, readOnlyOnEdit: true }),
    ro(t('vendor', 'Vendor')),
    date('posting_date', 'Receipt Date', { required: true }),
    t('supplier_delivery_note', 'Delivery Note / Challan'),
    //ro(t('status', 'Status')),
    ro(cur('total_amount', 'Total Value')),
    ro(num('total_qty', 'Total Quantity')),
    { name: 'remarks', label: 'Remarks', type: 'textarea' },
  ],
  tables: [{
    name: 'items', label: 'Received Items',
    fields: [
      link('product', 'Product', 'Product', { readOnly: true }),
      ro(t('uom', 'UOM')),
      ro(num('received_qty', 'Received Qty')),
      ro(cur('landed_rate', 'Rate / Unit', { dp: 4 })),
      ro(cur('amount', 'Amount')),
    ],
  }],
  compute: (v) => ({
    top: {},
    rows: {
      items: (v.items || []).map((row) => ({
        ...row,
        amount:
          (Number(row.received_qty) || 0) *
          (Number(row.landed_rate) || 0),
      })),
    },
  }),

  columns: [
    col('name', 'Receipt No'),
    col('purchase_order', 'PO No'),
    col('vendor', 'Vendor'),
    col('posting_date', 'Receipt Date', 'date'),
    col('supplier_delivery_note', 'Delivery Note'),
    col('total_qty', 'Received Qty', 'number'),
    col('total_amount', 'Total Value', 'currency'),
    { field: 'status', label: 'Status', type: 'receipt-status' },
  ],
  rowActions: [
    {
      key: 'cancel',
      label: 'Cancel & Reverse',
      show: (r) => r.status === 'Confirmed',
      run: async (r) => {
        const ok = window.confirm(`Cancel Goods Receipt ${r.name}? This will REVERSE the stock added to Raw inventory.`);
        if (!ok) return `Goods Receipt ${r.name} not cancelled.`;
        await call('clssurya.api.cancel_goods_receipt', { goods_receipt_name: r.name });
        return `Goods Receipt ${r.name} cancelled — stock reversed.`;
      },
    },
    {
      key: 'download_pdf',
      label: 'Download PDF',
      show: () => true,
      variant: 'contained',
      sx: { bgcolor: '#1b5e20', color: '#fff', '&:hover': { bgcolor: '#2e7d32' }, fontWeight: 700, fontSize: '0.72rem', px: 1.2, py: 0.4, mr: 0.5 },
      run: async (r) => {
        const fullDoc = await getDoc('Goods Receipt', r.name);
        await generateGoodsReceiptPDF(fullDoc || r);
        return `PDF generated for ${r.name}`;
      },
    },
  ],
};


//------------------inventory---------------------
const inventory = {
  doctype: 'Inventory', title: 'Stock', plural: 'Inventory by stage', readOnlyList: true, subtitle: 'Quantity and weighted-average price per product and stage.',
  fields: [], columns: [col('product', 'Product'), col('stage', 'Stage'), col('stock', 'Stock', 'number'), col('unit_price', 'Unit price', 'currency'), col('total_amount', 'Value', 'currency')],
};

//-----------------CNCmachine--------------------------
const cncMachine = {
  doctype: 'CNC Machine',
  master: true,
  title: 'CNC Machine',
  plural: 'CNC Machines',
  subtitle: 'Master catalog of CNC machines, operation specs, and running status.',
  fields: [
    t('machine_code', 'Machine Code', { required: true, readOnlyOnEdit: true }),
    t('machine_name', 'Machine Name', { required: true }),
    sel('machine_type', 'Machine Type', ['Milling', 'Lathe', 'Drilling', 'Grinding', 'Turning', 'Other'], { required: true, default: () => 'Milling' }),
    sel('status', 'Status', ['Active', 'Inactive', 'Maintenance'], { required: true, default: () => 'Active' }),
    { name: 'description', label: 'Description', type: 'textarea' },
  ],
  columns: [
    col('machine_code', 'Machine Code'),
    col('machine_name', 'Machine Name'),
    col('machine_type', 'Machine Type'),
    col('status', 'Status'),
    col('description', 'Description'),
  ],
};

//--------------cncmachine log-----------------
const cncMachineLog = {
  doctype: 'CNC Machine Log',
  title: 'CNC Operation Tracking',
  plural: 'CNC Operation Logs',
  subtitle: 'Operation-wise CNC machine execution, sequence tracking, and rejection recording.',
  fields: [
    link('machine', 'CNC Machine', 'CNC Machine', { required: true, filter: (r) => r.status === 'Active' }),
    date('production_date', 'Date', { required: true }),
    sel('operation_sequence', 'Operation Sequence', [
      'Operation 1: Parting',
      'Operation 2: Side Shaping 1',
      'Operation 3: Side Shaping 2',
      'Operation 4: Other',
    ], { required: true, default: () => 'Operation 1: Parting' }),
    link('operation', 'Process / Operation', 'Process'),
    link('product', 'Product', 'Product', { required: true }),
    t('production_batch', 'Production Batch Ref'),
    employeeField('CNC'),
    sel('shift', 'Shift', ['Morning', 'Evening', 'Night'], { default: () => 'Morning' }),
    num('input_qty', 'Input Quantity', { positive: true, required: true }),
    num('accepted_qty', 'Accepted Quantity', { min: 0, required: true }),
    num('rejected_qty', 'Rejected Quantity', { min: 0 }),
    ro(num('pending_qty', 'Pending Quantity')),
    rejectionReasonField(),
    sel('rejection_status', 'Rejection Status', productionRejectionStatuses, { default: () => 'Pending Inspection' }),
    { name: 'remarks', label: 'Remarks', type: 'textarea' },
  ],
  compute: (v) => {
    const input = Number(v.input_qty) || 0;
    const accepted = Number(v.accepted_qty) || 0;
    const rejected = Number(v.rejected_qty) || 0;
    const pending = Math.max(0, input - (accepted + rejected));
    return { top: { pending_qty: pending } };
  },
  validate: (v) => {
    const e = {};
    const input = Number(v.input_qty) || 0;
    const accepted = Number(v.accepted_qty) || 0;
    const rejected = Number(v.rejected_qty) || 0;
    if (accepted + rejected > input) {
      e.accepted_qty = `Accepted + Rejected (${accepted + rejected}) exceeds Input (${input})`;
    }
    return e;
  },
  columns: [
    col('name', 'Log ID'),
    col('production_date', 'Date', 'date'),
    col('machine', 'Machine'),
    col('operation_sequence', 'Sequence'),
    col('product', 'Product'),
    col('operator', 'Operator'),
    col('shift', 'Shift'),
    col('input_qty', 'Input Qty', 'number'),
    col('accepted_qty', 'Accepted', 'number'),
    col('rejected_qty', 'Rejected', 'number'),
    col('pending_qty', 'Pending', 'number'),
  ],
};

//---------------external grinding log-------------------
const externalGrindingLog = {
  doctype: 'External Grinding Log',
  title: 'External Grinding Tracking',
  plural: 'External Grinding Logs',
  subtitle: 'Dispatch outward to external grinding and receipt inward tracking.',
  fields: [
    t('job_reference', 'Job / Batch Ref', { required: true }),
    link('product', 'Product', 'Product', { required: true }),
    link('vendor', 'Grinding Vendor', 'Vendor', { required: true }),
    t('challan_no', 'Challan / Dispatch Note #'),
    date('outward_date', 'Sent Date', { required: true }),
    num('sent_qty', 'Sent Qty', { positive: true, required: true }),
    link('uom', 'UOM', 'UOM'),
    date('inward_date', 'Received Date'),
    employeeField('CNC'),
    link('machine', 'Internal Machine', 'CNC Machine', { filter: (r) => r.status === 'Active' }),
    link('process', 'Process / Operation', 'Process'),
    sel('shift', 'Shift', ['Morning', 'Evening', 'Night']),
    num('accepted_qty', 'Accepted / Good Qty', { min: 0 }),
    num('rejected_qty', 'Rejected Qty', { min: 0 }),
    ro(num('pending_qty', 'Pending with Vendor')),
    rejectionReasonField(),
    sel('rejection_status', 'Rejection Status', productionRejectionStatuses, { default: () => 'Pending Inspection' }),
    sel('grinding_status', 'Status', ['Dispatched', 'Partially Received', 'Completed', 'Cancelled'], { default: () => 'Dispatched' }),
    { name: 'remarks', label: 'Remarks', type: 'textarea' },
  ],
  compute: (v) => {
    const sent = Number(v.sent_qty) || 0;
    const accepted = Number(v.accepted_qty) || 0;
    const rejected = Number(v.rejected_qty) || 0;
    const pending = Math.max(0, sent - (accepted + rejected));
    return { top: { pending_qty: pending } };
  },
  validate: (v) => {
    const e = {};
    const sent = Number(v.sent_qty) || 0;
    const accepted = Number(v.accepted_qty) || 0;
    const rejected = Number(v.rejected_qty) || 0;
    if (accepted + rejected > sent) {
      e.accepted_qty = `Accepted + Rejected (${accepted + rejected}) exceeds Sent (${sent})`;
    }
    return e;
  },
  columns: [
    col('name', 'ID'),
    col('outward_date', 'Sent Date', 'date'),
    col('job_reference', 'Job Ref'),
    col('product', 'Product'),
    col('vendor', 'Vendor'),
    col('sent_qty', 'Sent', 'number'),
    col('accepted_qty', 'Accepted', 'number'),
    col('rejected_qty', 'Rejected', 'number'),
    col('pending_qty', 'Pending', 'number'),
    col('grinding_status', 'Status'),
  ],
};

//--------------bondinglog----------------
const bondingLog = {
  doctype: 'Bonding Log',
  title: 'Bonding Production Log',
  plural: 'Bonding Production Logs',
  subtitle: 'Daily bonding output and raw material chemical consumption before roll formation.',
  fields: [
    date('production_date', 'Date', { required: true }),
    t('batch_reference', 'Bonding Batch Reference'),
    sel('sheet_material', 'Material Selection', ['Oriented Sheet', 'Unoriented Sheet', 'White Fabric'], { required: true, default: () => 'Oriented Sheet' }),
    num('sheet_qty_kg', 'Sheet / Fabric Consumed (KG)', { positive: true }),
    num('ipa_qty', 'IPA Consumed', { positive: true }),
    num('resorcinol_qty', 'Resorcinol Consumed', { positive: true }),
    num('nylon_powder_kg', 'Nylon Powder Consumed (KG)', { positive: true }),
    num('bonding_output_kg', 'Bonding Output (KG)', { positive: true, required: true }),
    link('machine', 'Machine', 'CNC Machine', { filter: (r) => r.status === 'Active' }),
    link('operation', 'Process / Operation', 'Process'),
    employeeField('Belt'),
    sel('shift', 'Shift', ['Morning', 'Evening', 'Night'], { default: () => 'Morning' }),
    num('input_qty', 'Input Quantity', { min: 0 }),
    num('good_qty', 'Good Quantity', { min: 0 }),
    num('rejected_qty', 'Rejected Quantity', { min: 0 }),
    ro(num('pending_qty', 'Pending Quantity')),
    link('uom', 'UOM', 'UOM'),
    rejectionReasonField(),
    sel('rejection_status', 'Rejection Status', productionRejectionStatuses, { default: () => 'Pending Inspection' }),
    t('target_roll_id', 'Allocated Roll ID / Downstream Roll'),
    { name: 'remarks', label: 'Remarks', type: 'textarea' },
  ],
  compute: (v) => {
    const input = Number(v.input_qty) || 0;
    const rejected = Number(v.rejected_qty) || 0;
    const good = Number(v.good_qty) || (input ? Math.min(Number(v.bonding_output_kg) || 0, Math.max(0, input - rejected)) : 0);
    return { top: input ? { good_qty: good, pending_qty: Math.max(0, input - good - rejected) } : {} };
  },
  columns: [
    col('name', 'Log ID'),
    col('production_date', 'Date', 'date'),
    col('sheet_material', 'Material'),
    col('bonding_output_kg', 'Output (KG)', 'number'),
    col('operator', 'Operator'),
    col('shift', 'Shift'),
    col('target_roll_id', 'Roll Ref'),
  ],
};


//----------------coating log-------------------
const coatingLog = {
  doctype: 'Coating Log',
  title: 'Roll-wise Coating Log',
  plural: 'Roll-wise Coating Logs',
  subtitle: 'Coating operations and chemical usage tracked separately for each roll.',
  fields: [
    t('roll_id', 'Roll ID / Reference', { required: true }),
    date('coating_date', 'Date', { required: true }),
    num('hub_1046m_kg', 'HUB 1046M (KG)', { min: 0 }),
    num('cl_501_kg', 'CL-501 (KG)', { min: 0 }),
    num('tolnue_kg', 'TOLNUE (KG)', { min: 0 }),
    ro(num('coating_total_kg', 'Total Chemical (KG)')),
    num('roll_meters_coated', 'Meters Coated', { positive: true, required: true }),
    link('machine', 'Machine', 'CNC Machine', { filter: (r) => r.status === 'Active' }),
    link('process', 'Process / Operation', 'Process'),
    employeeField('Belt'),
    num('input_qty', 'Input Quantity', { min: 0 }),
    num('good_qty', 'Good Quantity', { min: 0 }),
    num('rejected_qty', 'Rejected Quantity', { min: 0 }),
    ro(num('pending_qty', 'Pending Quantity')),
    link('uom', 'UOM', 'UOM'),
    rejectionReasonField(),
    sel('rejection_status', 'Rejection Status', productionRejectionStatuses, { default: () => 'Pending Inspection' }),
    sel('shift', 'Shift', ['Morning', 'Evening', 'Night'], { default: () => 'Morning' }),
    { name: 'remarks', label: 'Remarks', type: 'textarea' },
  ],
  compute: (v) => {
    const input = Number(v.input_qty) || 0;
    const good = Number(v.good_qty) || (input ? Math.min(Number(v.roll_meters_coated) || 0, Math.max(0, input - rejected)) : 0);
    const rejected = Number(v.rejected_qty) || 0;
    const hub = Number(v.hub_1046m_kg) || 0;
    const cl = Number(v.cl_501_kg) || 0;
    const tolnue = Number(v.tolnue_kg) || 0;
    return { top: { coating_total_kg: hub + cl + tolnue, ...(input ? { good_qty: good, pending_qty: Math.max(0, input - good - rejected) } : {}) } };
  },
  columns: [
    col('name', 'Log ID'),
    col('coating_date', 'Date', 'date'),
    col('roll_id', 'Roll ID'),
    col('roll_meters_coated', 'Meters Coated', 'number'),
    col('coating_total_kg', 'Total Chemical (KG)', 'number'),
    col('operator', 'Operator'),
    col('shift', 'Shift'),
  ],
};

//----------------shortage claim------------------------
const shortageClaim = {
  doctype: 'Purchase Shortage Claim',
  title: 'Shortage & Credit Claim',
  plural: 'Shortage & Credit Claims',
  subtitle: 'Claims for short-received goods against supplier purchase entries.',
  fields: [
    link('purchase_entry', 'Purchase Entry', 'Purchase Entry', { required: true }),
    link('vendor', 'Vendor', 'Vendor', { required: true }),
    link('product', 'Product', 'Product', { required: true }),
    num('invoiced_qty', 'Invoiced Qty', { required: true }),
    num('received_qty', 'Received Qty', { required: true }),
    num('shortage_qty', 'Shortage Qty', { required: true }),
    cur('purchase_rate', 'Purchase Rate', { required: true }),
    cur('shortage_value', 'Shortage Value', { required: true }),
    cur('claimed_amount', 'Claimed Amount'),
    cur('credited_amount', 'Credited Amount'),
    t('supplier_credit_note_no', 'Supplier Credit Note #'),
    date('credit_note_date', 'Credit Note Date'),
    sel('claim_status', 'Claim Status', ['Pending', 'Submitted', 'Partially Credited', 'Fully Credited', 'Rejected', 'Settled']),
    { name: 'reason', label: 'Reason / Discrepancy details', type: 'textarea' },
  ],
  columns: [
    col('name', 'Claim ID'),
    col('purchase_entry', 'Purchase Entry'),
    col('vendor', 'Supplier'),
    col('product', 'Product'),
    col('shortage_qty', 'Shortage Qty', 'number'),
    col('shortage_value', 'Shortage Value', 'currency'),
    col('credited_amount', 'Credited', 'currency'),
    col('claim_status', 'Status'),
  ],
};

/** Route path -> config. */
export const RESOURCES = {
  '/currency': currency,
  '/quotation-currency': currency,
  '/sales-person': salesPerson,
  '/employee': employee,
  '/rejection-reason': rejectionReason,
  '/rejection-entry': rejectionEntry,
  '/uom': uom, '/product': product, '/category': category, '/process': process, '/purchase': purchase,
  '/quotation': quotation, '/sales-order': salesOrder, '/vendor': vendor, '/customer': customer,
  '/charge': charge, '/dispatch': dispatch, '/customer-return': customerReturn, '/goods-receipt': goodsReceipt,
  '/cnc-machine': cncMachine,
  '/cnc-machine-log': cncMachineLog,
  '/bonding': bondingLog,
  '/coating': coatingLog,
  '/shortage-claim': shortageClaim,
};