from typing import Literal

from pydantic import BaseModel, Field

from app.enums.construction_kind import ConstructionKindSlug


class SearchBuildingSolidByBbox(BaseModel):
    west: float = Field(..., description="Minimum X (west/left)")
    south: float = Field(..., description="Minimum Y (south/bottom)")
    east: float = Field(..., description="Maximum X (east/right)")
    north: float = Field(..., description="Maximum Y (north/top)")
    source_srid: int | None = Field(None, description="SRID of the bbox coordinates")
    destination_srid: int | None = Field(None, description="SRID for output geometries")
    predicate: Literal["intersects", "within"] = Field("intersects", description="ST_Intersects (default) or ST_Within")
    limit: int | None = Field(None, ge=1, le=100, description="Max number of results")
    kinds: list[ConstructionKindSlug] | None = Field(None, description="Restrict to these construction kinds")
