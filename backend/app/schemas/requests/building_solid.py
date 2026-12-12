from pydantic import BaseModel

from app.enums.construction_kind import ConstructionKindSlug


class BuildingSolid(BaseModel):
    building_solid_id: int
    kind: ConstructionKindSlug = 'building'
    destination_srid: int | None = None
    compute_area: bool = False
