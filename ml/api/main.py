from typing import List, Dict, Any, Optional
from fastapi import FastAPI, HTTPException
from pydantic import BaseModel, Field

try:
    from ml.training.trainer import (
        train_and_evaluate_product,
        generate_forecast,
        load_model_metadata,
    )
except ModuleNotFoundError:
    from training.trainer import (
        train_and_evaluate_product,
        generate_forecast,
        load_model_metadata,
    )

app = FastAPI(
    title="StockWise AI — Python ML Forecasting Service",
    version="2.0.0",
    description="Scikit-learn RandomForestRegressor & HistGradientBoostingRegressor demand forecasting microservice.",
)


class SalesRecord(BaseModel):
    product_id: str
    sale_date: str
    units_sold: float
    revenue: float = 0.0
    promo_flag: bool = False
    day_of_week: int = 0
    is_weekend: bool = False
    data_source: str = "actual"
    stockout_flag: bool = False


class TrainRequest(BaseModel):
    product_id: str
    records: List[SalesRecord]


class ForecastRequest(BaseModel):
    product_id: str
    records: List[SalesRecord]
    horizon: int = Field(default=7, ge=1, le=30)
    model: str = "auto"
    model_b64: Optional[str] = None
    saved_meta: Optional[Dict[str, Any]] = None


@app.get("/health")
def health_check():
    return {"ok": True, "service": "stockwise-ml-fastapi", "engine": "scikit-learn"}


@app.post("/train")
def train_model(req: TrainRequest):
    try:
        raw = [r.model_dump() for r in req.records]
        meta = train_and_evaluate_product(req.product_id, raw)
        return {"ok": True, "metadata": meta}
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"Training error: {exc}")


@app.post("/forecast")
def forecast_demand(req: ForecastRequest):
    try:
        raw = [r.model_dump() for r in req.records]
        fc = generate_forecast(
            req.product_id,
            raw,
            horizon=req.horizon,
            requested_model=req.model,
            model_b64=req.model_b64,
            saved_meta=req.saved_meta,
        )
        return {"ok": True, "product_id": req.product_id, "horizon": req.horizon, "forecast": fc}
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    except Exception as exc:
        raise HTTPException(status_code=500, detail=f"Forecast error: {exc}")


@app.get("/evaluate/{product_id}")
def get_evaluation(product_id: str):
    meta = load_model_metadata(product_id)
    if not meta:
        raise HTTPException(status_code=404, detail=f"No trained evaluation found for '{product_id}'.")
    return {
        "ok": True,
        "product_id": product_id,
        "selected_model": meta["model_name"],
        "validation_metrics": meta["validation_metrics"],
        "test_metrics": meta["test_metrics"],
    }


@app.get("/model-info/{product_id}")
def get_model_info(product_id: str):
    meta = load_model_metadata(product_id)
    if not meta:
        raise HTTPException(status_code=404, detail=f"No saved model found for '{product_id}'.")
    return {"ok": True, "metadata": meta}
