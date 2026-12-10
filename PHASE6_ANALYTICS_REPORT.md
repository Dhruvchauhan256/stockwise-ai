# Phase 6 — Analytics & Reports Implementation Report

## 1. Business Dashboard (`api/analytics.js`, `app.js`)
All KPIs and charts are computed dynamically from MySQL records:
- Total products & total inventory units
- Inventory valuation (cost & retail)
- Daily (`todaySales`) and monthly (`monthlySales`) sales
- Total revenue, gross profit, and Average Order Value (`averageOrderValue`)
- Total purchases (`totalPurchasesCount`, `totalPurchasesSpend` excluding cancelled POs)
- Low-stock and out-of-stock product counts
- Top-selling products and recent stock movements
- Actual vs. Predicted demand chart (from saved ML `forecasts` and `daily_sales_history` — no hardcoded arrays)

## 2. Sales Analytics
- Daily, weekly, monthly, and yearly aggregations (`daily`, `weekly`, `monthly`, `yearly`)
- Custom `startDate` and `endDate` filters
- Revenue & gross profit trend chart (`#salesTrendChart`)
- Top-selling vs. low-performing products and Average Order Value (AOV)
- Category-wise sales & profit chart (`#categorySalesChart`)

## 3. Inventory Analytics
- Stock valuation and health breakdown (`#inventoryHealthChart`)
- Stock-In vs. Stock-Out trend chart (`#stockInOutChart` from `inventory_transactions`)
- Low-stock, fast-moving (`fastMoving`), slow-moving (`slowMoving`), and dead-stock (`deadStock`) identification
- Inventory movement history (`movementHistory`)
- Dynamic ABC Pareto analysis (`abcAnalysis`) calculated from actual historical sales/consumption value (`contributionPct`, `cumulativePct`, Class A/B/C)

## 4. AI Demand Forecasting Analytics (`ml/` + `api/forecast.js`)
- Integrated with the Python FastAPI `scikit-learn` service (`MovingAverageBaseline`, `RandomForestRegressor`, `HistGradientBoostingRegressor`)
- Supports 7-day, 14-day, and 30-day forecasts with 95% confidence intervals
- Displays independently measured Test-set metrics (`MAE`, `RMSE`, `WAPE`, `Bias`)
- Explicitly identifies products with insufficient historical data (`<14` days) and never fabricates predictions or accuracy values when ML or history is unavailable

## 5. Downloadable Reports (`api/reports.js`, `index.html`, `app.js`)
All 7 required reports (plus Supplier, Stock Transaction, and Replenishment reports) query live MySQL records, respect `startDate` / `endDate` filters, and export to **CSV**, **Excel (`.xlsx` via SheetJS)**, and **PDF (`jsPDF` + `autoTable`)**:
1. Sales Report (`sales`)
2. Inventory Report (`inventory`)
3. Purchase Report (`purchase`)
4. Product Performance Report (`product_performance`)
5. Low-Stock Report (`low_stock`)
6. Profit & Revenue Report (`profit`)
7. Demand Forecast Report (`forecast`)
