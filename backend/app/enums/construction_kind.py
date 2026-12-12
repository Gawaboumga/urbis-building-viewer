from enum import IntEnum
from typing import Literal

ConstructionKindSlug = Literal['building', 'engineering_work']


class ConstructionKind(IntEnum):
    """Type of UrbIS 3D construction. Stored as SMALLINT, exposed as a slug in the API."""
    BUILDING = 0
    ENGINEERING_WORK = 1

    @property
    def slug(self) -> ConstructionKindSlug:
        return self.name.lower()  # type: ignore[return-value]

    @classmethod
    def from_slug(cls, slug: str) -> 'ConstructionKind':
        return cls[slug.upper()]
