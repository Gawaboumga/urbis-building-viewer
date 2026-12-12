from typing import Literal

from pydantic import BaseModel, Field

from app.schemas.responses.geojson import Point

SuggestionSource = Literal['urbis', 'local']


class AddressSuggestion(BaseModel):
    """One house number (with all its boxes) ready to be focused on the map."""
    source: SuggestionSource
    label: str
    street_name_french: str | None = None
    street_name_dutch: str | None = None
    police_number: str
    postal_code: int | None = None
    municipality_name_french: str | None = None
    municipality_name_dutch: str | None = None
    box_numbers: list[str] = Field(default_factory=list)
    building_id: int | None = None
    point: Point


class AddressSuggestions(BaseModel):
    source: SuggestionSource
    suggestions: list[AddressSuggestion]
