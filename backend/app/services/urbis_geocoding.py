"""Thin async client for the UrbIS geocoding API (structured search + boxes)."""
import asyncio
import logging
import re
from dataclasses import dataclass, field
from typing import Any

import httpx2

from app.core.constants import LAMBERT_08_SRID, LAMBERT_72_SRID

log = logging.getLogger(__name__)

SEARCH_ADDRESS_PATH = '/api/v2/brussels/geocoding/searchAddress'
ADDRESS_BOXES_PATH = '/api/v2/brussels/addressBoxes'

_SRID_RE = re.compile(r'(\d{4,6})\D*$')
_PREFERRED_SRIDS = (LAMBERT_08_SRID, LAMBERT_72_SRID)
_MAX_BOX_LOOKUPS = 10
_BOX_PAGE_SIZE = 100
_MAX_BOX_PAGES = 5


class UrbisGeocodingError(RuntimeError):
    pass


@dataclass(slots=True)
class UrbisAddress:
    address_id: str
    police_number: str
    box_number: str | None
    street_name_french: str | None
    street_name_dutch: str | None
    municipality_name_french: str | None
    municipality_name_dutch: str | None
    x: float
    y: float
    srid: int
    box_numbers: list[str] = field(default_factory=list)


class UrbisGeocoder:
    def __init__(self, client: httpx2.AsyncClient, model: str = 'BeStPlus') -> None:
        self._client = client
        self._model = model

    async def search_address(
        self, *, street_name: str, police_number: str, language: str,
        postal_code: int | None = None, municipality: str | None = None,
    ) -> list[UrbisAddress]:
        params: dict[str, Any] = {
            'searchLanguage': language, 'streetName': street_name,
            'policeNumber': police_number, 'model': self._model,
        }
        if postal_code is not None:
            params['postalCode'] = postal_code
        if municipality:
            params['municipality'] = municipality
        data = await self._get(SEARCH_ADDRESS_PATH, params)
        results = (item for group in data.get('resultsList') or [] for item in group.get('result') or [])
        return [a for a in map(_parse_result, results) if a is not None]

    async def box_numbers(self, parent_id: str) -> list[str]:
        boxes: list[str] = []
        seen = 0
        for page in range(1, _MAX_BOX_PAGES + 1):
            data = await self._get(ADDRESS_BOXES_PATH, {
                'parentIdentifier': parent_id, 'page': page, 'limit': _BOX_PAGE_SIZE,
                'sortingBy': 'boxNumberAscending', 'model': self._model,
            })
            items = data.get('items') or []
            seen += len(items)
            boxes += [b for item in items if (b := (item.get('address') or {}).get('boxNumber'))]
            if not items or seen >= (data.get('total') or 0) or not data.get('next'):
                break
        return boxes

    async def search_with_boxes(self, **kwargs: Any) -> list[UrbisAddress]:
        """Structured search, then fetch the boxes of the (first) house-number addresses in parallel."""
        found = await self.search_address(**kwargs)
        parents = [a for a in found if not a.box_number][:_MAX_BOX_LOOKUPS]
        boxes = await asyncio.gather(*(self.box_numbers(p.address_id) for p in parents), return_exceptions=True)
        for parent, result in zip(parents, boxes):
            if isinstance(result, BaseException):
                log.warning('UrbIS boxes lookup failed for %s: %s', parent.address_id, result)
            else:
                parent.box_numbers = result
        return found

    async def _get(self, path: str, params: dict[str, Any]) -> dict[str, Any]:
        try:
            response = await self._client.get(path, params=params)
            if response.status_code == httpx2.codes.NOT_FOUND:
                return {}
            response.raise_for_status()
            return response.json()
        except (httpx2.HTTPError, ValueError) as e:
            raise UrbisGeocodingError(f'{path}: {e}') from e


# ---------------------------------------------------------------- parsing helpers

def _names(obj: dict[str, Any] | None) -> dict[str, str]:
    return {n['language']: n['spelling'] for n in (obj or {}).get('name') or [] if n.get('language') and n.get('spelling')}


def _srid(srs_name: str | None) -> int:
    match = _SRID_RE.search(srs_name or '')
    return int(match.group(1)) if match else LAMBERT_72_SRID


def _positions(position: dict[str, Any]) -> list[tuple[float, float, int]]:
    """All (x, y, srid) candidates; `pointGeometry` may be an object or a list depending on the model."""
    geometries = position.get('pointGeometry') or []
    if isinstance(geometries, dict):
        geometries = [geometries]
    out = []
    for geometry in geometries:
        point = (geometry or {}).get('point') or {}
        values = point.get('pos') or []
        if values is not None and isinstance(values, str):
            values = values.split(' ')
        if len(values) >= 2:
            out.append((float(values[0]), float(values[1]), _srid(point.get('srsName'))))
    return out


def _pick_position(position: dict[str, Any]) -> tuple[float, float, int] | None:
    candidates = _positions(position)
    for srid in _PREFERRED_SRIDS:
        if (match := next((c for c in candidates if c[2] == srid), None)) is not None:
            return match
    return candidates[0] if candidates else None


def _parse_result(item: dict[str, Any]) -> UrbisAddress | None:
    address = item.get('address') or {}
    identifier = (address.get('code') or {}).get('objectIdentifier')
    position = _pick_position(address.get('position') or {})
    if not identifier or position is None:
        return None
    street = _names(obj=(address.get('hasStreetName') or {}).get('streetname'))
    municipality =  _names((address.get('hasMunicipality') or {}).get('municipality'))
    x, y, srid = position
    return UrbisAddress(
        address_id=str(identifier),
        police_number=address.get('houseNumber') or '',
        box_number=address.get('boxNumber') or None,
        street_name_french=street.get('fr'), street_name_dutch=street.get('nl'),
        municipality_name_french=municipality.get('fr'), municipality_name_dutch=municipality.get('nl'),
        x=x, y=y, srid=srid,
    )
