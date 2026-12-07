"""Weather products used by the fire-hazard scenarios."""

from .precipitation_forecast import (
    PrecipitationForecastError,
    get_precipitation_forecast_map,
)

__all__ = ["PrecipitationForecastError", "get_precipitation_forecast_map"]
