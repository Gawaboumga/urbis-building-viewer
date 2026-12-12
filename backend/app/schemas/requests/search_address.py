from pydantic import BaseModel, Field

from app.core.constants import WGS_84_SRID
from app.enums.language import Language


class SearchAddress(BaseModel):
    language: Language = Language.UNKNOWN
    free_text: str
    top_k: int = 15


class SuggestAddress(SearchAddress):
    top_k: int = Field(20, ge=1, le=50)
    destination_srid: int = WGS_84_SRID
