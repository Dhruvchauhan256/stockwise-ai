// StockWise AI — In-Memory Sample Dataset (Fallback Mode)
// Uses simple sequential codes: P001.., S001.., PO001.., INV001.., TX001.., RET001..

const INITIAL_STATE = {
  businessName: 'StockWise AI',
  currentUser: {
    id: 1,
    name: 'Dhruv Chauhan',
    email: 'dhruv@gmail.com',
    role: 'admin'
  },
  currentRole: 'admin',
  reviewPeriodDays: 7,

  users: [
    { id: 1, name: 'Dhruv Chauhan', email: 'dhruv@gmail.com', password: 'admin123', role: 'admin', status: 'Active', note: 'Shop Owner — Full access across all modules' },
    { id: 2, name: 'Tirth', email: 'tirth@gmail.com', password: 'staff123', role: 'staff', status: 'Active', note: 'Invited by Admin — Daily billing & stock receipts' },
    { id: 3, name: 'Neel', email: 'neel@gmail.com', password: 'manager123', role: 'manager', status: 'Active', note: 'Invited by Admin — Forecasts, analytics & PO approvals' }
  ],

  suppliers: [
    { id: 'S01', supplierCode: 'S001', name: 'FreshBev Distributors', contact: '+91 98250 11223', email: 'orders@freshbev.in', leadTime: 5, city: 'Ahmedabad' },
    { id: 'S02', supplierCode: 'S002', name: 'GoldenGrain Wholesale', contact: '+91 98250 44556', email: 'supply@goldengrain.in', leadTime: 4, city: 'Surat' },
    { id: 'S03', supplierCode: 'S003', name: 'DailyDairy Co-op', contact: '+91 98250 77889', email: 'dispatch@dailydairy.in', leadTime: 2, city: 'Vadodara' },
    { id: 'S04', supplierCode: 'S004', name: 'SnackCraft Foods', contact: '+91 98250 99001', email: 'b2b@snackcraft.in', leadTime: 6, city: 'Rajkot' }
  ],

  products: [
    {
      id: 'P101', sku: 'P001', name: 'Packaged Mango Juice (1L)', category: 'Beverages',
      supplierId: 'S01', sellingPrice: 110, costPrice: 78, stock: 35, bufferDays: 2,
      avgDailyDemand: 10.5, historyDays: 180, abcClass: 'A', daysSinceLastSale: 0,
      modelUsed: 'RandomForestRegressor'
    },
    {
      id: 'P102', sku: 'P002', name: 'Butter Crunch Biscuits (200g)', category: 'Snacks',
      supplierId: 'S04', sellingPrice: 40, costPrice: 27, stock: 145, bufferDays: 2,
      avgDailyDemand: 14.0, historyDays: 180, abcClass: 'A', daysSinceLastSale: 0,
      modelUsed: 'HistGradientBoostingRegressor'
    },
    {
      id: 'P103', sku: 'P003', name: 'Toned Fresh Milk (500ml)', category: 'Dairy',
      supplierId: 'S03', sellingPrice: 28, costPrice: 22, stock: 24, bufferDays: 1,
      avgDailyDemand: 22.0, historyDays: 180, abcClass: 'A', daysSinceLastSale: 0,
      modelUsed: 'RandomForestRegressor'
    },
    {
      id: 'P104', sku: 'P004', name: 'Basmati Rice Premium (5kg)', category: 'Groceries',
      supplierId: 'S02', sellingPrice: 480, costPrice: 375, stock: 48, bufferDays: 3,
      avgDailyDemand: 4.5, historyDays: 180, abcClass: 'A', daysSinceLastSale: 1,
      modelUsed: 'HistGradientBoostingRegressor'
    },
    {
      id: 'P105', sku: 'P005', name: 'Assam Gold Tea Pack (250g)', category: 'Beverages',
      supplierId: 'S01', sellingPrice: 165, costPrice: 120, stock: 18, bufferDays: 2,
      avgDailyDemand: 5.2, historyDays: 120, abcClass: 'B', daysSinceLastSale: 0,
      modelUsed: 'RandomForestRegressor'
    },
    {
      id: 'P106', sku: 'P006', name: 'Masala Potato Chips (90g)', category: 'Snacks',
      supplierId: 'S04', sellingPrice: 30, costPrice: 19, stock: 95, bufferDays: 2,
      avgDailyDemand: 9.0, historyDays: 90, abcClass: 'B', daysSinceLastSale: 0,
      modelUsed: 'RandomForestRegressor'
    },
    {
      id: 'P107', sku: 'P007', name: 'Refined Sunflower Oil (1L)', category: 'Groceries',
      supplierId: 'S02', sellingPrice: 155, costPrice: 128, stock: 62, bufferDays: 2,
      avgDailyDemand: 6.0, historyDays: 150, abcClass: 'B', daysSinceLastSale: 2,
      modelUsed: 'HistGradientBoostingRegressor'
    },
    {
      id: 'P108', sku: 'P008', name: 'Organic Green Tea (New)', category: 'Beverages',
      supplierId: 'S01', sellingPrice: 220, costPrice: 155, stock: 12, bufferDays: 2,
      avgDailyDemand: 2.5, historyDays: 8, abcClass: 'C', daysSinceLastSale: 3,
      modelUsed: 'Moving Average (Cold-Start <14d)'
    },
    {
      id: 'P109', sku: 'P009', name: 'Mixed Fruit Jam (500g)', category: 'Groceries',
      supplierId: 'S04', sellingPrice: 145, costPrice: 102, stock: 42, bufferDays: 2,
      avgDailyDemand: 0.4, historyDays: 180, abcClass: 'C', daysSinceLastSale: 48,
      modelUsed: 'Moving Average (Baseline)'
    },
    {
      id: 'P110', sku: 'P010', name: 'Roasted Almonds Tin (200g)', category: 'Snacks',
      supplierId: 'S04', sellingPrice: 320, costPrice: 240, stock: 28, bufferDays: 2,
      avgDailyDemand: 0.3, historyDays: 160, abcClass: 'C', daysSinceLastSale: 62,
      modelUsed: 'Moving Average (Baseline)'
    }
  ],

  purchaseOrders: [
    { id: 'PO-1', poNumber: 'PO003', productId: 'P103', supplierId: 'S03', qty: 120, unitCost: 22, status: 'Pending', date: '2026-12-07' },
    { id: 'PO-2', poNumber: 'PO002', productId: 'P101', supplierId: 'S01', qty: 100, unitCost: 78, status: 'Received', date: '2026-12-02' },
    { id: 'PO-3', poNumber: 'PO001', productId: 'P104', supplierId: 'S02', qty: 40, unitCost: 375, status: 'Received', date: '2026-11-29' }
  ],

  sales: [
    {
      id: 'S-1', invoiceNumber: 'INV003', date: '2026-12-07 18:15', user: 'Dhruv Chauhan (Admin)',
      items: [
        { productId: 'P101', productCode: 'P001', name: 'Packaged Mango Juice (1L)', qty: 6, unitPrice: 110, unitCost: 78 },
        { productId: 'P102', productCode: 'P002', name: 'Butter Crunch Biscuits (200g)', qty: 10, unitPrice: 40, unitCost: 27 }
      ],
      total: 1060, profit: 322
    },
    {
      id: 'S-2', invoiceNumber: 'INV002', date: '2026-12-07 15:40', user: 'Tirth (Staff)',
      items: [
        { productId: 'P103', productCode: 'P003', name: 'Toned Fresh Milk (500ml)', qty: 18, unitPrice: 28, unitCost: 22 },
        { productId: 'P104', productCode: 'P004', name: 'Basmati Rice Premium (5kg)', qty: 2, unitPrice: 480, unitCost: 375 }
      ],
      total: 1464, profit: 318
    },
    {
      id: 'S-3', invoiceNumber: 'INV001', date: '2026-12-07 11:20', user: 'Dhruv Chauhan (Admin)',
      items: [
        { productId: 'P105', productCode: 'P005', name: 'Assam Gold Tea Pack (250g)', qty: 4, unitPrice: 165, unitCost: 120 },
        { productId: 'P107', productCode: 'P007', name: 'Refined Sunflower Oil (1L)', qty: 5, unitPrice: 155, unitCost: 128 }
      ],
      total: 1435, profit: 315
    }
  ],

  transactions: [
    { id: 'TX-6', txNumber: 'TX006', date: '2026-12-07 18:15', productId: 'P101', productCode: 'P001', type: 'Sale', change: -6, balance: 35, ref: 'INV003', actor: 'Admin' },
    { id: 'TX-5', txNumber: 'TX005', date: '2026-12-07 18:15', productId: 'P102', productCode: 'P002', type: 'Sale', change: -10, balance: 145, ref: 'INV003', actor: 'Admin' },
    { id: 'TX-4', txNumber: 'TX004', date: '2026-12-07 15:40', productId: 'P103', productCode: 'P003', type: 'Sale', change: -18, balance: 24, ref: 'INV002', actor: 'Staff' },
    { id: 'TX-3', txNumber: 'TX003', date: '2026-12-07 15:40', productId: 'P104', productCode: 'P004', type: 'Sale', change: -2, balance: 48, ref: 'INV002', actor: 'Staff' },
    { id: 'TX-2', txNumber: 'TX002', date: '2026-12-06 10:00', productId: 'P106', productCode: 'P006', type: 'Return', change: +2, balance: 95, ref: 'RET001', actor: 'Staff' },
    { id: 'TX-1', txNumber: 'TX001', date: '2026-12-02 14:30', productId: 'P101', productCode: 'P001', type: 'Purchase Receipt', change: +100, balance: 90, ref: 'PO002', actor: 'Admin' }
  ],

  modelBenchmarks: [
    { model: 'Moving Average (Baseline)', mae: 3.42, rmse: 4.18, wape: '18.4%', bias: '-1.2%', status: 'Baseline / Cold-Start' },
    { model: 'RandomForestRegressor', mae: 1.85, rmse: 2.34, wape: '9.8%', bias: '+0.3%', status: 'Active Primary' },
    { model: 'HistGradientBoostingRegressor', mae: 1.92, rmse: 2.41, wape: '10.2%', bias: '-0.4%', status: 'Active Challenger' }
  ]
};
